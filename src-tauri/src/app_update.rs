//! Signed Lokvyn updates. The webview can confirm a version, never a URL or path.
use crate::{service, OLLAMA_START_LOCK};
use semver::Version;
use serde_json::{json, Value};
use std::{
    future::Future,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;
use tokio::sync::Notify;

type Result<T> = std::result::Result<T, &'static str>;
const FEED: &str = "https://github.com/sunerien/lokvyn/releases/latest/download/latest.json";
const RELEASES: &str = "https://github.com/sunerien/lokvyn/releases";
const PLATFORM: &str = "darwin-aarch64";
const MAX_ARCHIVE: u64 = 256 * 1024 * 1024;
const INVALID: &str = "appInvalid";
const NETWORK: &str = "appNetwork";
const INSTALL: &str = "appInstall";
const PUBLIC_KEY: Option<&str> = option_env!("LOKVYN_UPDATER_PUBLIC_KEY");

static ACTIVE: Mutex<Option<Arc<Notify>>> = Mutex::new(None);

fn validate_manifest(data: &Value, current: &Version) -> Result<Option<Value>> {
    let version = data["version"].as_str().ok_or(INVALID)?;
    let v = Version::parse(version).map_err(|_| INVALID)?;
    if !v.pre.is_empty() || !v.build.is_empty() {
        return Err(INVALID);
    }
    let asset = &data["platforms"][PLATFORM];
    // Reject a mixed dynamic/static manifest. The updater may prefer a top-level URL.
    if data.get("url").is_some()
        || data.get("signature").is_some()
        || asset["url"] != format!("{RELEASES}/download/v{version}/Lokvyn.app.tar.gz")
        || !asset["signature"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty())
        || !asset["size"]
            .as_u64()
            .is_some_and(|s| (1..=MAX_ARCHIVE).contains(&s))
        || !data["notes"].is_string()
    {
        return Err(INVALID);
    }
    Ok((v > *current)
        .then(|| json!({"version":version,"size":asset["size"],"notes":data["notes"]})))
}

// Use bounded streaming for both the manifest and the archive. GitHub redirects
// /latest to a versioned asset and then to its signed asset storage URL.
async fn fetch(url: &str, expected: Option<u64>, progress: impl Fn(u64)) -> Result<Vec<u8>> {
    let limit = expected.unwrap_or(1024 * 1024);
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(25))
        .timeout(Duration::from_secs(if expected.is_some() {
            600
        } else {
            20
        }))
        .redirect(reqwest::redirect::Policy::custom(|a| {
            let url = a.url();
            let allowed = match url.host_str() {
                Some("github.com") => url
                    .path()
                    .starts_with("/sunerien/lokvyn/releases/download/"),
                Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com") => {
                    true
                }
                _ => false,
            };
            if allowed && url.scheme() == "https" && a.previous().len() < 5 {
                a.follow()
            } else {
                a.stop()
            }
        }))
        .build()
        .map_err(|_| NETWORK)?;
    let mut response = client.get(url).send().await.map_err(|_| NETWORK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(NETWORK);
    }
    if response.content_length().is_some_and(|size| size > limit) {
        return Err(INVALID);
    }
    let mut buf = Vec::new();
    let mut reported = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if (buf.len() + chunk.len()) as u64 > limit {
            return Err(INVALID);
        }
        buf.extend_from_slice(&chunk);
        let received = buf.len() as u64;
        if received - reported >= 128 * 1024 || received == limit {
            progress(received);
            reported = received;
        }
    }
    if expected.is_some_and(|size| size != buf.len() as u64) {
        return Err(NETWORK);
    }
    Ok(buf)
}

async fn latest(app: &AppHandle) -> Result<Option<(Value, tauri_plugin_updater::Update)>> {
    if !cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        return Err("appUnsupported");
    }
    let key = PUBLIC_KEY
        .filter(|s| !s.trim().is_empty())
        .ok_or("appUnconfigured")?;
    let bytes = fetch(FEED, None, |_| {}).await?;
    let data = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    let Some(offer) = validate_manifest(&data, &app.package_info().version)? else {
        return Ok(None);
    };
    let update = restore(app, key, data)?;
    Ok(Some((offer, update)))
}

// Restoring the bounded manifest requires the signature to bind the version.
fn restore<R: tauri::Runtime>(
    app: &AppHandle<R>,
    key: &str,
    data: Value,
) -> Result<tauri_plugin_updater::Update> {
    app.updater_builder()
        .pubkey(key.trim())
        .target(PLATFORM)
        .endpoints(vec![FEED.parse().map_err(|_| INVALID)?])
        .map_err(|_| INVALID)?
        .build()
        .map_err(|_| INVALID)?
        .restore_update(data)
        .map_err(|_| INVALID)?
        .ok_or(INVALID)
}

#[tauri::command]
pub async fn app_update_check(app: AppHandle) -> Result<Option<Value>> {
    Ok(latest(&app).await?.map(|(offer, _)| offer))
}

#[tauri::command]
pub fn app_update_recovery() -> Result<()> {
    Command::new("/usr/bin/open")
        .arg(format!("{RELEASES}/latest"))
        .status()
        .ok()
        .filter(|s| s.success())
        .map(|_| ())
        .ok_or(NETWORK)
}

fn check_destination(free: u64, readonly: bool) -> Result<()> {
    if readonly {
        return Err("appReadOnly");
    }
    if free < 512 * 1024 * 1024 {
        return Err("appSpace");
    }
    Ok(())
}

fn bundle_path() -> Result<PathBuf> {
    let exe = std::env::current_exe().map_err(|_| INSTALL)?;
    let bundle = exe.ancestors().nth(3).ok_or(INSTALL)?;
    if bundle.extension().is_none_or(|ext| ext != "app")
        || exe != bundle.join("Contents/MacOS/lokvyn")
    {
        return Err("appReadOnly");
    }
    let parent = bundle.parent().ok_or(INSTALL)?;
    check_destination(
        fs2::available_space(bundle).map_err(|_| INSTALL)?,
        parent
            .metadata()
            .map_err(|_| INSTALL)?
            .permissions()
            .readonly()
            || bundle.starts_with("/Volumes")
            || bundle.to_string_lossy().contains("/AppTranslocation/"),
    )?;
    Ok(bundle.to_owned())
}

async fn cancellable<T>(cancel: &Notify, work: impl Future<Output = Result<T>>) -> Result<T> {
    tokio::select! {biased;
        _=cancel.notified()=>Err("appCancelled"),
        result=work=>result
    }
}

#[tauri::command]
pub fn app_update_cancel() {
    if let Some(cancel) = ACTIVE.lock().unwrap().as_ref() {
        cancel.notify_one();
    }
}

// Keep a single recovery archive outside the installation. Tauri swaps the
// bundle atomically on APFS but cannot observe a failure during the next launch.
fn backup(bundle: &Path, dir: &Path) -> Result<()> {
    std::fs::create_dir_all(dir).map_err(|_| INSTALL)?;
    check_destination(fs2::available_space(dir).map_err(|_| INSTALL)?, false)?;
    let staging = tempfile::tempdir_in(dir).map_err(|_| INSTALL)?;
    let zip = staging.path().join("previous.zip");
    let status = Command::new("/usr/bin/ditto")
        .args(["-c", "-k", "--keepParent"])
        .arg(bundle)
        .arg(&zip)
        .status()
        .map_err(|_| INSTALL)?;
    if !status.success() {
        return Err(INSTALL);
    }
    std::fs::rename(zip, dir.join("Lokvyn-previous.zip")).map_err(|_| INSTALL)
}

fn relaunch(bundle: &Path) -> Result<()> {
    Command::new("/usr/bin/open")
        .arg("-n")
        .arg(bundle)
        .status()
        .ok()
        .filter(|s| s.success())
        .map(|_| ())
        .ok_or("appRestart")
}

async fn apply(
    app: &AppHandle,
    version: &str,
    progress: Channel<Value>,
    cancel: &Notify,
) -> Result<()> {
    let bundle = bundle_path()?;
    let (offer, update) = cancellable(cancel, latest(app))
        .await?
        .filter(|(info, _)| info["version"] == version)
        .ok_or("appChanged")?;
    let total = offer["size"].as_u64().ok_or(INVALID)?;
    let report = |received: u64| {
        let _ = progress.send(json!({"phase":"download","received":received,"total":total}));
    };
    report(0);
    let bytes = cancellable(
        cancel,
        fetch(update.download_url.as_str(), Some(total), report),
    )
    .await
    .map_err(|e| if e == NETWORK { "appDownload" } else { e })?;
    let _ = progress.send(json!({"phase":"verify"}));
    update.verify(&bytes).map_err(|_| "appSignature")?;
    let _ = progress.send(json!({"phase":"waiting"}));
    let _engine = cancellable(cancel, async { Ok(OLLAMA_START_LOCK.lock().await) }).await?;
    let _idle = cancellable(cancel, async {
        loop {
            if let Ok(guard) = service::exclusive() {
                return Ok(guard);
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    })
    .await?;
    bundle_path()?;
    let dir = app.path().app_local_data_dir().map_err(|_| INSTALL)?;
    backup(&bundle, &dir)?;
    cancellable(cancel, async { Ok(()) }).await?;
    let _ = progress.send(json!({"phase":"install"}));
    update.install(bytes).map_err(|_| INSTALL)?;
    service::shutdown();
    relaunch(&bundle)?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub async fn app_update_install(
    app: AppHandle,
    version: String,
    progress: Channel<Value>,
) -> Result<()> {
    let cancel = Arc::new(Notify::new());
    {
        let mut slot = ACTIVE.lock().unwrap();
        if slot.is_some() {
            return Err("appBusy");
        }
        *slot = Some(cancel.clone());
    }
    let result = apply(&app, &version, progress, &cancel).await;
    *ACTIVE.lock().unwrap() = None;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_app() -> tauri::App<tauri::test::MockRuntime> {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.package_info_mut().version = "0.0.0-0".parse().unwrap();
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        context.config_mut().plugins = serde_json::from_value(config["plugins"].clone()).unwrap();
        tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap()
    }

    #[test]
    fn updater_initializes_with_the_bundled_configuration() {
        let app = mock_app();
        let update = restore(app.handle(), "test", release()).unwrap();
        assert_eq!(update.version, "0.2.1");
        assert!(update.verify(b"unsigned").is_err());
    }

    #[test]
    #[ignore = "requires a locally signed archive and the corresponding build key"]
    fn signed_release_artifacts() {
        let app = mock_app();
        let dir = PathBuf::from(std::env::var_os("LOKVYN_UPDATE_DIR").unwrap());
        let data: Value =
            serde_json::from_slice(&std::fs::read(dir.join("latest.json")).unwrap()).unwrap();
        let offer = validate_manifest(&data, &app.package_info().version)
            .unwrap()
            .unwrap();
        let sig = std::fs::read_to_string(dir.join("Lokvyn.app.tar.gz.sig")).unwrap();
        assert_eq!(data["platforms"][PLATFORM]["signature"], sig.trim());
        let mut archive = std::fs::read(dir.join("Lokvyn.app.tar.gz")).unwrap();
        assert_eq!(offer["size"], archive.len());
        let key = PUBLIC_KEY.unwrap();
        let update = restore(app.handle(), key, data.clone()).unwrap();
        update.verify(&archive).unwrap();
        let mut substituted = data;
        substituted["version"] = json!(if update.version == "1.0.0" {
            "2.0.0"
        } else {
            "1.0.0"
        });
        let other = restore(app.handle(), key, substituted).unwrap();
        assert!(other.verify(&archive).is_err());
        archive[0] ^= 1;
        assert!(update.verify(&archive).is_err());
    }

    fn release() -> Value {
        json!({"version":"0.2.1","notes":"Better settings","platforms":{"darwin-aarch64":{
            "url":"https://github.com/sunerien/lokvyn/releases/download/v0.2.1/Lokvyn.app.tar.gz",
            "signature":"fixture","size":12345
        }}})
    }

    #[test]
    fn accepts_only_new_stable_releases_for_this_mac() {
        let current = Version::parse("0.2.0").unwrap();
        let data = release();
        let offer = validate_manifest(&data, &current).unwrap().unwrap();
        assert_eq!(offer["version"], "0.2.1");
        assert_eq!(offer["size"], 12345);
        for current in ["0.2.1", "0.3.0"] {
            assert!(validate_manifest(&data, &Version::parse(current).unwrap())
                .unwrap()
                .is_none());
        }
        for v in ["0.3.0-rc.1", "0.3.0+test", "../../bad"] {
            let mut bad = data.clone();
            bad["version"] = json!(v);
            assert!(validate_manifest(&bad, &current).is_err());
        }
        let mut ambiguous = data.clone();
        ambiguous["url"] = json!("https://example.org/other");
        ambiguous["signature"] = json!("other");
        assert!(validate_manifest(&ambiguous, &current).is_err());
        for (key, val) in [
            ("url", json!("https://example.org/Lokvyn.app.tar.gz")),
            ("signature", json!(" ")),
            ("size", json!(0)),
            ("size", json!(u64::MAX)),
        ] {
            let mut bad = data.clone();
            bad["platforms"]["darwin-aarch64"][key] = val;
            assert!(validate_manifest(&bad, &current).is_err());
        }
        assert!(validate_manifest(&json!({"version":"0.2.1","platforms":{}}), &current).is_err());
    }

    #[test]
    fn fails_before_install_for_full_or_unwritable_destinations() {
        assert_eq!(check_destination(1, false), Err("appSpace"));
        assert_eq!(check_destination(u64::MAX, true), Err("appReadOnly"));
        assert_eq!(check_destination(u64::MAX, false), Ok(()));
    }

    #[tokio::test]
    async fn cancellation_interrupts_pending_work() {
        let cancel = tokio::sync::Notify::new();
        cancel.notify_one();
        let work = std::future::pending::<Result<()>>();
        assert_eq!(cancellable(&cancel, work).await, Err("appCancelled"));
    }
}
