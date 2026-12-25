//! Streyn's own Tailscale connection (sidecar "streyn-net", installed next to the app like the
//! offline server). Used when neither the home address nor a Tailscale app on this computer
//! reaches the server: it joins the tailnet by itself (userspace, no admin rights, no network
//! adapter) and serves the server on [`ORIGIN`]. It quits when its standard input closes, and on
//! Windows it sits in the app's job object, so it never outlives Streyn. A watchdog restarts it
//! when it stops answering.
use crate::{load_config, update_config};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::AppHandle;

pub const ORIGIN: &str = "http://127.0.0.1:8486";
const LISTEN: &str = "127.0.0.1:8486";

struct Proc {
    child: Child,
    // held open: when Streyn ends (also after a crash) the pipe closes and streyn-net quits
    _stdin: Option<ChildStdin>,
}
static PROC: Mutex<Option<Proc>> = Mutex::new(None);
static WANTED: AtomicBool = AtomicBool::new(false);
static WATCHDOG: AtomicBool = AtomicBool::new(false);
/// Raised by every release: a start that began before it does not leave the program running.
static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static LAST_ERROR: Mutex<&'static str> = Mutex::new("");
/// Random per start: the program echoes it, so a different program on the same port is never trusted.
static SECRET: Mutex<String> = Mutex::new(String::new());
/// When the last start failed: no new try for two minutes, so offline mode is not held up.
static FAILED_AT: Mutex<Option<Instant>> = Mutex::new(None);

pub fn bin() -> PathBuf {
    let dir = std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)).unwrap_or_default();
    dir.join(if cfg!(windows) { "streyn-net.exe" } else { "streyn-net" })
}
fn state_dir() -> Option<PathBuf> {
    // next to the offline downloads (not in the cache folder: the login must stay)
    let s = &crate::dirs::get().storage;
    Some(s.parent().map(|p| p.join("Tailscale")).unwrap_or_else(|| s.join("Tailscale")))
}

/// Logged in once (or a key is waiting) and the program is there: it can start without asking anyone.
pub fn usable(app: &AppHandle) -> bool {
    let c = load_config(app);
    bin().is_file() && c.net_target.is_some() && (c.net_ready || c.net_key.is_some())
}
/// Usable and it did not just fail.
pub fn worth_trying(app: &AppHandle) -> bool {
    let recent = FAILED_AT.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|t| t.elapsed() < Duration::from_secs(120));
    !recent && usable(app)
}
/// Session of the page that set the connection up, handed once to the page opened through it.
pub fn take_auth(app: &AppHandle) -> Option<String> {
    update_config(app, |c| c.net_auth.take()).ok().flatten()
}
pub fn running() -> bool {
    PROC.lock().unwrap_or_else(|e| e.into_inner()).as_mut().is_some_and(|p| matches!(p.child.try_wait(), Ok(None)))
}

/// Our own program is running and logged in (asks it, not the server).
pub fn up() -> bool {
    let secret = SECRET.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if secret.is_empty() || !running() {
        return false;
    }
    ureq::get(&format!("{ORIGIN}/.streyn-net/status"))
        .timeout(Duration::from_millis(800))
        .call()
        .ok()
        .and_then(|r| r.into_json::<serde_json::Value>().ok())
        .is_some_and(|v| v.get("state").and_then(|s| s.as_str()) == Some("running") && v.get("secret").and_then(|s| s.as_str()) == Some(secret.as_str()))
}

/// What the settings show.
pub fn info(app: &AppHandle) -> serde_json::Value {
    let c = load_config(app);
    serde_json::json!({
        "supported": bin().is_file(),
        "ready": c.net_ready,
        "running": running(),
        "error": *LAST_ERROR.lock().unwrap_or_else(|e| e.into_inner()),
    })
}

/// A key the server handed out (asked by the page with its own session): log in once, keep the login.
pub fn enroll(app: &AppHandle, key: &str, target: &str, auth: &str) {
    if !key.starts_with("tskey-") || !(target.starts_with("http://") || target.starts_with("https://")) || target.len() > 300 || key.len() > 300 {
        return;
    }
    let (key, target) = (key.to_string(), target.trim_end_matches('/').to_string());
    let auth = (auth.len() == 64 && auth.bytes().all(|b| b.is_ascii_hexdigit())).then(|| auth.to_string());
    let _ = update_config(app, |c| {
        c.net_key = Some(key);
        c.net_target = Some(target);
        if auth.is_some() {
            c.net_auth = auth;
        }
    });
    *FAILED_AT.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let app = app.clone();
    std::thread::spawn(move || {
        // a running helper still has the old target or login: start it again with the new one
        stop();
        // only for the login: if no page uses it now, it rests again
        if start_inner(&app, true) && !WANTED.load(Ordering::SeqCst) {
            stop();
        }
        *FAILED_AT.lock().unwrap_or_else(|e| e.into_inner()) = None;
    });
}

pub fn forget(app: &AppHandle) {
    release();
    let _ = update_config(app, |c| {
        c.net_key = None;
        c.net_target = None;
        c.net_auth = None;
        c.net_ready = false;
    });
    if let Some(d) = state_dir() {
        let _ = std::fs::remove_dir_all(d);
    }
}

/// Starts the connection if needed and keeps it up. True once the server can be reached through it.
pub fn ensure(app: &AppHandle) -> bool {
    WANTED.store(true, Ordering::SeqCst);
    let ok = up() || start(app);
    if !ok && *LAST_ERROR.lock().unwrap_or_else(|e| e.into_inner()) != "cancelled" {
        *FAILED_AT.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    }
    if ok && !WATCHDOG.swap(true, Ordering::SeqCst) {
        let app = app.clone();
        std::thread::spawn(move || watchdog(app));
    }
    ok
}

/// No longer needed (the home address works again): ends it.
pub fn release() {
    WANTED.store(false, Ordering::SeqCst);
    GENERATION.fetch_add(1, Ordering::SeqCst);
    stop();
}

pub fn stop() {
    if let Some(mut p) = PROC.lock().unwrap_or_else(|e| e.into_inner()).take() {
        drop(p._stdin.take());
        let _ = p.child.kill();
        let _ = p.child.wait();
    }
}

fn set_error(e: &'static str) {
    *LAST_ERROR.lock().unwrap_or_else(|e| e.into_inner()) = e;
}

static STARTING: Mutex<()> = Mutex::new(());

fn start(app: &AppHandle) -> bool {
    start_inner(app, false)
}

fn start_inner(app: &AppHandle, for_login: bool) -> bool {
    let _one = STARTING.lock().unwrap_or_else(|e| e.into_inner());
    let gen = GENERATION.load(Ordering::SeqCst);
    // released meanwhile (and not the login run): the program must not stay
    let cancelled = || !for_login && GENERATION.load(Ordering::SeqCst) != gen;
    if up() {
        return true;
    }
    let cfg = load_config(app);
    let (Some(target), Some(dir), b) = (cfg.net_target.clone(), state_dir(), bin()) else { return false };
    if !b.is_file() {
        return false;
    }
    stop();
    let _ = std::fs::create_dir_all(&dir);
    let secret = make_secret();
    let mut cmd = Command::new(&b);
    cmd.current_dir(&dir)
        .env("STREYN_NET_DIR", dir.join("state"))
        .env("STREYN_NET_TARGET", &target)
        .env("STREYN_NET_LISTEN", LISTEN)
        .env("STREYN_NET_NAME", device_name())
        .env("STREYN_NET_SECRET", &secret)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(std::fs::File::create(dir.join("net.log")).map(Stdio::from).unwrap_or_else(|_| Stdio::null()));
    if let Some(k) = &cfg.net_key {
        cmd.env("TS_AUTHKEY", k);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // no console window
    }
    let Ok(mut child) = cmd.spawn() else {
        set_error("start");
        return false;
    };
    #[cfg(windows)]
    if !crate::win::tie_to_app(&child) {
        eprintln!("streyn-net could not be tied to the app; it ends when its input closes");
    }
    let stdin = child.stdin.take();
    let pid = child.id();
    *SECRET.lock().unwrap_or_else(|e| e.into_inner()) = secret;
    *PROC.lock().unwrap_or_else(|e| e.into_inner()) = Some(Proc { child, _stdin: stdin });
    if cancelled() {
        stop();
        set_error("cancelled");
        return false;
    }
    let first = cfg.net_key.is_some();
    // longer than the program's own 45 s, so a refused key ends with its answer (exit 3), not with a kill here
    let deadline = Instant::now() + Duration::from_secs(if first { 55 } else { 30 });
    while Instant::now() < deadline {
        // stopped meanwhile (the home address works again): no need to wait any longer
        let mine = PROC.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|p| p.child.id() == pid);
        if !mine {
            set_error("cancelled");
            return false;
        }
        if cancelled() {
            stop();
            set_error("cancelled");
            return false;
        }
        let ended = PROC.lock().unwrap_or_else(|e| e.into_inner()).as_mut().and_then(|p| p.child.try_wait().ok().flatten());
        if let Some(status) = ended {
            *PROC.lock().unwrap_or_else(|e| e.into_inner()) = None;
            if status.code() == Some(3) {
                // no login, or the key was refused: the page asks the server for a new one
                let _ = update_config(app, |c| {
                    c.net_ready = false;
                    c.net_key = None;
                });
                set_error("login");
            } else {
                set_error("exit");
            }
            return false;
        }
        if up() {
            let _ = update_config(app, |c| {
                c.net_ready = true;
                c.net_key = None;
            });
            set_error("");
            return true;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    set_error("timeout");
    stop();
    false
}

fn make_secret() -> String {
    // the time and this process are enough to tell our helper from another program on the port
    use std::hash::{BuildHasher, Hasher};
    let mut out = String::new();
    for i in 0..2u64 {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(i);
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        h.write_u32(std::process::id());
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

/// Every 15 s while wanted: two misses in a row (or the program ended) start it again, with growing pauses.
fn watchdog(app: AppHandle) {
    let mut misses = 0;
    let mut pause = Duration::from_secs(2);
    while WANTED.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_secs(15));
        if !WANTED.load(Ordering::SeqCst) {
            break;
        }
        let alive = running();
        if alive && up() {
            misses = 0;
            pause = Duration::from_secs(2);
            continue;
        }
        misses += 1;
        if misses < 2 && alive {
            continue;
        }
        if !usable(&app) {
            break;
        }
        if start(&app) {
            misses = 0;
            pause = Duration::from_secs(2);
        } else {
            std::thread::sleep(pause);
            pause = (pause * 2).min(Duration::from_secs(60));
        }
    }
    WATCHDOG.store(false, Ordering::SeqCst);
}

fn device_name() -> String {
    let host = std::env::var(if cfg!(windows) { "COMPUTERNAME" } else { "HOSTNAME" }).unwrap_or_default();
    let mut n: String = host.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    n = n.trim_matches('-').chars().take(40).collect();
    format!("streyn-{}", if n.is_empty() { "desktop".into() } else { n })
}
