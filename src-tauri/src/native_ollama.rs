use std::{collections::HashSet, ffi::OsString, time::Duration};

use crate::ollama;
pub use crate::ollama::OllamaModel as LocalModel;

const OLLAMA_BASE_URL: &str = "http://127.0.0.1:11434";

#[derive(Debug, PartialEq)]
pub struct ModelSnapshot {
    pub models: Vec<LocalModel>,
    pub running: HashSet<String>,
    pub version: String,
}

pub async fn fetch_snapshot() -> Result<ModelSnapshot, String> {
    fetch_snapshot_from(OLLAMA_BASE_URL, &ollama::ollama_executables()).await
}

async fn fetch_snapshot_from(
    base: &str,
    executables: &[OsString],
) -> Result<ModelSnapshot, String> {
    let version = ollama::ensure_ollama(
        &format!("{base}/api/version"),
        executables,
        Duration::from_secs(15),
    )
    .await
    .map_err(|_| "无法连接或启动 Ollama，请安装 Ollama 后重试".to_owned())?;
    let tags_url = format!("{base}/api/tags");
    let running_url = format!("{base}/api/ps");
    let (models, running) = tokio::join!(
        ollama::fetch_models(&tags_url, Duration::from_secs(10)),
        ollama::get_json(&running_url, Duration::from_secs(3), 1024 * 1024),
    );
    let models = models.map_err(|_| "无法读取已安装模型，请重试".to_owned())?;
    let running = running
        .and_then(|value| ollama::parse_running_models(&value))
        .map_err(|_| "无法读取模型运行状态，请重试".to_owned())?;
    Ok(ModelSnapshot {
        models,
        running: running.into_iter().map(|model| model.name).collect(),
        version,
    })
}

pub async fn set_model_loaded(model_name: &str, loaded: bool) -> Result<(), String> {
    if !ollama::valid_model_name(model_name) {
        return Err("模型名称无效".to_owned());
    }
    ollama::set_model_loaded(
        &format!("{OLLAMA_BASE_URL}/api/chat"),
        model_name,
        loaded,
        Duration::from_secs(10 * 60),
    )
    .await
    .map_err(|_| "模型操作未能确认，请检查运行状态后重试".to_owned())
}

#[cfg(test)]
mod tests {
    use std::{
        ffi::OsString,
        io::{Read, Write},
        net::TcpListener,
        thread,
        time::{Duration, Instant},
    };

    use serde_json::json;

    use super::LocalModel;
    use crate::ollama::parse_installed_models;

    fn serve_snapshot(
        tags: &'static str,
        running: &'static str,
    ) -> (String, thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let worker = thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut served = 0;
            while served < 3 && Instant::now() < deadline {
                let (mut stream, _) = match listener.accept() {
                    Ok(connection) => connection,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(error) => panic!("fixture accept failed: {error}"),
                };
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(1)))
                    .unwrap();
                stream
                    .set_write_timeout(Some(Duration::from_secs(1)))
                    .unwrap();
                let mut request = Vec::new();
                let mut buffer = [0; 1024];
                while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                    let count = stream.read(&mut buffer).unwrap();
                    assert!(count > 0 && request.len() < 8192);
                    request.extend_from_slice(&buffer[..count]);
                }
                let request = String::from_utf8(request).unwrap();
                let path = request.split_whitespace().nth(1).unwrap();
                let body = match path {
                    "/api/version" => r#"{"version":"fixture"}"#,
                    "/api/tags" => tags,
                    "/api/ps" => running,
                    _ => panic!("unexpected request: {path}"),
                };
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                )
                .unwrap();
                served += 1;
            }
            assert_eq!(served, 3, "snapshot requests did not finish");
        });
        (base, worker)
    }

    #[tokio::test]
    async fn snapshot_reuses_service_and_reads_both_lists() {
        let (base, worker) = serve_snapshot(
            r#"{"models":[{"name":"alpha","size":1024,"modified_at":"fixture-time"}]}"#,
            r#"{"models":[{"name":"alpha"}]}"#,
        );
        let result = super::fetch_snapshot_from(&base, &[OsString::from("/missing/ollama")]).await;
        worker.join().unwrap();
        let snapshot = result.unwrap();
        assert_eq!(snapshot.version, "fixture");
        assert_eq!(snapshot.models[0].name, "alpha");
        assert_eq!(snapshot.models[0].size, Some(1024));
        assert_eq!(
            snapshot.models[0].modified_at.as_deref(),
            Some("fixture-time")
        );
        assert!(snapshot.running.contains("alpha"));
    }

    #[tokio::test]
    async fn snapshot_rejects_partial_and_invalid_payloads() {
        for (tags, running, expected) in [
            (
                r#"{"models":[{"name":"alpha"},{}]}"#,
                r#"{"models":[]}"#,
                "无法读取已安装模型，请重试",
            ),
            (
                r#"{"models":[]}"#,
                r#"{"models":[{}]}"#,
                "无法读取模型运行状态，请重试",
            ),
            (
                "invalid-json",
                r#"{"models":[]}"#,
                "无法读取已安装模型，请重试",
            ),
        ] {
            let (base, worker) = serve_snapshot(tags, running);
            let result = super::fetch_snapshot_from(&base, &[]).await;
            worker.join().unwrap();
            assert_eq!(result.unwrap_err(), expected);
        }
    }

    #[tokio::test]
    async fn missing_service_can_be_retried_without_a_gui() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        assert!(super::fetch_snapshot_from(&base, &[]).await.is_err());
        let (base, worker) = serve_snapshot(r#"{"models":[]}"#, r#"{"models":[]}"#);
        let result = super::fetch_snapshot_from(&base, &[]).await;
        worker.join().unwrap();
        assert!(result.is_ok());
    }

    #[tokio::test]
    async fn invalid_mutation_name_is_rejected_before_networking() {
        assert_eq!(
            super::set_model_loaded("", true).await.unwrap_err(),
            "模型名称无效"
        );
        assert_eq!(
            super::set_model_loaded("bad\nname", false)
                .await
                .unwrap_err(),
            "模型名称无效"
        );
    }

    #[test]
    fn parses_local_model_size_and_modified_time() {
        let value = json!({
            "models": [{
                "name": "qwen3:8b",
                "size": 5_200_000_000_u64,
                "modified_at": "2026-11-26T09:00:00Z"
            }]
        });

        assert_eq!(
            parse_installed_models(&value),
            Ok(vec![LocalModel {
                name: "qwen3:8b".to_owned(),
                size: Some(5_200_000_000),
                modified_at: Some("2026-11-26T09:00:00Z".to_owned()),
            }])
        );
    }

    #[test]
    fn keeps_models_with_optional_metadata_missing() {
        let value = json!({
            "models": [
                { "name": "gemma3:4b" }
            ]
        });

        assert_eq!(
            parse_installed_models(&value),
            Ok(vec![LocalModel {
                name: "gemma3:4b".to_owned(),
                size: None,
                modified_at: None,
            }])
        );
    }

    #[test]
    fn malformed_rows_fail_the_entire_snapshot() {
        assert!(parse_installed_models(&json!({
            "models": [{"name": "alpha:latest"}, {}]
        }))
        .is_err());
    }

    #[test]
    fn rejects_payloads_without_a_models_array() {
        assert!(parse_installed_models(&json!({ "models": null })).is_err());
    }
}
