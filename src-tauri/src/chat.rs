use super::{fetch_models, show_model, valid_model_name};
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::ipc::Channel;
use tokio::sync::Notify;

pub(super) const BASE: &str = "http://127.0.0.1:11434";
const LIMIT: usize = 1024 * 1024;
type ChatResult<T> = Result<T, &'static str>;
static ACTIVE: Mutex<Option<(String, Arc<Notify>)>> = Mutex::new(None);

fn check_info(name: &str, info: &Value, capability: &str) -> ChatResult<()> {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(":cloud")
        || lower.ends_with("-cloud")
        || !info["remote_model"].is_null()
        || !info["remote_host"].is_null()
    {
        return Err("remote");
    }
    let capabilities = info["capabilities"].as_array().ok_or("unavailable")?;
    if !capabilities.iter().any(|item| item == capability) {
        return Err("unsupported");
    }
    Ok(())
}

async fn check_model(base: &str, name: &str, digest: Option<&str>) -> ChatResult<()> {
    check_local_model(base, name, digest, "completion").await
}

// Validate again at send time. The tag can change after the user selects it.
pub(super) async fn check_local_model(
    base: &str,
    name: &str,
    digest: Option<&str>,
    capability: &str,
) -> ChatResult<()> {
    if !valid_model_name(name) || name.split('/').any(|s| matches!(s, "" | "." | "..")) {
        return Err("missing");
    }
    let models = fetch_models(&format!("{base}/api/tags"), Duration::from_secs(3)).await?;
    let model = models
        .iter()
        .find(|model| model.name == name)
        .ok_or("missing")?;
    if model.digest.as_deref() != digest {
        return Err("changed");
    }
    check_info(name, &show_model(base, name).await?, capability)
}

#[tauri::command]
pub(super) async fn ollama_chat_check(
    model_name: String,
    digest: Option<String>,
) -> ChatResult<()> {
    check_model(BASE, &model_name, digest.as_deref()).await
}

fn validate_messages(messages: &[Value]) -> ChatResult<()> {
    if messages.len().is_multiple_of(2) {
        return Err("invalid");
    }
    let mut remaining = LIMIT;
    for (index, message) in messages.iter().enumerate() {
        let role = if index % 2 == 0 { "user" } else { "assistant" };
        let content = message["content"].as_str().ok_or("invalid")?;
        if message["role"] != role
            || content.trim().is_empty()
            || message.as_object().map(|obj| obj.len()) != Some(2)
        {
            return Err("invalid");
        }
        remaining = remaining.checked_sub(content.len()).ok_or("too_long")?;
    }
    Ok(())
}

#[derive(Default)]
struct ChatStream {
    line: Vec<u8>,
    answer: String,
    done: bool,
}

impl ChatStream {
    // Network chunks may split both NDJSON records and individual UTF-8 characters.
    fn push(
        &mut self,
        bytes: &[u8],
        send: &mut impl FnMut(&str) -> ChatResult<()>,
    ) -> ChatResult<()> {
        for part in bytes.split_inclusive(|byte| *byte == b'\n') {
            if self.line.len() + part.len() > LIMIT {
                return Err("response");
            }
            self.line.extend_from_slice(part);
            if !part.ends_with(b"\n") {
                continue;
            }
            if !self.line.iter().all(u8::is_ascii_whitespace) {
                let value: Value = serde_json::from_slice(&self.line).map_err(|_| "response")?;
                if value.get("error").is_some() {
                    return Err("response");
                }
                self.done = value["done"].as_bool().ok_or("response")?;
                let content = value["message"]["content"].as_str().ok_or("response")?;
                if self.answer.len() + content.len() > LIMIT {
                    return Err("response");
                }
                if !content.is_empty() {
                    self.answer.push_str(content);
                    send(content)?;
                }
            }
            self.line.clear();
            if self.done {
                break;
            }
        }
        Ok(())
    }

    fn finish(mut self, send: &mut impl FnMut(&str) -> ChatResult<()>) -> ChatResult<String> {
        if !self.line.is_empty() {
            self.push(b"\n", send)?;
        }
        if !self.done || self.answer.trim().is_empty() {
            return Err("response");
        }
        Ok(self.answer)
    }
}

async fn generate(
    base: &str,
    name: &str,
    digest: Option<&str>,
    messages: Vec<Value>,
    mut send: impl FnMut(&str) -> ChatResult<()>,
) -> ChatResult<String> {
    validate_messages(&messages)?;
    check_model(base, name, digest).await?;
    let mut response = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(600))
        .read_timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| "unavailable")?
        .post(format!("{base}/api/chat"))
        .json(&json!({"model":name, "messages":messages, "stream":true}))
        .send()
        .await
        .map_err(|_| "unavailable")?;
    if !response.status().is_success() {
        return Err("response");
    }
    let mut stream = ChatStream::default();
    while let Some(chunk) = response.chunk().await.map_err(|_| "response")? {
        stream.push(&chunk, &mut send)?;
        if stream.done {
            break;
        }
    }
    // Return the full reply as well. The final IPC chunk may arrive after invoke resolves.
    stream.finish(&mut send)
}

async fn with_cancellation(
    request_id: String,
    generation: impl std::future::Future<Output = ChatResult<String>>,
) -> ChatResult<String> {
    let stop = Arc::new(Notify::new());
    {
        let mut active = ACTIVE.lock().map_err(|_| "unavailable")?;
        if active.is_some() {
            return Err("busy");
        }
        *active = Some((request_id, stop.clone()));
    }
    let result = tokio::select! {
        biased;
        _ = stop.notified() => Err("stopped"),
        reply = generation => reply,
    };
    *ACTIVE.lock().map_err(|_| "unavailable")? = None;
    result
}

#[tauri::command]
pub(super) async fn ollama_chat(
    request_id: String,
    model_name: String,
    digest: Option<String>,
    messages: Vec<Value>,
    on_chunk: Channel<String>,
) -> ChatResult<String> {
    let _activity = super::service::activity()?;
    with_cancellation(
        request_id,
        generate(BASE, &model_name, digest.as_deref(), messages, |text| {
            on_chunk.send(text.to_owned()).map_err(|_| "stopped")
        }),
    )
    .await
}

#[tauri::command]
pub(super) fn ollama_cancel_chat(request_id: String) -> ChatResult<()> {
    let active = ACTIVE.lock().map_err(|_| "unavailable")?;
    let (_, stop) = active
        .as_ref()
        .filter(|(id, _)| *id == request_id)
        .ok_or("inactive")?;
    stop.notify_one();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn streams_text_only_after_local_capability_checks() {
        let name = "alpha:latest";
        let messages = vec![json!({"role":"user","content":"hello"})];
        let requests = vec![
            (
                "GET /api/tags",
                Value::Null,
                json!({"models":[{"name":name}]}),
            ),
            (
                "POST /api/show",
                json!({"name":name}),
                json!({"capabilities":["completion"]}),
            ),
            (
                "POST /api/chat",
                json!({"model":name,"messages":messages,"stream":true}),
                json!({"message":{"content":"reply"},"done":true}),
            ),
        ];
        let mut output = String::new();
        crate::tests::with_ollama(requests, |base| {
            let reply =
                tauri::async_runtime::block_on(generate(base, name, None, messages, |text| {
                    output.push_str(text);
                    Ok(())
                }))?;
            assert_eq!(reply, "reply");
            Ok(())
        })
        .unwrap();
        assert_eq!(output, "reply");
    }

    #[test]
    fn rejects_replaced_models_before_sending_messages() {
        let tags = json!({"models":[{"name":"alpha:latest","digest":"a".repeat(64)}]});
        let result =
            crate::tests::with_ollama(vec![("GET /api/tags", Value::Null, tags)], |base| {
                tauri::async_runtime::block_on(check_model(
                    base,
                    "alpha:latest",
                    Some(&"b".repeat(64)),
                ))
            });
        assert_eq!(result, Err("changed"));
    }

    #[tokio::test]
    async fn only_the_current_request_can_cancel_generation() {
        let result = with_cancellation("request".into(), async {
            assert_eq!(ollama_cancel_chat("older".into()), Err("inactive"));
            ollama_cancel_chat("request".into())?;
            tokio::time::sleep(Duration::from_secs(1)).await;
            Err("not_cancelled")
        })
        .await;
        assert_eq!(result, Err("stopped"));
        assert_eq!(
            with_cancellation("next".into(), async { Ok("reply".into()) }).await,
            Ok("reply".into())
        );
    }

    #[test]
    fn accepts_only_local_completion_models() {
        let check = |name: &str, info: &Value| check_info(name, info, "completion");
        let text = json!({"capabilities":["completion", "vision"]});
        assert!(check("local:latest", &text).is_ok());
        assert_eq!(
            check("local:latest", &json!({"capabilities":["embedding"]})),
            Err("unsupported")
        );
        assert!(check("local:cloud", &text).is_err());
        assert!(check(
            "alias:latest",
            &json!({"remote_model":"remote","capabilities":["completion"]})
        )
        .is_err());
        assert!(check("alias:latest", &json!({"remote_host":"remote"})).is_err());
        assert!(check("local:latest", &json!({})).is_err());
    }

    #[test]
    fn limits_history_to_text_turns_ending_with_the_user() {
        let user = json!({"role":"user","content":"hello"});
        let answer = json!({"role":"assistant","content":"world"});
        assert!(validate_messages(&[user.clone(), answer.clone(), user.clone()]).is_ok());
        assert!(validate_messages(&[user, answer]).is_err());
        for bad in [
            json!({"role":"system","content":"test"}),
            json!({"role":"user","content":"  "}),
            json!({"role":"user","content":"test","images":[]}),
            json!({"role":"user","content":"x".repeat(1024*1024+1)}),
        ] {
            assert!(validate_messages(&[bad]).is_err());
        }
    }

    #[test]
    fn decodes_split_utf8_and_final_line_without_newline() {
        let data = concat!(
            "{\"message\":{\"content\":\"你\"},\"done\":false}\r\n",
            "{\"message\":{\"content\":\"好\"},\"done\":true}"
        )
        .as_bytes();
        for split in 0..=data.len() {
            let mut stream = ChatStream::default();
            let mut chunks = Vec::new();
            let mut send = |text: &str| {
                chunks.push(text.to_owned());
                Ok(())
            };
            stream.push(&data[..split], &mut send).unwrap();
            stream.push(&data[split..], &mut send).unwrap();
            assert_eq!(stream.finish(&mut send).unwrap(), "你好");
            assert_eq!(chunks, ["你", "好"]);
        }
    }

    #[test]
    fn rejects_incomplete_error_or_empty_responses_without_echoing_details() {
        for data in [
            r#"{"message":{"content":"partial"},"done":false}"#,
            r#"{"error":"secret"}"#,
            r#"{"message":{"content":""},"done":true}"#,
            "bad",
        ] {
            let mut stream = ChatStream::default();
            let mut send = |_: &str| Ok(());
            let result = stream
                .push(data.as_bytes(), &mut send)
                .and_then(|_| stream.finish(&mut send));
            assert_eq!(result, Err("response"));
        }
    }
}
