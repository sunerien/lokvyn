use super::{
    chat::{check_local_model, BASE},
    request_json,
};
use serde_json::{json, Value};
use std::time::Duration;

type ApiResult<T> = Result<T, &'static str>;

// Only these paths can be appended to the fixed loopback address.
fn capability(path: &str) -> ApiResult<&'static str> {
    match path {
        "/api/chat" | "/v1/chat/completions" => Ok("completion"),
        "/api/embed" | "/v1/embeddings" => Ok("embedding"),
        _ => Err("invalid"),
    }
}

#[tauri::command]
pub(super) async fn ollama_api_check(
    path: String,
    model_name: String,
    digest: Option<String>,
) -> ApiResult<()> {
    check_local_model(BASE, &model_name, digest.as_deref(), capability(&path)?).await
}

#[tauri::command]
pub(super) async fn ollama_api_test(
    path: String,
    model_name: Option<String>,
    digest: Option<String>,
    input: Option<String>,
) -> ApiResult<Value> {
    let _activity = super::service::activity()?;
    test_request(
        BASE,
        &path,
        model_name.as_deref(),
        digest.as_deref(),
        input.as_deref(),
    )
    .await
}

async fn test_request(
    base: &str,
    path: &str,
    name: Option<&str>,
    digest: Option<&str>,
    input: Option<&str>,
) -> ApiResult<Value> {
    let (method, body, seconds) = if matches!(path, "/api/tags" | "/v1/models") {
        (reqwest::Method::GET, None, 5)
    } else {
        let capability = capability(path)?;
        let name = name.ok_or("missing")?;
        let input = input
            .filter(|s| s.len() <= 8192 && !s.trim().is_empty())
            .ok_or("invalid")?;
        check_local_model(base, name, digest, capability).await?;
        let body = if capability == "completion" {
            json!({"model":name,"messages":[{"role":"user","content":input}],"stream":false})
        } else {
            json!({"model":name,"input":input})
        };
        (reqwest::Method::POST, Some(body), 60)
    };
    let value = request_json(
        &format!("{base}{path}"),
        method,
        body,
        Duration::from_secs(seconds),
        4 * 1024 * 1024,
    )
    .await?;
    summarize(path, &value)
}

// Return only the requested output. Omit server metadata and raw errors.
fn summarize(path: &str, value: &Value) -> ApiResult<Value> {
    if value.get("error").is_some() {
        return Err("response");
    }
    match path {
        "/api/tags" | "/v1/models" => {
            let (list, key) = if path == "/api/tags" {
                ("models", "name")
            } else {
                ("data", "id")
            };
            let names = value[list]
                .as_array()
                .ok_or("response")?
                .iter()
                .map(|model| {
                    model[key]
                        .as_str()
                        .filter(|s| !s.trim().is_empty() && s.len() <= 512)
                        .ok_or("response")
                })
                .collect::<ApiResult<Vec<_>>>()?;
            Ok(json!({"models":names}))
        }
        "/api/chat" | "/v1/chat/completions" => {
            let content = if path == "/api/chat" {
                if value["done"] != true {
                    return Err("response");
                }
                &value["message"]["content"]
            } else {
                &value["choices"][0]["message"]["content"]
            };
            let reply = content
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .ok_or("response")?;
            Ok(json!({"reply":reply}))
        }
        "/api/embed" | "/v1/embeddings" => {
            let vector = if path == "/api/embed" {
                &value["embeddings"][0]
            } else {
                &value["data"][0]["embedding"]
            };
            let vector = vector
                .as_array()
                .filter(|v| !v.is_empty() && v.iter().all(Value::is_number))
                .ok_or("response")?;
            Ok(json!({"dimensions":vector.len(),"preview":&vector[..vector.len().min(6)]}))
        }
        _ => Err("invalid"),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::with_ollama;
    use serde_json::{json, Value};

    #[test]
    fn lists_models_without_a_prompt_or_model_lookup() {
        for (path, route, response) in [
            (
                "/api/tags",
                "GET /api/tags",
                json!({"models":[{"name":"tiny"}]}),
            ),
            (
                "/v1/models",
                "GET /v1/models",
                json!({"data":[{"id":"tiny"}]}),
            ),
        ] {
            with_ollama(vec![(route, Value::Null, response)], |base| {
                let result =
                    tauri::async_runtime::block_on(test_request(base, path, None, None, None))?;
                assert_eq!(result, json!({"models":["tiny"]}));
                Ok(())
            })
            .unwrap();
        }
    }

    #[test]
    fn validates_local_capability_before_testing_both_protocols() {
        let chat =
            json!({"model":"tiny","messages":[{"role":"user","content":"hello"}],"stream":false});
        let embed = json!({"model":"tiny","input":"hello"});
        for (route, body, response, expected) in [
            (
                "POST /api/chat",
                chat.clone(),
                json!({"message":{"content":"ok"},"done":true}),
                json!({"reply":"ok"}),
            ),
            (
                "POST /v1/chat/completions",
                chat,
                json!({"choices":[{"message":{"content":"ok"}}]}),
                json!({"reply":"ok"}),
            ),
            (
                "POST /api/embed",
                embed.clone(),
                json!({"embeddings":[[1,2]]}),
                json!({"preview":[1,2],"dimensions":2}),
            ),
            (
                "POST /v1/embeddings",
                embed,
                json!({"data":[{"embedding":[1,2]}]}),
                json!({"preview":[1,2],"dimensions":2}),
            ),
        ] {
            with_ollama(
                vec![
                    (
                        "GET /api/tags",
                        Value::Null,
                        json!({"models":[{"name":"tiny"}]}),
                    ),
                    (
                        "POST /api/show",
                        json!({"name":"tiny"}),
                        json!({"capabilities":["completion","embedding"]}),
                    ),
                    (route, body, response),
                ],
                |base| {
                    let result = tauri::async_runtime::block_on(test_request(
                        base,
                        &route[5..],
                        Some("tiny"),
                        None,
                        Some("hello"),
                    ))?;
                    assert_eq!(result, expected);
                    Ok(())
                },
            )
            .unwrap();
        }
    }

    #[test]
    fn rejects_unknown_routes_empty_inputs_and_invalid_responses() {
        for (path, input) in [
            ("/api/pull", "hello"),
            ("/api/chat", "  "),
            ("/api/embed", &"x".repeat(8193)[..]),
        ] {
            assert_eq!(
                tauri::async_runtime::block_on(test_request(
                    "",
                    path,
                    Some("tiny"),
                    None,
                    Some(input)
                )),
                Err("invalid")
            );
        }
        for (path, reply) in [
            ("/api/embed", json!({"embeddings":[["x"]]})),
            ("/api/tags", json!({"models":[{}]})),
            ("/v1/chat/completions", json!({"error":"private"})),
        ] {
            assert_eq!(summarize(path, &reply), Err("response"));
        }
    }

    #[test]
    fn never_sends_input_to_remote_or_incompatible_models() {
        for (info, expected) in [
            (
                json!({"remote_host":"remote","capabilities":["embedding"]}),
                "remote",
            ),
            (json!({"capabilities":["completion"]}), "unsupported"),
        ] {
            let result = with_ollama(
                vec![
                    (
                        "GET /api/tags",
                        Value::Null,
                        json!({"models":[{"name":"tiny"}]}),
                    ),
                    ("POST /api/show", json!({"name":"tiny"}), info),
                ],
                |base| {
                    tauri::async_runtime::block_on(test_request(
                        base,
                        "/api/embed",
                        Some("tiny"),
                        None,
                        Some("hello"),
                    ))
                    .map(|_| ())
                },
            );
            assert_eq!(result, Err(expected));
        }
    }
}
