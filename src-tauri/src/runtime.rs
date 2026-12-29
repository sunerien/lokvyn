//! A private, versioned Ollama installation. No paths or URLs come from the webview.
pub(super) mod updates;
use flate2::read::GzDecoder;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs::{self, File},
    io::{self, Read, Write},
    net::{SocketAddr, TcpListener},
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Manager};

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "runtimeInvalid";
const STORAGE: &str = "runtimeStorage";
const NETWORK: &str = "runtimeNetwork";
const ADDRESS: &str = "127.0.0.1:11434";
const VERSION: &str = "0.40.26";
const SIZE: u64 = 199_141_603;
const SHA: &str = "9398294c675959cbe0e01aa87682dc01efd36a38d307eaa7ce1ba4bae040ab3c";
const LIMIT: u64 = 1024 * 1024 * 1024;
static CANCEL: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

pub fn root(app: &AppHandle) -> Result<PathBuf> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| STORAGE)?
        .join("runtime"))
}

fn io_error(e: io::Error) -> &'static str {
    if e.kind() == io::ErrorKind::StorageFull {
        "runtimeSpace"
    } else {
        STORAGE
    }
}

fn supported() -> Result<()> {
    let ok = cfg!(all(target_os = "macos", target_arch = "aarch64"))
        && Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|s| s.split('.').next()?.parse::<u32>().ok())
            .is_some_and(|v| v >= 14);
    if ok {
        Ok(())
    } else {
        Err("runtimePlatform")
    }
}

pub fn check_port() -> Result<()> {
    can_install(ADDRESS.parse().unwrap(), &[])
}

fn can_install(addr: SocketAddr, installed: &[OsString]) -> Result<()> {
    // A failed HTTP probe alone does not mean Ollama is absent.
    TcpListener::bind(addr).map_err(|_| "runtimePort")?;
    if installed.iter().any(|p| Path::new(p).is_file()) {
        return Err("runtimeLaunch");
    }
    Ok(())
}

fn check_cancel(flag: &AtomicBool) -> Result<()> {
    if flag.load(Ordering::Acquire) {
        Err("runtimeCancelled")
    } else {
        Ok(())
    }
}

fn verify(mut reader: impl Read, size: u64, digest: &str) -> Result<()> {
    let mut hasher = Sha256::new();
    if io::copy(&mut reader, &mut hasher).map_err(io_error)? != size
        || format!("{:x}", hasher.finalize()) != digest
    {
        return Err(INVALID);
    }
    Ok(())
}

fn library(name: &str) -> bool {
    name.starts_with("lib") && (name.ends_with(".dylib") || name.ends_with(".so"))
}
fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
}

// Only write regular files into a fresh private directory. The official Darwin
// archive also uses same-directory dylib aliases; materialize them as hard links.
fn extract(reader: impl Read, dir: &Path, cancel: &AtomicBool) -> Result<()> {
    let mut archive = tar::Archive::new(reader);
    let mut remaining = LIMIT;
    for (index, item) in archive.entries().map_err(|_| INVALID)?.enumerate() {
        check_cancel(cancel)?;
        let mut entry = item.map_err(|_| INVALID)?;
        let path = entry.path().map_err(|_| INVALID)?.into_owned();
        let raw = path.to_str().ok_or(INVALID)?.trim_end_matches('/');
        let (parent, name) = raw.split_once('/').unwrap_or(("", raw));
        let metal = |s: &str| matches!(s, "mlx_metal_v3" | "mlx_metal_v4");
        // macOS tar writes AppleDouble metadata alongside the Metal shaders.
        // Never materialize these resource forks or apply their extended attributes.
        if index < 256
            && metal(parent)
            && name == "._mlx.metallib"
            && entry.header().entry_type().is_file()
            && entry.size() <= 64 * 1024
        {
            continue;
        }
        if index >= 256
            || path.is_absolute()
            || !safe_name(name)
            || (!parent.is_empty() && !metal(parent))
        {
            return Err(INVALID);
        }
        let target = dir.join(&path);
        let kind = entry.header().entry_type();
        if kind.is_dir() && parent.is_empty() && metal(name) {
            fs::create_dir(target).map_err(io_error)?;
            continue;
        }
        if kind.is_symlink() && library(name) && parent.is_empty() {
            let source = entry.link_name().map_err(|_| INVALID)?.ok_or(INVALID)?;
            let alias = source
                .to_str()
                .filter(|s| safe_name(s) && library(s))
                .ok_or(INVALID)?;
            fs::hard_link(dir.join(alias), target).map_err(|_| INVALID)?;
            continue;
        }
        let executable =
            matches!(name, "ollama" | "llama-server" | "llama-quantize") || library(name);
        let data =
            name.ends_with("_LICENSE") || name.ends_with("_NOTICE") || name == "mlx.metallib";
        if !kind.is_file() || !(executable || data) {
            return Err(INVALID);
        }
        remaining = remaining.checked_sub(entry.size()).ok_or(INVALID)?;
        let mut file = File::create_new(&target).map_err(io_error)?;
        if io::copy(&mut entry, &mut file).map_err(io_error)? != entry.size() {
            return Err(INVALID);
        }
        #[cfg(unix)]
        if executable {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o700))
                .map_err(io_error)?;
        }
    }
    if !dir.join("ollama").is_file() || !dir.join("llama-server").is_file() {
        return Err(INVALID);
    }
    Ok(())
}

fn validate(dir: &Path) -> Result<()> {
    // Require Ollama's Developer ID on all native code, including helpers.
    let mut command = Command::new("/usr/bin/codesign");
    command.args([
        "--verify",
        "--strict",
        r#"-R=anchor apple generic and certificate leaf[subject.OU] = "3MU9H2V9Y9""#,
    ]);
    let mut dirs = vec![dir.to_owned()];
    while let Some(parent) = dirs.pop() {
        for item in fs::read_dir(&parent).map_err(io_error)? {
            let item = item.map_err(io_error)?;
            let kind = item.file_type().map_err(io_error)?;
            let path = item.path();
            if kind.is_dir() && parent == dir {
                dirs.push(path);
                continue;
            }
            if !kind.is_file() {
                return Err(INVALID);
            }
            let name = item.file_name();
            let name = name.to_str().ok_or(INVALID)?;
            if !name.ends_with("_LICENSE") && !name.ends_with("_NOTICE") && name != "mlx.metallib" {
                command.arg(path);
            }
        }
    }
    if !dir.join("ollama").is_file()
        || !dir.join("llama-server").is_file()
        || !command.output().is_ok_and(|o| o.status.success())
    {
        return Err(INVALID);
    }
    Ok(())
}

pub fn current(root: &Path) -> Result<Option<PathBuf>> {
    let dir = root.join(updates::active(root)?);
    if dir.is_symlink() {
        return Err(INVALID);
    }
    if !dir.try_exists().map_err(io_error)? {
        if root.join("active").exists() {
            return Err(INVALID);
        }
        return Ok(None);
    }
    validate(&dir)?;
    Ok(Some(dir.join("ollama")))
}

fn client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(45))
        .timeout(Duration::from_secs(1200))
        .redirect(reqwest::redirect::Policy::custom(|a| {
            if a.previous().len() <= 4
                && a.url().scheme() == "https"
                && matches!(
                    a.url().host_str(),
                    Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")
                )
            {
                a.follow()
            } else {
                a.stop()
            }
        }))
        .build()
        .map_err(|_| NETWORK)
}

struct Package {
    version: String,
    size: u64,
    digest: String,
}
impl Package {
    fn initial() -> Self {
        Self {
            version: VERSION.to_owned(),
            size: SIZE,
            digest: SHA.to_owned(),
        }
    }
    fn url(version: &str) -> String {
        format!("https://github.com/ollama/ollama/releases/download/v{version}/ollama-darwin.tgz")
    }
}

async fn download(file: &mut File, pkg: &Package, progress: &impl Fn(Value)) -> Result<()> {
    let url = Package::url(&pkg.version);
    let mut response = client()?.get(url).send().await.map_err(|_| NETWORK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(NETWORK);
    }
    if response.content_length().is_some_and(|s| s != pkg.size) {
        return Err(INVALID);
    }
    let mut total = 0;
    let mut last = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        total += chunk.len() as u64;
        if total > pkg.size {
            return Err(INVALID);
        }
        file.write_all(&chunk).map_err(io_error)?;
        if total - last >= 512 * 1024 || total == pkg.size {
            last = total;
            progress(json!({"phase":"download","total":pkg.size,"received":total}));
        }
    }
    if total == pkg.size {
        Ok(())
    } else {
        Err(NETWORK)
    }
}

fn lock_root(root: &Path) -> Result<File> {
    fs::create_dir_all(root).map_err(io_error)?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join("install.lock"))
        .map_err(io_error)?;
    lock.try_lock().map_err(|_| "runtimeBusy")?;
    for item in fs::read_dir(root).map_err(io_error)? {
        let item = item.map_err(io_error)?;
        if item.file_name().to_string_lossy().starts_with(".staging-")
            && item.file_type().map_err(io_error)?.is_dir()
        {
            fs::remove_dir_all(item.path()).map_err(io_error)?;
        }
    }
    Ok(lock)
}

async fn install(root: &Path, flag: Arc<AtomicBool>, progress: impl Fn(Value)) -> Result<()> {
    supported()?;
    let _lock = lock_root(root)?;
    if current(root)?.is_some() {
        return Ok(());
    }
    let pkg = Package::initial();
    let stage = stage_package(root, pkg, flag.clone(), progress).await?;
    check_cancel(&flag)?;
    fs::rename(stage.path().join("package"), root.join(VERSION)).map_err(io_error)
}

fn check_space(free: u64, archive_size: u64) -> Result<()> {
    if free < archive_size + LIMIT {
        return Err("runtimeSpace");
    }
    Ok(())
}

async fn stage_package(
    root: &Path,
    pkg: Package,
    flag: Arc<AtomicBool>,
    progress: impl Fn(Value),
) -> Result<tempfile::TempDir> {
    check_space(fs2::available_space(root).map_err(io_error)?, pkg.size)?;
    let stage = tempfile::Builder::new()
        .prefix(".staging-")
        .tempdir_in(root)
        .map_err(io_error)?;
    let archive = stage.path().join("download.tgz");
    progress(json!({"phase":"download","total":pkg.size,"received":0}));
    let mut file = File::create_new(&archive).map_err(io_error)?;
    tokio::select! {
        result=download(&mut file,&pkg,&progress)=>result?,
        _=async{while !flag.load(Ordering::Acquire){tokio::time::sleep(Duration::from_millis(100)).await;}}=>return Err("runtimeCancelled")
    }
    drop(file);
    progress(json!({"phase":"verify"}));
    tauri::async_runtime::spawn_blocking(move || {
        unpack(&archive, stage.path(), &pkg, &flag)?;
        Ok(stage)
    })
    .await
    .map_err(|_| STORAGE)?
}

fn unpack(archive: &Path, stage: &Path, pkg: &Package, flag: &AtomicBool) -> Result<()> {
    verify(
        File::open(archive).map_err(io_error)?,
        pkg.size,
        &pkg.digest,
    )?;
    check_cancel(flag)?;
    let dir = stage.join("package");
    fs::create_dir(&dir).map_err(io_error)?;
    extract(
        GzDecoder::new(File::open(archive).map_err(io_error)?),
        &dir,
        flag,
    )?;
    fs::write(
        dir.join("OLLAMA_LICENSE"),
        include_bytes!("../OLLAMA_LICENSE"),
    )
    .map_err(io_error)?;
    validate(&dir)?;
    check_cancel(flag)?;
    Ok(())
}

#[tauri::command]
pub fn runtime_cancel() {
    if let Some(flag) = CANCEL.lock().unwrap().as_ref() {
        flag.store(true, Ordering::Release);
    }
}

#[tauri::command]
pub async fn runtime_install(app: AppHandle, progress: Channel<Value>) -> Result<()> {
    let _guard = super::OLLAMA_START_LOCK
        .try_lock()
        .map_err(|_| "runtimeBusy")?;
    let root = root(&app)?;
    can_install(ADDRESS.parse().unwrap(), &super::ollama_executables())?;
    let flag = Arc::new(AtomicBool::new(false));
    *CANCEL.lock().unwrap() = Some(flag.clone());
    let result = install(&root, flag, |p| {
        let _ = progress.send(p);
    })
    .await;
    *CANCEL.lock().unwrap() = None;
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    #[ignore = "set LOKVYN_ARCHIVE to the pinned Darwin tarball for an offline macOS check"]
    fn real_archive() {
        let Some(archive) = std::env::var_os("LOKVYN_ARCHIVE") else {
            return;
        };
        let root = tempfile::tempdir().unwrap();
        let stage = tempfile::tempdir_in(root.path()).unwrap();
        let dest = root.path().join(VERSION);
        unpack(
            Path::new(&archive),
            stage.path(),
            &Package::initial(),
            &AtomicBool::new(false),
        )
        .unwrap();
        fs::rename(stage.path().join("package"), &dest).unwrap();
        assert_eq!(current(root.path()).unwrap(), Some(dest.join("ollama")));
        tauri::async_runtime::block_on(install(
            root.path(),
            Arc::new(AtomicBool::new(false)),
            |_| panic!("unexpected download"),
        ))
        .unwrap();
    }

    #[test]
    fn skips_appledouble_shader_metadata_and_keeps_the_shader() {
        let root = tempfile::tempdir().unwrap();
        let mut archive = tar::Builder::new(Vec::new());
        for name in [
            "ollama",
            "llama-server",
            "mlx_metal_v3/",
            "mlx_metal_v3/._mlx.metallib",
            "mlx_metal_v3/mlx.metallib",
        ] {
            let mut header = tar::Header::new_gnu();
            let bytes: &[u8] = if name.ends_with('/') {
                header.set_entry_type(tar::EntryType::Directory);
                &[]
            } else {
                b"shader"
            };
            header.set_size(bytes.len() as u64);
            archive.append_data(&mut header, name, bytes).unwrap();
        }
        extract(
            Cursor::new(archive.into_inner().unwrap()),
            root.path(),
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(!root.path().join("mlx_metal_v3/._mlx.metallib").exists());
        assert_eq!(
            fs::read(root.path().join("mlx_metal_v3/mlx.metallib")).unwrap(),
            b"shader"
        );
    }

    #[test]
    fn pin_rejects_changed_content_and_wrong_size() {
        assert!(verify(
            &b"abc"[..],
            3,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        )
        .is_ok());
        assert!(verify(
            &b"abc"[..],
            4,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        )
        .is_err());
        assert!(verify(
            &b"abd"[..],
            3,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        )
        .is_err());
    }
    #[test]
    fn rejects_links_and_unexpected_archive_paths() {
        for (name, kind) in [
            ("ollama", tar::EntryType::Symlink),
            ("other", tar::EntryType::Regular),
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let mut tar = tar::Builder::new(Vec::new());
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(kind);
            header.set_size(1);
            tar.append_data(&mut header, name, Cursor::new([1]))
                .unwrap();
            assert!(extract(
                Cursor::new(tar.into_inner().unwrap()),
                tmp.path(),
                &AtomicBool::new(false)
            )
            .is_err());
            assert_eq!(tmp.path().read_dir().unwrap().count(), 0);
        }
    }
    #[test]
    fn stages_are_private_and_concurrent_setup_does_not_remove_the_active_one() {
        let root = tempfile::tempdir().unwrap();
        let lock = lock_root(root.path()).unwrap();
        let stage = root.path().join(".staging-interrupted");
        fs::create_dir(&stage).unwrap();
        assert_eq!(lock_root(root.path()).unwrap_err(), "runtimeBusy");
        assert!(stage.exists());
        drop(lock);
        let _retry = lock_root(root.path()).unwrap();
        assert!(!stage.exists());
    }

    #[test]
    fn an_alias_cannot_escape_the_staging_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let mut builder = tar::Builder::new(Vec::new());
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Symlink);
        header.set_size(0);
        builder
            .append_link(&mut header, "libbad.dylib", "../libbad.dylib")
            .unwrap();
        assert_eq!(
            extract(
                Cursor::new(builder.into_inner().unwrap()),
                tmp.path(),
                &AtomicBool::new(false)
            ),
            Err(INVALID)
        );
        assert_eq!(tmp.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn insufficient_space_prevents_staging() {
        assert_eq!(check_space(SIZE + LIMIT - 1, SIZE), Err("runtimeSpace"));
        assert_eq!(check_space(SIZE + LIMIT, SIZE), Ok(()));
        assert_eq!(io_error(io::ErrorKind::StorageFull.into()), "runtimeSpace");
    }

    #[test]
    fn cancellation_is_checked_before_extraction() {
        let tmp = tempfile::tempdir().unwrap();
        let mut builder = tar::Builder::new(Vec::new());
        let mut header = tar::Header::new_gnu();
        header.set_size(1);
        builder
            .append_data(&mut header, "ollama", Cursor::new([1]))
            .unwrap();
        assert_eq!(
            extract(
                Cursor::new(builder.into_inner().unwrap()),
                tmp.path(),
                &AtomicBool::new(true)
            ),
            Err("runtimeCancelled")
        );
        assert_eq!(tmp.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn busy_port_or_installed_binary_never_proposes_setup() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = port.local_addr().unwrap();
        assert_eq!(can_install(addr, &[]), Err("runtimePort"));
        drop(port);
        assert!(can_install(addr, &["/usr/bin/true".into()]).is_err());
        assert!(can_install(addr, &[]).is_ok());
    }
}
