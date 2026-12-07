use std::{
    collections::BTreeMap,
    ffi::OsString,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

static OLLAMA_START_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub fn valid_model_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 512
        && value.trim() == value
        && !value.contains("://")
        && !value.starts_with('/')
        && !value.ends_with('/')
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || "._:/-".contains(character))
}

#[derive(Debug, PartialEq)]
pub struct OllamaModel {
    pub name: String,
    pub size: Option<u64>,
    pub modified_at: Option<String>,
}

pub async fn get_json(
    url: &str,
    timeout: Duration,
    limit: usize,
) -> Result<serde_json::Value, &'static str> {
    request_json(url, reqwest::Method::GET, None, timeout, limit).await
}

pub async fn request_json(
    url: &str,
    method: reqwest::Method,
    body: Option<serde_json::Value>,
    timeout: Duration,
    limit: usize,
) -> Result<serde_json::Value, &'static str> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .map_err(|_| "unavailable")?;
    let request = client.request(method, url);
    let mut response = match body {
        Some(body) => {
            request
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(serde_json::to_vec(&body).map_err(|_| "unavailable")?)
                .send()
                .await
        }
        None => request.send().await,
    }
    .map_err(|_| "unavailable")?;
    if !response.status().is_success() {
        return Err("unavailable");
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "unavailable")? {
        if chunk.len() > limit.saturating_sub(body.len()) {
            return Err("unavailable");
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| "unavailable")
}

#[derive(Debug, PartialEq)]
pub struct ModelDetails {
    pub format: Option<String>,
    pub family: Option<String>,
    pub parameter_size: Option<String>,
    pub quantization_level: Option<String>,
    pub parameters: Option<String>,
    pub template: Option<String>,
    pub system: Option<String>,
    pub model_info: BTreeMap<String, String>,
}

#[derive(Debug, PartialEq)]
pub struct RunningModel {
    pub name: String,
    pub size_vram: Option<u64>,
    pub expires_at: Option<String>,
}

pub fn parse_model_details(value: &serde_json::Value) -> Result<ModelDetails, &'static str> {
    let details = value
        .get("details")
        .and_then(serde_json::Value::as_object)
        .ok_or("unavailable")?;
    let field = |key: &str| {
        details
            .get(key)
            .and_then(serde_json::Value::as_str)
            .filter(|value| !value.trim().is_empty() && value.len() <= 128)
            .map(str::to_owned)
    };
    let config_field = |key: &str| {
        value
            .get(key)
            .and_then(serde_json::Value::as_str)
            .filter(|value| !value.trim().is_empty() && value.len() <= 64 * 1024)
            .map(str::to_owned)
    };
    let model_info = value
        .get("model_info")
        .and_then(serde_json::Value::as_object)
        .map(|entries| {
            entries
                .iter()
                .filter_map(|(key, value)| {
                    if key.is_empty() || key.len() > 128 {
                        return None;
                    }
                    let value = match value {
                        serde_json::Value::String(value) if value.len() <= 128 => value.clone(),
                        serde_json::Value::Number(value) => value.to_string(),
                        serde_json::Value::Bool(value) => value.to_string(),
                        _ => return None,
                    };
                    Some((key.clone(), value))
                })
                .take(64)
                .collect()
        })
        .unwrap_or_default();
    Ok(ModelDetails {
        format: field("format"),
        family: field("family"),
        parameter_size: field("parameter_size"),
        quantization_level: field("quantization_level"),
        parameters: config_field("parameters"),
        template: config_field("template"),
        system: config_field("system"),
        model_info,
    })
}

pub fn parse_running_models(value: &serde_json::Value) -> Result<Vec<RunningModel>, &'static str> {
    value
        .get("models")
        .and_then(serde_json::Value::as_array)
        .ok_or("unavailable")?
        .iter()
        .map(|model| {
            let name = model
                .get("name")
                .and_then(serde_json::Value::as_str)
                .filter(|name| !name.trim().is_empty() && name.len() <= 512)
                .map(str::to_owned)
                .ok_or("unavailable")?;
            let expires_at = model
                .get("expires_at")
                .and_then(serde_json::Value::as_str)
                .filter(|value| !value.trim().is_empty() && value.len() <= 64)
                .map(str::to_owned);
            Ok(RunningModel {
                name,
                size_vram: model.get("size_vram").and_then(serde_json::Value::as_u64),
                expires_at,
            })
        })
        .collect()
}

pub async fn set_model_loaded(
    url: &str,
    model_name: &str,
    loaded: bool,
    timeout: Duration,
) -> Result<(), &'static str> {
    let mut body = serde_json::json!({ "model": model_name, "messages": [], "stream": false });
    if !loaded {
        body["keep_alive"] = serde_json::json!(0);
    }
    let response = request_json(url, reqwest::Method::POST, Some(body), timeout, 64 * 1024).await?;
    let expected_reason = if loaded { "load" } else { "unload" };
    if response.get("done").and_then(serde_json::Value::as_bool) != Some(true)
        || response
            .get("done_reason")
            .and_then(serde_json::Value::as_str)
            != Some(expected_reason)
    {
        return Err("unavailable");
    }
    Ok(())
}

pub async fn check_version(url: &str, timeout: Duration) -> Result<String, &'static str> {
    let value = get_json(url, timeout, 4096).await?;
    value
        .get("version")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty() && s.len() <= 128)
        .map(str::to_owned)
        .ok_or("unavailable")
}

pub fn ollama_executables() -> Vec<OsString> {
    let mut paths = vec![OsString::from("ollama")];
    #[cfg(target_os = "macos")]
    paths.extend([
        OsString::from("/opt/homebrew/bin/ollama"),
        OsString::from("/usr/local/bin/ollama"),
        OsString::from("/Applications/Ollama.app/Contents/Resources/ollama"),
    ]);
    #[cfg(target_os = "windows")]
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        paths.push(
            std::path::PathBuf::from(local_app_data)
                .join("Programs/Ollama/ollama.exe")
                .into_os_string(),
        );
    }
    paths
}

pub async fn ensure_ollama(
    url: &str,
    executables: &[OsString],
    timeout: Duration,
) -> Result<String, &'static str> {
    let _guard = OLLAMA_START_LOCK.lock().await;
    if let Ok(version) = check_version(url, Duration::from_millis(500)).await {
        return Ok(version);
    }

    let mut child = executables
        .iter()
        .find_map(|path| {
            let mut command = Command::new(path);
            command
                .arg("serve")
                .env("OLLAMA_HOST", "127.0.0.1:11434")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000);
            }
            command.spawn().ok()
        })
        .ok_or("unavailable")?;

    let deadline = Instant::now() + timeout;
    loop {
        if let Ok(version) = check_version(url, Duration::from_millis(500)).await {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return Ok(version);
        }
        match child.try_wait() {
            Ok(Some(_)) => return Err("unavailable"),
            Ok(None) => {}
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("unavailable");
            }
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("unavailable");
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

pub async fn fetch_models(url: &str, timeout: Duration) -> Result<Vec<OllamaModel>, &'static str> {
    let value = get_json(url, timeout, 4 * 1024 * 1024).await?;
    parse_installed_models(&value)
}

pub fn parse_installed_models(value: &serde_json::Value) -> Result<Vec<OllamaModel>, &'static str> {
    value
        .get("models")
        .and_then(|v| v.as_array())
        .ok_or("unavailable")?
        .iter()
        .map(|model| {
            let name = model
                .get("name")
                .and_then(serde_json::Value::as_str)
                .filter(|name| !name.trim().is_empty() && name.len() <= 512)
                .map(str::to_owned)
                .ok_or("unavailable")?;
            let size = model.get("size").and_then(serde_json::Value::as_u64);
            let modified_at = model
                .get("modified_at")
                .and_then(serde_json::Value::as_str)
                .filter(|value| !value.trim().is_empty() && value.len() <= 64)
                .map(str::to_owned);
            Ok(OllamaModel {
                name,
                size,
                modified_at,
            })
        })
        .collect()
}
