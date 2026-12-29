//! Service ownership is a live Child handle, never a PID supplied by a client.
use super::{check_version, ollama_executables, runtime, OLLAMA_START_LOCK, OLLAMA_VERSION_URL};
use serde_json::{json, Value};
use std::{
    ffi::OsString,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU32, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::AppHandle;
use tokio::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};

type Result<T> = std::result::Result<T, &'static str>;
static OPERATIONS: RwLock<()> = RwLock::const_new(());
static NEXT: AtomicU32 = AtomicU32::new(1);
static PROCESS: Mutex<Option<Owned>> = Mutex::new(None);

pub(super) fn activity() -> Result<RwLockReadGuard<'static, ()>> {
    OPERATIONS.try_read().map_err(|_| "busy")
}
pub(super) fn exclusive() -> Result<RwLockWriteGuard<'static, ()>> {
    OPERATIONS.try_write().map_err(|_| "runtimeInUse")
}

struct Owned {
    child: Child,
    id: u32,
    source: &'static str,
}
fn live(slot: &mut Option<Owned>) -> Option<&mut Owned> {
    if slot
        .as_mut()
        .is_some_and(|p| matches!(p.child.try_wait(), Ok(Some(_))))
    {
        *slot = None;
    }
    slot.as_mut()
}

fn stop(slot: &mut Option<Owned>, id: u32) -> Result<()> {
    let p = live(slot).filter(|p| p.id == id).ok_or("runtimeExternal")?;
    // An unreaped child retains its PID. Keep the slot locked through wait.
    #[cfg(unix)]
    {
        let _ = Command::new("/bin/kill")
            .args(["-TERM", &p.child.id().to_string()])
            .output();
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if p.child.try_wait().map_err(|_| "runtimeStop")?.is_some() {
                *slot = None;
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(40));
        }
    }
    p.child.kill().map_err(|_| "runtimeStop")?;
    p.child.wait().map_err(|_| "runtimeStop")?;
    *slot = None;
    Ok(())
}

pub(super) fn stop_owned(id: u32) -> Result<()> {
    stop(&mut PROCESS.lock().unwrap(), id)
}

pub(super) fn shutdown() {
    let mut slot = PROCESS.lock().unwrap();
    if let Some(id) = live(&mut slot).map(|p| p.id) {
        let _ = stop(&mut slot, id);
    }
}

pub(super) fn owner() -> Option<(u32, &'static str)> {
    live(&mut PROCESS.lock().unwrap()).map(|p| (p.id, p.source))
}

fn status(version: String) -> Value {
    if let Some((id, source)) = owner() {
        json!({"version":version,"source":source,"owner":id})
    } else {
        json!({"version":version,"source":"external"})
    }
}

pub(super) async fn start(
    url: &str,
    executables: &[OsString],
    timeout: Duration,
    source: &'static str,
) -> Result<Value> {
    if let Ok(version) = check_version(url, Duration::from_millis(500)).await {
        return Ok(status(version));
    }
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    {
        let mut slot = PROCESS.lock().unwrap();
        if live(&mut slot).is_some() {
            return Err("runtimeStarting");
        }
        let child = executables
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
            .ok_or("runtimeLaunch")?;
        *slot = Some(Owned { child, id, source });
    }
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if !matches!(owner(),Some((current,_)) if current==id) {
            return Err("runtimeLaunch");
        }
        if let Ok(v) = check_version(url, Duration::from_millis(500)).await {
            if matches!(owner(),Some((current,_)) if current==id) {
                return Ok(status(v));
            }
            return Err("runtimeLaunch");
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let _ = stop(&mut PROCESS.lock().unwrap(), id);
    Err("runtimeTimeout")
}

pub(super) async fn connect(app: &AppHandle) -> Result<Value> {
    if let Ok(v) = check_version(OLLAMA_VERSION_URL, Duration::from_secs(2)).await {
        return Ok(status(v));
    }
    runtime::check_port()?;
    let mut paths = ollama_executables();
    paths.retain(|p| std::path::Path::new(p).is_file());
    let source = if paths.is_empty() {
        let root = runtime::root(app)?;
        let path = tauri::async_runtime::spawn_blocking(move || runtime::current(&root))
            .await
            .map_err(|_| "runtimeStorage")??
            .ok_or("runtimeMissing")?;
        paths.push(path.into_os_string());
        "managed"
    } else {
        "system"
    };
    start(OLLAMA_VERSION_URL, &paths, Duration::from_secs(15), source).await
}

// An HTTP failure says nothing about whether our child is still running.
// Return only live ownership data, never a stale version or the OS process ID.
fn connection_error(error: &'static str, slot: &mut Option<Owned>) -> Value {
    match live(slot) {
        Some(child) => json!({"owner": child.id, "source": child.source}),
        None => json!(error),
    }
}

#[tauri::command]
pub async fn ollama_probe() -> std::result::Result<Value, Value> {
    check_version(OLLAMA_VERSION_URL, Duration::from_secs(3))
        .await
        .map(status)
        .map_err(|error| connection_error(error, &mut PROCESS.lock().unwrap()))
}

#[tauri::command]
pub async fn ollama_connection(app: AppHandle) -> std::result::Result<Value, Value> {
    let _guard = OLLAMA_START_LOCK.lock().await;
    connect(&app)
        .await
        .map_err(|error| connection_error(error, &mut PROCESS.lock().unwrap()))
}

#[tauri::command]
pub async fn runtime_control(app: AppHandle, owner: u32, restart: bool) -> Result<Option<Value>> {
    let _guard = OLLAMA_START_LOCK.try_lock().map_err(|_| "runtimeBusy")?;
    let _idle = exclusive()?;
    stop_owned(owner)?;
    if restart {
        connect(&app).await.map(Some)
    } else {
        Ok(None)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "opt-in test with a verified isolated runtime and idle loopback port"]
    async fn managed_lifecycle() {
        let Some(dir) = std::env::var_os("LOKVYN_TEST_ROOT") else {
            return;
        };
        let exe = runtime::current(std::path::Path::new(&dir))
            .unwrap()
            .unwrap();
        runtime::check_port().unwrap();
        let paths = [exe.into_os_string()];
        struct Cleanup;
        impl Drop for Cleanup {
            fn drop(&mut self) {
                shutdown();
            }
        }
        let _cleanup = Cleanup;
        let launch = || async {
            let _guard = OLLAMA_START_LOCK.lock().await;
            start(
                OLLAMA_VERSION_URL,
                &paths,
                Duration::from_secs(15),
                "managed",
            )
            .await
            .unwrap()
        };
        let (a, b) = tokio::join!(launch(), launch());
        assert_eq!(a, b);
        let (id, source) = owner().unwrap();
        assert_eq!(source, "managed");
        let probe = ollama_probe().await.unwrap();
        assert_eq!(probe["owner"], id);
        let models =
            super::super::fetch_models("http://127.0.0.1:11434/api/tags", Duration::from_secs(3))
                .await
                .unwrap();
        assert!(!models.is_empty());
        stop(&mut PROCESS.lock().unwrap(), id).unwrap();
        assert!(ollama_probe().await.is_err());
        launch().await;
        let new_id = owner().unwrap().0;
        assert_ne!(id, new_id);
        assert_eq!(
            stop(&mut PROCESS.lock().unwrap(), id),
            Err("runtimeExternal")
        );
        let mut outside = PROCESS.lock().unwrap().take().unwrap();
        assert_eq!(ollama_probe().await.unwrap()["source"], "external");
        shutdown();
        assert!(outside.child.try_wait().unwrap().is_none());
        outside.child.kill().unwrap();
        outside.child.wait().unwrap();
        launch().await;
        shutdown();
        assert!(ollama_probe().await.is_err());
    }
    #[test]
    fn external_process_and_stale_owner_are_never_stopped() {
        let mut slot = None;
        assert_eq!(stop(&mut slot, 99), Err("runtimeExternal"));
        let child = std::process::Command::new("/bin/sleep")
            .arg("30")
            .spawn()
            .unwrap();
        slot = Some(Owned {
            child,
            id: 7,
            source: "system",
        });
        assert_eq!(
            connection_error("unavailable", &mut slot),
            json!({"owner":7,"source":"system"})
        );
        assert_eq!(stop(&mut slot, 6), Err("runtimeExternal"));
        assert!(slot.as_mut().unwrap().child.try_wait().unwrap().is_none());
        assert_eq!(stop(&mut slot, 7), Ok(()));
        assert!(slot.is_none());
    }
    #[test]
    fn exited_children_lose_ownership() {
        let mut child = std::process::Command::new("/usr/bin/true").spawn().unwrap();
        child.wait().unwrap();
        let mut slot = Some(Owned {
            child,
            id: 7,
            source: "managed",
        });
        assert_eq!(
            connection_error("unavailable", &mut slot),
            json!("unavailable")
        );
        assert!(live(&mut slot).is_none());
        assert!(slot.is_none());
    }
    #[test]
    fn active_operations_block_disruptive_actions() {
        let guard = activity().unwrap();
        assert_eq!(exclusive().unwrap_err(), "runtimeInUse");
        drop(guard);
        let _exclusive = exclusive().unwrap();
        assert!(activity().is_err());
    }
}
