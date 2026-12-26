use std::{env, path::PathBuf, process::Command};

fn sysctl(key: &str) -> Option<String> {
    let output = Command::new("/usr/sbin/sysctl")
        .args(["-n", key])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8(output.stdout).ok()?.trim().to_owned();
    (!value.is_empty() && value.len() <= 128).then_some(value)
}

fn disk_bytes(output: &str) -> Option<u64> {
    // POSIX df -kP: filesystem, blocks, used, available, capacity, mount point.
    let mut columns = output.lines().nth(1)?.split_whitespace();
    let available = columns.nth(3)?.parse::<u64>().ok()?;
    columns.next()?.strip_suffix('%')?.parse::<u32>().ok()?;
    available.checked_mul(1024)
}

fn model_storage() -> Option<PathBuf> {
    if let Some(path) = env::var_os("OLLAMA_MODELS").filter(|path| !path.is_empty()) {
        let path = PathBuf::from(path);
        // A missing external volume must not be measured as the boot volume.
        return (path.is_absolute() && path.is_dir()).then_some(path);
    }
    let home = env::home_dir()?;
    let mut path = home.join(".ollama/models");
    while !path.try_exists().ok()? {
        if path.is_symlink() || path == home || !path.pop() {
            return None;
        }
    }
    path.is_dir().then_some(path)
}

fn model_disk_bytes() -> Option<u64> {
    let output = Command::new("/bin/df")
        .env("LC_ALL", "C")
        .arg("-kP")
        .arg(model_storage()?)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    disk_bytes(&String::from_utf8_lossy(&output.stdout))
}

pub fn snapshot() -> serde_json::Value {
    let memory = sysctl("hw.memsize")
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|value| *value > 0);
    serde_json::json!({
        "memoryBytes": memory,
        "chip": sysctl("machdep.cpu.brand_string"),
        "diskBytes": model_disk_bytes(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_available_kib_from_posix_df() {
        assert_eq!(disk_bytes("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk 12345 444 11901 4% /model data\n"), Some(11901*1024));
        assert_eq!(disk_bytes("header\n/dev/disk 123 123 0 100% /"), Some(0));
        for invalid in [
            "",
            "header\n/dev/disk 1 1 -1 100% /",
            "header\n/dev/disk 1 2 18446744073709551615 0% /",
            "header\nwrong shape",
        ] {
            assert_eq!(disk_bytes(invalid), None);
        }
    }
}
