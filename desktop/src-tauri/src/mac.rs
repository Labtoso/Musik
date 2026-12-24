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
    // only a complete, intact app for this Mac replaces the one that works now
    if !ok || !new.join("Contents/MacOS/streyn").is_file() || !sound(&new) {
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
    if std::fs::remove_dir_all(&old).is_err() {
        eprintln!("old app copy left at {}, removed on the next start", old.display());
    }
    let _ = std::fs::remove_dir_all(&stage);
    let _ = std::fs::remove_file(archive);
    // the new app starts once this one has really ended, so there are never two
    Command::new("/bin/sh")
        .arg("-c")
        .arg("while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; exec /usr/bin/open \"$0\"")
        .arg(target)
        .arg(std::process::id().to_string())
        .spawn()
        .map_err(|_| "write")?;
    Ok(())
}

/// The signature of the whole bundle holds and the program runs on Apple silicon.
fn sound(app: &Path) -> bool {
    let signed = Command::new("/usr/bin/codesign").args(["--verify", "--deep", "--strict"]).arg(app).status().map(|s| s.success()).unwrap_or(false);
    let arch = Command::new("/usr/bin/lipo")
        .arg("-archs")
        .arg(app.join("Contents/MacOS/streyn"))
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).split_whitespace().any(|a| a == "arm64"))
        .unwrap_or(false);
    signed && arch
}

/// Left over from an update whose old copy could not be removed right away.
pub fn clean_leftovers() {
    if let Some(parent) = bundle().as_deref().and_then(Path::parent) {
        for n in [".Streyn-old.app", ".Streyn-update"] {
            let p = parent.join(n);
            if p.exists() {
                let _ = std::fs::remove_dir_all(p);
            }
        }
    }
}
