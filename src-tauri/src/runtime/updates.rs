//! The active marker is written only after both health checks succeed.
//! A crash during staging or activation leaves the prior version selected.
use super::*;
use crate::{service, OLLAMA_START_LOCK, OLLAMA_VERSION_URL};
use semver::Version;

const INCOMPATIBLE: &str = "updateIncompatible";
const EXTERNAL: &str = "runtimeExternal";
const ROLLBACK: &str = "updateRolledBack";
const RECOVERY: &str = "updateRecovery";
const LATEST: &str = "https://api.github.com/repos/ollama/ollama/releases/latest";

// Limit automatic discovery to the stable patch series tested by this client.
fn compatible(version: &str) -> Result<Version> {
    let v = Version::parse(version).map_err(|_| INCOMPATIBLE)?;
    let baseline = Version::parse(VERSION).unwrap();
    if (v.major, v.minor) != (baseline.major, baseline.minor)
        || !v.pre.is_empty()
        || !v.build.is_empty()
    {
        return Err(INCOMPATIBLE);
    }
    Ok(v)
}

pub(super) fn active(root: &Path) -> Result<String> {
    let marker = root.join("active");
    if marker.is_symlink() {
        return Err(INVALID);
    }
    match fs::read_to_string(marker) {
        Ok(s) => {
            compatible(&s)?;
            Ok(s)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(VERSION.into()),
        Err(e) => Err(io_error(e)),
    }
}

fn commit_version(root: &Path, version: &str) -> Result<()> {
    compatible(version)?;
    let mut tmp = tempfile::NamedTempFile::new_in(root).map_err(io_error)?;
    tmp.write_all(version.as_bytes()).map_err(io_error)?;
    tmp.as_file().sync_all().map_err(io_error)?;
    tmp.persist(root.join("active"))
        .map_err(|e| io_error(e.error))?;
    Ok(())
}

fn candidate(data: &Value, installed: &str) -> Result<Option<Package>> {
    if data["draft"] != false || data["prerelease"] != false {
        return Err(INCOMPATIBLE);
    }
    let version = data["tag_name"]
        .as_str()
        .and_then(|v| v.strip_prefix('v'))
        .ok_or(INCOMPATIBLE)?;
    if compatible(version)? <= compatible(installed)? {
        return Ok(None);
    }
    let asset = data["assets"]
        .as_array()
        .and_then(|list| list.iter().find(|a| a["name"] == "ollama-darwin.tgz"))
        .ok_or(INCOMPATIBLE)?;
    let size = asset["size"]
        .as_u64()
        .filter(|n| (1..=LIMIT / 2).contains(n))
        .ok_or(INVALID)?;
    let digest = asset["digest"]
        .as_str()
        .and_then(|s| s.strip_prefix("sha256:"))
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or(INVALID)?;
    if asset["browser_download_url"] != Package::url(version) {
        return Err(INVALID);
    }
    Ok(Some(Package {
        version: version.to_owned(),
        size,
        digest: digest.to_ascii_lowercase(),
    }))
}

async fn latest(installed: &str) -> Result<Option<Package>> {
    supported()?;
    let mut response = client()?
        .get(LATEST)
        .header("User-Agent", "Lokvyn")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS
        || (response.status() == reqwest::StatusCode::FORBIDDEN
            && response
                .headers()
                .get("x-ratelimit-remaining")
                .is_some_and(|v| v == "0"))
    {
        return Err("updateRateLimit");
    }
    if !response.status().is_success() {
        return Err(NETWORK);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if body.len() + chunk.len() > 1024 * 1024 {
            return Err(INVALID);
        }
        body.extend_from_slice(&chunk);
    }
    candidate(
        &serde_json::from_slice(&body).map_err(|_| INVALID)?,
        installed,
    )
}

fn require_managed(owner: u32) -> Result<()> {
    if service::owner() != Some((owner, "managed")) {
        return Err(EXTERNAL);
    }
    Ok(())
}

#[tauri::command]
pub async fn runtime_check(app: AppHandle, owner: u32) -> Result<Option<Value>> {
    require_managed(owner)?;
    let installed = active(&root(&app)?)?;
    let pkg = latest(&installed).await?;
    require_managed(owner)?;
    Ok(pkg.map(|p| json!({"version":p.version,"size":p.size})))
}

#[tauri::command]
pub fn runtime_release_notes(version: String) -> Result<()> {
    compatible(&version)?;
    Command::new("/usr/bin/open")
        .arg(format!(
            "https://github.com/ollama/ollama/releases/tag/v{version}"
        ))
        .status()
        .ok()
        .filter(|s| s.success())
        .map(|_| ())
        .ok_or(NETWORK)
}

async fn healthy_start(root: &Path, version: &str) -> Result<Value> {
    check_port()?;
    let exe = root.join(version).join("ollama");
    let value = service::start(
        OLLAMA_VERSION_URL,
        &[exe.into_os_string()],
        Duration::from_secs(20),
        "managed",
    )
    .await?;
    let id = u32::try_from(value["owner"].as_u64().ok_or(EXTERNAL)?).map_err(|_| EXTERNAL)?;
    require_managed(id)?;
    if value["version"] != version
        || crate::fetch_models("http://127.0.0.1:11434/api/tags", Duration::from_secs(5))
            .await
            .is_err()
    {
        service::stop_owned(id)?;
        return Err(INVALID);
    }
    require_managed(id)?;
    Ok(value)
}

// Only prune version directories created by Lokvyn. Keep the previous working copy.
fn prune(root: &Path, keep: &str, previous: &str) {
    if let Ok(entries) = fs::read_dir(root) {
        for item in entries.flatten() {
            let name = item.file_name();
            let Some(v) = name.to_str() else { continue };
            if v != keep
                && v != previous
                && compatible(v).is_ok()
                && item.file_type().is_ok_and(|t| t.is_dir())
                && item.path().join("OLLAMA_LICENSE").is_file()
            {
                let _ = fs::remove_dir_all(item.path());
            }
        }
    }
}

async fn activate(root: &Path, owner: u32, old: &str, new: &str, stage: &Path) -> Result<Value> {
    require_managed(owner)?;
    if active(root)? != old || compatible(new)? <= compatible(old)? {
        return Err(INCOMPATIBLE);
    }
    validate(&root.join(old))?;
    let dest = root.join(new);
    if dest.try_exists().map_err(io_error)? {
        // A prior attempt may have stopped between directory rename and health check.
        if dest.is_symlink() || !dest.join("OLLAMA_LICENSE").is_file() {
            return Err(STORAGE);
        }
        fs::rename(&dest, stage.join("uncommitted")).map_err(io_error)?;
    }
    fs::rename(stage.join("package"), &dest).map_err(io_error)?;
    service::stop_owned(owner)?;
    if let Ok(info) = healthy_start(root, new).await {
        if commit_version(root, new).is_ok() {
            prune(root, new, old);
            return Ok(info);
        }
        service::stop_owned(info["owner"].as_u64().ok_or(RECOVERY)? as u32)
            .map_err(|_| RECOVERY)?;
    }
    // No marker has changed. Preserve both directories if rollback also fails.
    if healthy_start(root, old).await.is_err() {
        return Err(RECOVERY);
    }
    let _ = fs::remove_dir_all(dest);
    Err(ROLLBACK)
}

async fn upgrade(
    root: &Path,
    owner: u32,
    version: &str,
    flag: Arc<AtomicBool>,
    progress: &Channel<Value>,
) -> Result<Value> {
    require_managed(owner)?;
    let _lock = lock_root(root)?;
    let old = active(root)?;
    // Re-resolve trusted metadata. The UI can only confirm the exact offered version.
    let pkg = latest(&old)
        .await?
        .filter(|p| p.version == version)
        .ok_or("updateChanged")?;
    check_cancel(&flag)?;
    require_managed(owner)?;
    let stage = stage_package(root, pkg, flag.clone(), |v| {
        let _ = progress.send(v);
    })
    .await?;
    let _ = progress.send(json!({"phase":"waiting"}));
    let _idle = loop {
        check_cancel(&flag)?;
        if let Ok(idle) = service::exclusive() {
            break idle;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    };
    check_cancel(&flag)?;
    let _ = progress.send(json!({"phase":"activate"}));
    activate(root, owner, &old, version, stage.path()).await
}

#[tauri::command]
pub async fn runtime_upgrade(
    app: AppHandle,
    owner: u32,
    version: String,
    progress: Channel<Value>,
) -> Result<Value> {
    let _guard = OLLAMA_START_LOCK.try_lock().map_err(|_| "runtimeBusy")?;
    let root = root(&app)?;
    let flag = Arc::new(AtomicBool::new(false));
    *CANCEL.lock().unwrap() = Some(flag.clone());
    let result = upgrade(&root, owner, &version, flag, &progress).await;
    *CANCEL.lock().unwrap() = None;
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "requires network access to the official GitHub release API on Apple Silicon"]
    async fn live_release_check() {
        match latest(VERSION).await {
            Ok(_) => println!("Received compatible release metadata"),
            Err("updateRateLimit") => println!("GitHub reported an exhausted anonymous quota"),
            Err(INCOMPATIBLE) => println!("Latest release is outside the supported patch series"),
            Err(other) => panic!("Unexpected release check error: {other}"),
        }
    }

    #[test]
    #[ignore = "requires LOKVYN_RELEASE_METADATA pointing to the official v0.40.26 release JSON"]
    fn pinned_release_matches_metadata() {
        let path = std::env::var_os("LOKVYN_RELEASE_METADATA").unwrap();
        let release = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        let pkg = candidate(&release, "0.40.25").unwrap().unwrap();
        assert_eq!(pkg.version, VERSION);
        assert_eq!(pkg.digest, SHA);
        assert_eq!(pkg.size, SIZE);
        assert!(candidate(&release, VERSION).unwrap().is_none());
    }

    #[tokio::test]
    #[ignore = "opt-in isolated macOS test using two pinned official runtime archives"]
    async fn update_smoke() {
        let Some(archives) = std::env::var_os("LOKVYN_UPDATE_FIXTURES").map(PathBuf::from) else {
            return;
        };
        check_port().unwrap();
        struct Cleanup;
        impl Drop for Cleanup {
            fn drop(&mut self) {
                service::shutdown();
            }
        }
        let _cleanup = Cleanup;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let before = Package {
            version: "0.40.25".to_owned(),
            size: 195338844,
            digest: "156f23311c9c6fe4c103f9f8dcbb9333856993d670991ab77205cfe23eadd988".to_owned(),
        };
        let setup = |name: &str, pkg: &Package| {
            let stage = tempfile::tempdir_in(root).unwrap();
            unpack(
                &archives.join(name),
                stage.path(),
                pkg,
                &AtomicBool::new(false),
            )
            .unwrap();
            stage
        };
        let first = setup("previous.tgz", &before);
        fs::rename(first.path().join("package"), root.join(&before.version)).unwrap();
        commit_version(root, &before.version).unwrap();
        let initial = healthy_start(root, &before.version).await.unwrap();
        assert_eq!(initial["version"], before.version);
        let next = setup("runtime.tgz", &Package::initial());
        let owner = service::owner().unwrap().0;
        // Simulate the wrong binary reporting a different version than the offered release.
        assert_eq!(
            activate(root, owner, &before.version, "0.40.27", next.path()).await,
            Err(ROLLBACK)
        );
        assert_eq!(active(root).unwrap(), before.version);
        assert_eq!(
            service::ollama_probe().await.unwrap()["version"],
            before.version
        );
        let retry = setup("runtime.tgz", &Package::initial());
        let info = activate(
            root,
            service::owner().unwrap().0,
            &before.version,
            VERSION,
            retry.path(),
        )
        .await
        .unwrap();
        assert_eq!(info["version"], VERSION);
        assert!(root.join(&before.version).join("ollama").is_file());
        service::shutdown();
        let selected = active(root).unwrap();
        assert_eq!(selected, VERSION);
        healthy_start(root, &selected).await.unwrap();
        let models = crate::fetch_models("http://127.0.0.1:11434/api/tags", Duration::from_secs(3))
            .await
            .unwrap();
        assert!(models.iter().any(|m| m.name == "smollm2:135m"));
        let request = json!({
            "model":"smollm2:135m",
            "messages":[{"role":"user","content":"Name a fruit."}],
            "stream":false, "options":{"num_predict":20}, "keep_alive":0
        });
        let reply = crate::request_json(
            "http://127.0.0.1:11434/api/chat",
            reqwest::Method::POST,
            Some(request),
            Duration::from_secs(60),
            65536,
        )
        .await
        .unwrap();
        assert!(reply["message"]["content"]
            .as_str()
            .is_some_and(|s| !s.is_empty()));

        // Simulate failed recovery with two signed copies reporting unexpected versions.
        // Only the disposable fixture directories change here.
        let wrong = "0.40.24";
        fs::rename(root.join(VERSION), root.join(wrong)).unwrap();
        commit_version(root, wrong).unwrap();
        let stage = tempfile::tempdir_in(root).unwrap();
        fs::rename(root.join(&before.version), stage.path().join("package")).unwrap();
        assert_eq!(
            activate(
                root,
                service::owner().unwrap().0,
                wrong,
                "0.40.27",
                stage.path()
            )
            .await,
            Err(RECOVERY)
        );
        assert_eq!(active(root).unwrap(), wrong);
        assert!(root.join(wrong).join("ollama").is_file());
        assert!(root.join("0.40.27/ollama").is_file());
        assert_eq!(service::owner(), None);
    }

    fn sample() -> Value {
        json!({"tag_name":"v0.40.27","prerelease":false,"draft":false,
            "assets":[{"name":"ollama-darwin.tgz","size":199141603,"digest":format!("sha256:{SHA}"),"browser_download_url":"https://github.com/ollama/ollama/releases/download/v0.40.27/ollama-darwin.tgz"}]})
    }
    #[test]
    fn only_trusted_new_stable_assets_are_offered() {
        assert_eq!(
            candidate(&sample(), "0.40.26").unwrap().unwrap().version,
            "0.40.27"
        );
        assert!(candidate(&sample(), "0.40.27").unwrap().is_none());
        assert!(candidate(&sample(), "0.40.28").unwrap().is_none());
        for change in ["prerelease", "draft"] {
            let mut data = sample();
            data[change] = json!(true);
            assert!(candidate(&data, "0.40.26").is_err());
        }
        for key in ["digest", "browser_download_url", "name", "size"] {
            let mut data = sample();
            data["assets"][0][key] = json!("unexpected");
            assert!(candidate(&data, "0.40.26").is_err());
        }
        for tag in [
            "v1.0.0",
            "v0.41.0",
            "v0.40.27-rc.1",
            "v0.40.27+custom",
            "../../other",
        ] {
            let mut data = sample();
            data["tag_name"] = json!(tag);
            assert!(candidate(&data, "0.40.26").is_err());
        }
    }
    #[test]
    fn incomplete_activation_keeps_last_healthy_runtime() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path();
        assert_eq!(active(path).unwrap(), VERSION);
        fs::create_dir(path.join("0.40.27")).unwrap();
        assert_eq!(active(path).unwrap(), VERSION);
        commit_version(path, "0.40.27").unwrap();
        assert_eq!(active(path).unwrap(), "0.40.27");
        fs::write(path.join("active"), "../../bad").unwrap();
        assert!(active(path).is_err());
    }
}
