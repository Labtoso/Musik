//! macOS: keeping the screen on while the Chillscreen room is open, and the in-app update of Streyn.app.
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;

/// The `caffeinate` that holds the display awake; it also ends by itself when Streyn ends (-w).
static AWAKE: Mutex<Option<Child>> = Mutex::new(None);

pub fn keep_display_on(on: bool) {
    let mut g = AWAKE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(mut c) = g.take() {
        let _ = c.kill();
        let _ = c.wait();
    }
    if on {
        *g = Command::new("/usr/bin/caffeinate").args(["-d", "-w", &std::process::id().to_string()]).spawn().ok();
    }
}

/// The Streyn.app this program runs from (…/Streyn.app/Contents/MacOS/streyn).
pub fn bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let b = exe.parent()?.parent()?.parent()?.to_path_buf();
    (b.extension().and_then(|e| e.to_str()) == Some("app")).then_some(b)
}

/// Puts the new Streyn.app from `archive` (tar.gz of the bundle) in place of the running one and starts it
/// once this run has ended. The old bundle is only removed after the new one is in place.
pub fn install(archive: &Path, target: &Path) -> Result<(), String> {
    let parent = target.parent().ok_or("write")?;
    // unpacked next to the target, so the swap is a rename on the same volume
    let stage = parent.join(".Streyn-update");
    let _ = std::fs::remove_dir_all(&stage);
    std::fs::create_dir_all(&stage).map_err(|_| "write")?;
    let ok = Command::new("/usr/bin/tar").arg("-xzf").arg(archive).arg("-C").arg(&stage).status().map(|s| s.success()).unwrap_or(false);
    let new = stage.join("Streyn.app");
    if !ok || !new.join("Contents/MacOS").is_dir() {
        let _ = std::fs::remove_dir_all(&stage);
        return Err("write".into());
    }
    let old = parent.join(".Streyn-old.app");
    let _ = std::fs::remove_dir_all(&old);
    std::fs::rename(target, &old).map_err(|_| {
        let _ = std::fs::remove_dir_all(&stage);
        "write".to_string()
    })?;
    if std::fs::rename(&new, target).is_err() {
        // the old app goes back, nothing is lost
        let _ = std::fs::rename(&old, target);
        let _ = std::fs::remove_dir_all(&stage);
        return Err("write".into());
    }
    let _ = std::fs::remove_dir_all(&old);
    let _ = std::fs::remove_dir_all(&stage);
    let _ = std::fs::remove_file(archive);
    // `open` starts the new bundle after this process has gone
    Command::new("/bin/sh").arg("-c").arg("sleep 1; exec /usr/bin/open -n \"$0\"").arg(target).spawn().map_err(|_| "write")?;
    Ok(())
}
