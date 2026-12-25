// Streyn desktop: asks once for the server address, then shows the web app served by the server.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod dirs;
mod discord;
mod net;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(windows)]
mod win;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Default, Serialize, Deserialize, Clone)]
struct Config {
    server: Option<String>,
    /// Address for on the go (e.g. Tailscale), reported by the server.
    #[serde(default)]
    remote: Option<String>,
    /// key for the server this app starts for offline mode
    #[serde(default)]
    off_key: Option<String>,
    /// the whole server runs on this computer while the app is open (no home server), see `ensure_device`
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    local: bool,
    /// Linux: draw with the graphics card (Settings > Hardware acceleration); None = decided by the app
    #[serde(default, skip_serializing_if = "Option::is_none")]
    gpu: Option<bool>,
    /// Streyn's own Tailscale connection: the server's address in the tailnet, see net.rs
    #[serde(default, skip_serializing_if = "Option::is_none")]
    net_target: Option<String>,
    /// logged in to Tailscale once (the login is kept by streyn-net)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    net_ready: bool,
    /// one-time key for the first login, removed once it worked
    #[serde(default, skip_serializing_if = "Option::is_none")]
    net_key: Option<String>,
    /// session of the page that set it up, handed to the page opened through the connection
    #[serde(default, skip_serializing_if = "Option::is_none")]
    net_auth: Option<String>,
}

/// Linux: how WebKitGTK draws the page, set before the first web view exists.
/// Without a working graphics driver WebKitGTK still composites every frame with OpenGL, which then runs on the
/// processor (Mesa llvmpipe): even an empty page scrolls at under 20 frames per second in a large window, in every
/// theme. Drawing without compositing is more than twice as fast there. With a graphics card it stays on, unless
/// the user switched it off in the settings. Returns whether the graphics card is used.
#[cfg(target_os = "linux")]
fn linux_gfx(cfg: &Config) -> bool {
    let set = |k: &'static str| {
        // a value the user set himself always wins
        if std::env::var_os(k).is_none() {
            std::env::set_var(k, "1");
            GFX_SET.lock().unwrap_or_else(|e| e.into_inner()).push(k);
        }
    };
    // NVIDIA's own driver and WebKitGTK's DMA-BUF renderer: very slow drawing or a blank window
    if std::path::Path::new("/proc/driver/nvidia/version").exists() {
        set("WEBKIT_DISABLE_DMABUF_RENDERER");
    }
    let on = cfg.gpu.unwrap_or_else(has_gpu);
    if !on {
        set("WEBKIT_DISABLE_COMPOSITING_MODE");
    }
    // WebKitGTK reads any value but "0" as "off"
    on && std::env::var("WEBKIT_DISABLE_COMPOSITING_MODE").map_or(true, |v| v == "0")
}

/// The variables set by linux_gfx: taken away again before a restart, so the new run decides afresh.
#[cfg(target_os = "linux")]
static GFX_SET: std::sync::Mutex<Vec<&'static str>> = std::sync::Mutex::new(Vec::new());

/// A graphics card this user may draw with: a DRM render node (/dev/dri/renderD*) that opens for reading and writing.
#[cfg(target_os = "linux")]
fn has_gpu() -> bool {
    std::fs::read_dir("/dev/dri")
        .map(|d| {
            d.flatten().any(|e| {
                e.file_name().to_string_lossy().starts_with("renderD")
                    && std::fs::OpenOptions::new().read(true).write(true).open(e.path()).is_ok()
            })
        })
        .unwrap_or(false)
}

fn config_path(_app: &AppHandle) -> Option<PathBuf> {
    Some(dirs::get().prefs.clone())
}

fn load_config(app: &AppHandle) -> Config {
    read_config(app).unwrap_or_default()
}

/// The saved settings. A missing file is a fresh start; a damaged one is kept as `<name>.bak` and
/// counts as a fresh start too. A file that exists but cannot be read is an error, so nothing
/// overwrites it with empty settings.
fn read_config(app: &AppHandle) -> std::io::Result<Config> {
    let p = config_path(app).ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "no config folder"))?;
    // bytes, not a string: invalid UTF-8 is damaged content like broken JSON
    match std::fs::read(&p) {
        Ok(s) => match serde_json::from_slice(&s) {
            Ok(c) => Ok(c),
            Err(_) => {
                let mut bak = p.clone().into_os_string();
                bak.push(".bak");
                std::fs::rename(&p, PathBuf::from(bak))?;
                Ok(Config::default())
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
        Err(e) => Err(e),
    }
}

/// Every change of the settings goes through here: read, change and write under one lock, so two
/// changes at the same time never undo each other, and nothing is written when reading failed.
fn update_config<R>(app: &AppHandle, f: impl FnOnce(&mut Config) -> R) -> std::io::Result<R> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut cfg = read_config(app)?;
    let r = f(&mut cfg);
    save_config(app, &cfg)?;
    Ok(r)
}

/// Written next to the target first and then moved into place, so an interrupted write never
/// leaves a cut-off config.json behind.
fn save_config(app: &AppHandle, cfg: &Config) -> std::io::Result<()> {
    let p = config_path(app).ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "no config folder"))?;
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let data = serde_json::to_string_pretty(cfg).map_err(std::io::Error::other)?;
    // Each save has its own temp file, so two saves at the same time never write into one file.
    // A leftover file with the same name (crash, reused process id) is never touched: pick the next name.
    static SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let (tmp, mut f) = loop {
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let tmp = p.with_extension(format!("json.{}-{n}.tmp", std::process::id()));
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp) {
            Ok(f) => break (tmp, f),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && n < 1000 => continue,
            Err(e) => return Err(e),
        }
    };
    // Only the file this save created is cleaned up on failure.
    let result = {
        use std::io::Write;
        f.write_all(data.as_bytes()).and_then(|_| f.sync_all())
    }
    .and_then(|_| {
        drop(f);
        std::fs::rename(&tmp, &p)
    });
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// "192.168.1.50" -> "http://192.168.1.50:8484"
fn normalize(input: &str) -> Option<String> {
    let mut s = input.trim().to_string();
    if s.is_empty() {
        return None;
    }
    if !s.to_lowercase().starts_with("http://") && !s.to_lowercase().starts_with("https://") {
        s = format!("http://{s}");
    }
    let mut u = Url::parse(&s).ok()?;
    let host = u.host_str()?.to_string();
    let has_tld = host.rsplit('.').next().map(|t| t.len() >= 2 && t.chars().all(|c| c.is_ascii_alphabetic())).unwrap_or(false)
        && host.contains('.');
    if u.port().is_none() && u.scheme() == "http" && !has_tld {
        u.set_port(Some(8484)).ok()?;
    }
    Some(u.origin().ascii_serialization())
}

fn check(origin: &str) -> &'static str {
    probe(origin, 6).0
}

/// State of a server plus the address for on the go it reports.
fn probe(origin: &str, secs: u64) -> (&'static str, Option<String>) {
    let res = ureq::get(&format!("{origin}/api/info")).timeout(Duration::from_secs(secs)).call();
    match res {
        Ok(r) => match r.into_json::<serde_json::Value>() {
            Ok(v) if v.get("app").and_then(|a| a.as_str()) == Some("musik") => {
                let remote = v.get("remote").and_then(|r| r.as_str()).map(|r| r.trim_end_matches('/').to_string()).filter(|r| r.starts_with("http"));
                ("ok", remote)
            }
            _ => ("notmusik", None),
        },
        Err(_) => ("offline", None),
    }
}

fn open_server(win: &WebviewWindow, origin: &str) {
    if let Ok(url) = Url::parse(&format!("{origin}/")) {
        let _ = win.navigate(url);
    }
}

#[tauri::command]
async fn connect(app: AppHandle, window: WebviewWindow, server: String) -> String {
    let Some(origin) = normalize(&server) else { return "offline".into() };
    // the server on this computer is started with "Run on this device", not typed in
    if Url::parse(&origin).map(|u| u.port() == Some(8486) && matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))).unwrap_or(false) {
        return "notmusik".into();
    }
    let o = origin.clone();
    // the check and the config file both block, so neither runs on the async handler itself
    let state = tauri::async_runtime::spawn_blocking(move || {
        let (state, remote) = probe(&o, 6);
        if state == "ok" {
            // kept for this run too, so the server opened below counts as Streyn's own even if the save fails
            *CONNECTED.lock().unwrap_or_else(|e| e.into_inner()) = [Some(o.clone()), remote.clone()];
            // a failed save only means the address is asked again on the next start
            let _ = update_config(&app, |c| {
                c.server = Some(o.clone());
                c.remote = remote;
                c.local = false;
            });
            // a server elsewhere was picked: the one on this computer is not needed any more
            stop_device();
        }
        state
    })
    .await
    .unwrap_or("offline");
    if state == "ok" {
        open_server(&window, &origin);
    }
    state.into()
}

#[tauri::command]
fn saved_server(app: AppHandle) -> String {
    let cfg = load_config(&app);
    // the server on this computer has no address to show or type
    if cfg.local {
        return String::new();
    }
    cfg.server.unwrap_or_default()
}

/// "local" when the server runs on this computer: the start page then shows "Starting local server".
#[tauri::command]
fn saved_mode(app: AppHandle) -> &'static str {
    if load_config(&app).local {
        "local"
    } else {
        "server"
    }
}

/// Connect page → "Run on this device", and the start page when that is saved: from now on the app starts
/// its own server; opens it once it answers. Fails with "local" (not started) or "write" (not saved).
#[tauri::command]
async fn use_local(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let gen = LOCAL_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let r = tauri::async_runtime::spawn_blocking(move || {
        // already saved: nothing to write (a settings file that cannot be written does not stop the start)
        if !load_config(&app).local {
            update_config(&app, |c| {
                c.local = true;
                c.server = Some(DEVICE.to_string());
                c.remote = None;
            })
            .map_err(|_| "write".to_string())?;
        }
        if ensure_device() {
            Ok(())
        } else {
            Err("local".to_string())
        }
    })
    .await
    .map_err(|_| "local".to_string())?;
    // "Cancel" meanwhile: the connect page stays
    if LOCAL_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen {
        return Err("cancel".into());
    }
    if r.is_ok() {
        open_server(&window, DEVICE);
    }
    r
}
/// Raised by every start and by "Cancel": a start that was cancelled does not open the server any more.
static LOCAL_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// "Cancel" on the "Starting local server" screen: back to the connect page, the server on this computer stops
/// and is not started again on the next launch.
#[tauri::command]
async fn cancel_local(app: AppHandle) {
    LOCAL_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let _ = tauri::async_runtime::spawn_blocking(move || {
        stop_device();
        let _ = update_config(&app, |c| {
            if c.local {
                c.local = false;
                c.server = None;
            }
        });
    })
    .await;
}

/// The "Run on this device" button only shows when the server file came with the app.
#[tauri::command]
fn can_local() -> bool {
    server_bin().is_file()
}

// ---- self-update: download the latest build from the release page and swap it in
fn download(url: &str, dest: &std::path::Path, win: &WebviewWindow) -> Result<(), String> {
    let res = ureq::get(url).set("User-Agent", "Streyn-Desktop").timeout(Duration::from_secs(600)).call().map_err(|_| "offline".to_string())?;
    // the length is only comparable when the body arrives as sent (not unpacked on the way)
    let total: u64 = if res.header("Content-Encoding").is_none() { res.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(0) } else { 0 };
    let result = write_body(res, total, dest, win);
    if result.is_err() {
        // a cut-off file is never run or swapped in
        let _ = std::fs::remove_file(dest);
    }
    result
}

fn write_body(res: ureq::Response, total: u64, dest: &std::path::Path, win: &WebviewWindow) -> Result<(), String> {
    use std::io::{Read, Write};
    let mut r = res.into_reader();
    let mut f = std::fs::File::create(dest).map_err(|_| "write".to_string())?;
    let (mut done, mut last, mut buf) = (0u64, -1i64, vec![0u8; 64 * 1024]);
    loop {
        let n = r.read(&mut buf).map_err(|_| "offline".to_string())?;
        if n == 0 {
            break;
        }
        f.write_all(&buf[..n]).map_err(|_| "write".to_string())?;
        done += n as u64;
        if total > 0 {
            let p = (done * 100 / total) as i64;
            if p != last {
                last = p;
                let _ = win.eval(&format!("window.updProgress && window.updProgress({p})"));
            }
        }
    }
    if done < 1_000_000 || (total > 0 && done != total) {
        return Err("offline".into());
    }
    f.sync_all().map_err(|_| "write".to_string())?;
    Ok(())
}

fn do_update(app: &AppHandle, win: &WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    {
        // the official installer from the release page, kept in the app's own folder (not in temp)
        let dir = dirs::get().data.join("updates");
        std::fs::create_dir_all(&dir).map_err(|_| "write".to_string())?;
        let installer = dir.join("Streyn-setup.exe");
        download("https://github.com/Labtoso/Musik/releases/latest/download/Streyn.exe", &installer, win)?;
        // the setup replaces streyn-server.exe too: the servers of this app let go of it first
        stop_device();
        if let Some(mut c) = LOCAL_PROC.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        // /S works without questions, /R opens Streyn again when it is done. The setup does not
        // touch this running app: it renames the in-use file and this app closes itself below.
        std::process::Command::new(&installer).args(["/S", "/R"]).spawn().map_err(|_| "write".to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        let target = std::env::var_os("APPIMAGE").map(PathBuf::from).ok_or_else(|| "unsupported".to_string())?;
        let new = target.with_extension("new");
        download("https://github.com/Labtoso/Musik/releases/latest/download/Streyn.AppImage", &new, win)?;
        std::fs::set_permissions(&new, std::fs::Permissions::from_mode(0o755)).map_err(|_| "write".to_string())?;
        std::fs::rename(&new, &target).map_err(|_| "write".to_string())?;
        let mut cmd = std::process::Command::new("sh");
        cmd.arg("-c").arg("sleep 1; exec \"$0\"").arg(&target);
        // the new version decides about the graphics card afresh; only what the user set himself goes along
        for k in GFX_SET.lock().unwrap_or_else(|e| e.into_inner()).iter() {
            cmd.env_remove(k);
        }
        cmd.spawn().map_err(|_| "write".to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        // the whole Streyn.app as tar.gz from the release page, swapped in place of this one
        let target = mac::bundle().ok_or_else(|| "unsupported".to_string())?;
        let dir = dirs::get().data.join("updates");
        std::fs::create_dir_all(&dir).map_err(|_| "write".to_string())?;
        let archive = dir.join("Streyn-macOS.app.tar.gz");
        download("https://github.com/Labtoso/Musik/releases/latest/download/Streyn-macOS.app.tar.gz", &archive, win)?;
        mac::install(&archive, &target)?;
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        let _ = win;
        return Err("unsupported".into());
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(600));
        app.exit(0);
    });
    Ok(())
}

#[tauri::command]
async fn self_update(app: AppHandle, window: WebviewWindow) -> Result<&'static str, String> {
    // one update at a time: a reloaded update page must not write into the file the first one downloads
    static RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if RUNNING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Ok("busy");
    }
    let win = window.clone();
    let r = tauri::async_runtime::spawn_blocking(move || do_update(&app, &window)).await.map_err(|_| "write".to_string()).and_then(|r| r);
    if let Err(e) = &r {
        RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
        // a page loaded again meanwhile got "busy" and waits: it learns about the failure here
        let _ = win.eval(&format!("window.updFailed && window.updFailed({:?})", e));
    }
    r.map(|_| "ok")
}

/// Back from the update page to the server.
#[tauri::command]
fn open_saved(app: AppHandle, window: WebviewWindow) {
    let cfg = load_config(&app);
    if cfg.local {
        return open_home(&window);
    }
    if let Some(s) = cfg.server {
        open_server(&window, &s);
    }
}

/// Open a page in the system browser (Spotify sign-in and other outside links).
fn open_browser(url: &str) {
    if url.starts_with("https://") || url.starts_with("http://") {
        let _ = open::that_detached(url);
    }
}

/// Pages that belong in the app window: its own pages, the offline server and the saved server
/// addresses (home and on the go). Everything else on the web opens in the system browser.
fn is_app_page(app: &AppHandle, url: &Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") {
        return true;
    }
    if url.host_str() == Some("tauri.localhost") {
        return true;
    }
    let origin = url.origin().ascii_serialization();
    if origin == LOCAL {
        return true;
    }
    let cfg = load_config(app);
    if origin == net::ORIGIN && cfg.net_target.is_some() {
        return true;
    }
    let connected = CONNECTED.lock().unwrap_or_else(|e| e.into_inner()).clone();
    [cfg.server, cfg.remote].iter().chain(connected.iter()).flatten().any(|s| s.trim_end_matches('/') == origin)
}
/// The server (and its address for on the go) connected to in this run, see `connect`.
static CONNECTED: std::sync::Mutex<[Option<String>; 2]> = std::sync::Mutex::new([None, None]);

/// Shown on top of an outside page if one ever ends up in the app window: one arrow back to Streyn.
const BACK_BUTTON: &str = r#"(function () {
  if (document.getElementById('streyn-back')) return;
  var b = document.createElement('button');
  b.id = 'streyn-back';
  b.type = 'button';
  b.title = 'Back to Streyn';
  b.setAttribute('aria-label', 'Back to Streyn');
  b.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>';
  b.style.cssText = 'position:fixed;top:14px;left:14px;z-index:2147483647;width:40px;height:40px;border-radius:50%;border:0;display:grid;place-items:center;background:rgba(18,18,20,.88);color:#fff;cursor:pointer;box-shadow:0 4px 18px rgba(0,0,0,.4);backdrop-filter:blur(8px)';
  b.onclick = function () { if (history.length > 1) history.back(); else location.href = 'musik-win://home'; };
  (document.body || document.documentElement).appendChild(b);
})();"#;

// ---- offline mode: the Streyn server runs on this computer (sidecar "streyn-server") and keeps copies of playlists
const LOCAL: &str = "http://127.0.0.1:8485";
static LOCAL_PROC: std::sync::Mutex<Option<std::process::Child>> = std::sync::Mutex::new(None);

fn off_dir(_app: &AppHandle) -> Option<PathBuf> {
    Some(dirs::get().storage.clone())
}
/// The key is fixed once per run, so the offline server and every call use the same one even if
/// the config file cannot be written.
fn off_key(app: &AppHandle) -> String {
    static KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    KEY.get_or_init(|| new_or_saved_off_key(app)).clone()
}
fn new_or_saved_off_key(app: &AppHandle) -> String {
    if let Some(k) = load_config(app).off_key.filter(|k| k.len() >= 32) {
        return k;
    }
    let fresh = make_key();
    // if this fails, the key still holds for this run; the next run makes a new one and restarts the server with it.
    // A key saved by another start meanwhile wins, so both use the same one.
    update_config(app, |c| match c.off_key.clone().filter(|k| k.len() >= 32) {
        Some(k) => k,
        None => {
            c.off_key = Some(fresh.clone());
            fresh.clone()
        }
    })
    .unwrap_or(fresh)
}
/// Key of this run for the app's own `musik-win://` calls, see `on_navigation`.
fn nav_key() -> &'static str {
    static KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    KEY.get_or_init(make_key)
}
fn make_key() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut k = String::new();
    for i in 0..4u64 {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(i ^ std::process::id() as u64);
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        k.push_str(&format!("{:016x}", h.finish()));
    }
    k
}
/// Settings → Offline → folder button: shows the downloaded songs in Explorer / the file manager.
fn open_off_folder(app: &AppHandle) {
    let Some(dir) = off_dir(app) else { return };
    let songs = dir.join("music").join("songs");
    let target = if songs.is_dir() {
        songs
    } else {
        let _ = std::fs::create_dir_all(&dir);
        dir
    };
    // the file manager itself, no shell in between
    #[cfg(windows)]
    let _ = std::process::Command::new("explorer.exe").arg(&target).spawn();
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg(&target).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let _ = std::process::Command::new("xdg-open").arg(&target).spawn();
}
fn has_offline(app: &AppHandle) -> bool {
    off_dir(app).map(|d| ["streyn.db", "musik.db"].iter().any(|f| d.join("data").join(f).exists())).unwrap_or(false) && server_bin().is_file()
}
fn server_bin() -> PathBuf {
    let dir = std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)).unwrap_or_default();
    dir.join(if cfg!(windows) { "streyn-server.exe" } else { "streyn-server" })
}
fn local_up() -> bool {
    ureq::get(&format!("{LOCAL}/api/info"))
        .timeout(Duration::from_millis(800))
        .call()
        .ok()
        .and_then(|r| r.into_json::<serde_json::Value>().ok())
        .map(|v| v.get("offline").and_then(|o| o.as_bool()) == Some(true))
        .unwrap_or(false)
}
fn ensure_local(app: &AppHandle) -> bool {
    let mut guard = LOCAL_PROC.lock().unwrap_or_else(|e| e.into_inner());
    if local_up() {
        return true;
    }
    let (Some(dir), bin) = (off_dir(app), server_bin()) else { return false };
    if !bin.is_file() {
        return false;
    }
    let _ = std::fs::create_dir_all(&dir);
    if let Some(mut c) = guard.take() {
        let _ = c.kill();
    }
    let mut cmd = std::process::Command::new(&bin);
    cmd.current_dir(&dir)
        .env("STREYN_OFFLINE", "1")
        .env("STREYN_KEY", off_key(app))
        .env("HOST", "127.0.0.1")
        .env("PORT", "8485")
        .env("DATA_DIR", dir.join("data"))
        .env("MUSIC_DIRS", dir.join("music"))
        .env("SCAN_INTERVAL", "0")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let Ok(child) = cmd.spawn() else { return false };
    // the server ends together with this app, even after a crash
    // If that is not possible, the server is still ended by the exit handler below on a normal exit.
    #[cfg(windows)]
    if !win::tie_to_app(&child) {
        eprintln!("offline server could not be tied to the app; it ends with a normal exit only");
    }
    *guard = Some(child);
    for _ in 0..40 {
        if local_up() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    false
}
fn local_call(app: &AppHandle, method: &str, path: &str, body: &str) -> String {
    // Only the offline API of the local server. The check runs on the URL as it will be sent, after
    // "." / ".." segments (also percent-encoded ones) are resolved, so no path can reach another endpoint.
    let Ok(url) = Url::parse(&format!("{LOCAL}{path}")) else { return String::new() };
    if !path.starts_with("/api/offline/")
        || path.contains('\\')
        || url.host_str() != Some("127.0.0.1")
        || url.port() != Some(8485)
        || !url.path().starts_with("/api/offline/")
    {
        return String::new();
    }
    // Nothing downloaded yet: answer without starting the offline server. Only a download
    // (POST /api/offline/add) starts it.
    if !has_offline(app) && !(method == "POST" && path == "/api/offline/add") {
        return if path == "/api/offline/status" { r#"{"sets":[]}"#.into() } else { String::new() };
    }
    if !ensure_local(app) {
        return String::new();
    }
    let req = ureq::request(method, url.as_str()).set("x-musik-key", &off_key(app)).timeout(Duration::from_secs(15));
    let res = if body.is_empty() { req.call() } else { req.set("Content-Type", "application/json").send_string(body) };
    match res {
        Ok(r) | Err(ureq::Error::Status(_, r)) => r.into_string().unwrap_or_default(),
        Err(_) => String::new(),
    }
}
fn open_local(app: AppHandle, win: WebviewWindow) {
    std::thread::spawn(move || {
        if ensure_local(&app) {
            open_server(&win, LOCAL);
        } else {
            let _ = win.eval("window.showError && window.showError('offline')");
        }
    });
}
/// Home address, then the address for on the go, then the playlists kept on this computer.
fn open_best(app: AppHandle, win: WebviewWindow) {
    let cfg = load_config(&app);
    if cfg.local {
        return open_home(&win);
    }
    let Some(server) = cfg.server.clone() else {
        if has_offline(&app) {
            return open_local(app, win);
        }
        // no server saved: the connect page, so "go online" never does nothing
        if let Ok(u) = Url::parse(home_url()) {
            let _ = win.navigate(u);
        }
        return;
    };
    std::thread::spawn(move || {
        let (state, remote) = probe(&server, 3);
        if state == "ok" {
            if remote.is_some() && remote != cfg.remote {
                // only while this is still the saved server (another address may have been picked meanwhile)
                let _ = update_config(&app, |c| {
                    if c.server.as_deref() == Some(server.as_str()) {
                        c.remote = remote;
                    }
                });
            }
            net::release();
            open_server(&win, &server);
        } else if let Some(r) = cfg.remote.as_deref().filter(|r| check(r) == "ok") {
            net::release();
            open_server(&win, r);
        } else if net::worth_trying(&app) && net::ensure(&app) && check(net::ORIGIN) == "ok" {
            // neither address answers, no Tailscale app here: Streyn's own Tailscale connection.
            // The page there is a new address for the web view: it gets the session along, once.
            let hand = net::take_auth(&app).map(|a| format!("#/?auth={a}")).unwrap_or_default();
            if let Ok(u) = Url::parse(&format!("{}/{hand}", net::ORIGIN)) {
                let _ = win.navigate(u);
            }
        } else if has_offline(&app) {
            open_local(app, win);
        } else {
            let _ = win.eval("window.showError && window.showError('offline')");
        }
    });
}

// ---- on this device: the whole Streyn server runs on this computer while the app is open (no home server).
// Same file as the offline server (streyn-server next to the app), started in its own mode: only on
// 127.0.0.1, no other programs started, updated with the app, ends with the app.
const DEVICE: &str = "http://127.0.0.1:8486";
static DEVICE_PROC: std::sync::Mutex<Option<std::process::Child>> = std::sync::Mutex::new(None);

/// Database, covers and song cache of the server on this computer (next to the offline storage).
fn device_dir() -> PathBuf {
    let s = &dirs::get().storage;
    s.parent().map(|p| p.join("Server")).unwrap_or_else(|| s.join("Server"))
}
/// Key of this run for the server on this computer: only with it can the first account be created, and the
/// server proves with it that it is the one this app started (not another program on the same port).
fn device_key() -> &'static str {
    static KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    KEY.get_or_init(make_key)
}
fn device_proof() -> String {
    use sha2::Digest;
    sha2::Sha256::digest(format!("streyn-local:{}", device_key()).as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}
fn device_up() -> bool {
    ureq::get(&format!("{DEVICE}/api/info"))
        .timeout(Duration::from_millis(1500))
        .call()
        .ok()
        .and_then(|r| r.into_json::<serde_json::Value>().ok())
        .map(|v| v.get("local").and_then(|o| o.as_bool()) == Some(true) && v.get("proof").and_then(|p| p.as_str()) == Some(device_proof().as_str()))
        .unwrap_or(false)
}
/// Whether the server this app started is still running (None: none started).
fn own_alive(g: &mut Option<std::process::Child>) -> bool {
    g.as_mut().map(|c| matches!(c.try_wait(), Ok(None))).unwrap_or(false)
}
/// Starts the server on this computer unless it already answers. It reads its standard input: when this
/// app ends in any way (closed, crashed, killed), the pipe closes and the server stops by itself.
/// The lock is only held to start it, never while waiting, so closing the app is never held up.
fn ensure_device() -> bool {
    if device_up() {
        return true;
    }
    {
        let mut guard = DEVICE_PROC.lock().unwrap_or_else(|e| e.into_inner());
        // a server of ours that is only busy (first start, a scan) is waited for, not started twice
        if !own_alive(&mut guard) {
            let bin = server_bin();
            let dir = device_dir();
            if !bin.is_file() || std::fs::create_dir_all(dir.join("data")).is_err() {
                return false;
            }
            let log = std::fs::File::create(dir.join("server.log")).ok();
            let mut cmd = std::process::Command::new(&bin);
            cmd.current_dir(&dir)
                .env("STREYN_LOCAL", "1")
                .env("STREYN_KEY", device_key())
                .env("HOST", "127.0.0.1")
                .env("PORT", "8486")
                .env("PUBLIC_PORT", "0")
                .env("DATA_DIR", dir.join("data"))
                .stdin(std::process::Stdio::piped());
            // settings of a home server installed on the same computer do not belong here
            for k in ["STREYN_OFFLINE", "MUSIK_OFFLINE", "MUSIK_LOCAL", "MUSIK_KEY", "STREYN_ENV", "MUSIK_ENV", "STREYN_DOCKER", "MUSIK_DOCKER", "REMOTE_URL", "PUBLIC_URL", "PUBLIC_HOST", "WEB_DIR", "YTDLP_PATH", "MUSIC_DIRS", "AUDIO_CACHE_DIR", "SERVER_NAME"] {
                cmd.env_remove(k);
            }
            match log.as_ref().and_then(|f| Some((f.try_clone().ok()?, f.try_clone().ok()?))) {
                Some((o, e)) => {
                    cmd.stdout(o).stderr(e);
                }
                None => {
                    cmd.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
                }
            }
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            let Ok(child) = cmd.spawn() else { return false };
            #[cfg(windows)]
            if !win::tie_to_app(&child) {
                eprintln!("local server could not be tied to the app; it ends when the app closes its input");
            }
            *guard = Some(child);
        }
    }
    // the first start creates the database: up to half a minute
    let until = std::time::Instant::now() + Duration::from_secs(30);
    while std::time::Instant::now() < until {
        if device_up() {
            return true;
        }
        // ended (port taken by another program, damaged file) or stopped meanwhile: no point in waiting
        if !own_alive(&mut DEVICE_PROC.lock().unwrap_or_else(|e| e.into_inner())) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    stop_device();
    false
}
fn stop_device() {
    let child = DEVICE_PROC.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(mut c) = child {
        let _ = c.kill();
        let _ = c.wait();
    }
}
/// The start page starts the server on this computer itself (use_local) and shows "Starting local server".
fn open_home(win: &WebviewWindow) {
    if let Ok(u) = Url::parse(home_url()) {
        let _ = win.navigate(u);
    }
}

#[tauri::command]
fn use_offline(app: AppHandle, window: WebviewWindow) {
    open_local(app, window);
}

/// The "Offline" button on the connect page only shows when something was downloaded.
#[tauri::command]
fn can_offline(app: AppHandle) -> bool {
    has_offline(&app)
}

fn query_param(url: &Url, key: &str) -> String {
    url.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.to_string()).unwrap_or_default()
}

fn home_url() -> &'static str {
    if cfg!(windows) {
        "http://tauri.localhost/index.html"
    } else {
        "tauri://localhost/index.html"
    }
}

fn main() {
    #[cfg(windows)]
    {
        let args: Vec<String> = std::env::args().skip(1).collect();
        if args.iter().any(|a| a == "--uninstall") {
            if !win::uninstall(args.iter().any(|a| a.eq_ignore_ascii_case("/S"))) {
                std::process::exit(1);
            }
            return;
        }
        win::clean_leftovers();
    }
    #[cfg(target_os = "macos")]
    mac::clean_leftovers();
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![connect, saved_server, saved_mode, use_local, cancel_local, can_local, self_update, open_saved, use_offline, can_offline])
        .setup(|app| {
            // folders like Spotify's, files of earlier versions moved over before anything reads them
            dirs::init(app.handle());
            let handle = app.handle().clone();
            // Linux: graphics card or not, before the web view starts (the settings show and switch it)
            #[cfg(target_os = "linux")]
            let gpu = if linux_gfx(&load_config(&handle)) { "true" } else { "false" };
            #[cfg(not(target_os = "linux"))]
            let gpu = "null";
            // Available on every page, also on the server's web app: switch back to the connect page.
            // The key for the app's functions only goes to the top page (Windows runs this script in frames too).
            // The webview's own right-click menu (back, reload, inspect) never shows; text fields keep copy and paste.
            let init = format!(
                "(function () {{ var K = window.top === window ? {:?} : ''; window.musikDesktop = {{ version: {:?}, frameless: true, mac: {}, changeServer: function () {{ location.href = {:?} + '?change=1'; }}, update: function () {{ location.href = {:?} + '?update=1'; }}, win: function (a) {{ location.href = 'musik-win://' + a; }}, offlineCall: {}, net: {}, netInfo: function (id) {{ location.href = 'musik-win://netinfo?k=' + K + '&cb=' + id; }}, netEnroll: function (key, target, auth) {{ location.href = 'musik-win://netenroll?k=' + K + '&key=' + encodeURIComponent(key) + '&target=' + encodeURIComponent(target) + '&auth=' + encodeURIComponent(auth || ''); }}, netForget: function () {{ location.href = 'musik-win://netforget?k=' + K; }}, openFolder: function () {{ location.href = 'musik-win://folder?k=' + K; return true; }}, goOnline: function () {{ location.href = 'musik-win://goonline?k=' + K; }}, discord: function (j) {{ location.href = 'musik-win://discord?k=' + K + '&d=' + encodeURIComponent(j); }}, awake: function (on) {{ location.href = 'musik-win://awake?k=' + K + '&on=' + (on ? 1 : 0); }}, open: function (u) {{ location.href = 'musik-win://open?k=' + K + '&u=' + encodeURIComponent(u); }}, gpu: {}, localKey: window.top === window && location.origin === {:?} ? {:?} : '', setGpu: function (on) {{ location.href = 'musik-win://gpu?k=' + K + '&on=' + (on ? 1 : 0); }} }}; document.addEventListener('contextmenu', function (e) {{ var t = e.target; if (!(t && t.closest && t.closest('input, textarea, [contenteditable]:not([contenteditable=\"false\"])'))) e.preventDefault(); }}, true); }})();",
                nav_key(),
                app.package_info().version.to_string(),
                cfg!(target_os = "macos"),
                home_url(),
                home_url(),
                if server_bin().is_file() {
                    "function (m, p, b, id) { location.href = 'musik-win://offline?k=' + K + '&m=' + encodeURIComponent(m) + '&p=' + encodeURIComponent(p) + '&b=' + encodeURIComponent(b || '') + '&cb=' + id; }"
                } else {
                    "null"
                },
                net::bin().is_file(),
                gpu,
                DEVICE,
                device_key()
            );
            let wh = app.handle().clone();
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()));
            if let Some(b) = dirs::get().browser.clone() {
                // %LOCALAPPDATA%\Streyn\Browser, like Spotify's Browser folder
                builder = builder.data_directory(b);
            }
            // macOS: the web app's bar reaches up to the top edge, the real window buttons (traffic lights) sit in it
            #[cfg(target_os = "macos")]
            {
                builder = builder
                    .title_bar_style(tauri::TitleBarStyle::Overlay)
                    .hidden_title(true)
                    .traffic_light_position(tauri::LogicalPosition::new(20.0, 25.0));
            }
            let win = builder
                .title("Streyn")
                // drag and drop stays with the page: a picture dropped on a cover, rows dragged in lists
                .disable_drag_drop_handler()
                .inner_size(1280.0, 820.0)
                .min_inner_size(380.0, 560.0)
                // dark from the first frame, no white flash before the page has loaded
                .theme(Some(tauri::Theme::Dark))
                .background_color(tauri::window::Color(17, 18, 20, 255))
                // own dark title bar like Spotify, drawn by the web app (window.musikDesktop.win)
                .decorations(cfg!(target_os = "macos"))
                // files the web app makes itself (algorithm export, Wrapped picture) go into the Downloads
                // folder under their own name; downloads of anything else are refused
                .on_download(|_, event| match event {
                    tauri::webview::DownloadEvent::Requested { url, .. } => matches!(url.scheme(), "blob" | "data"),
                    _ => true,
                })
                // the Spotify sign-in belongs in the real browser, Streyn waits for it
                .on_navigation(move |url| {
                    // window buttons of the web app's own title bar
                    if url.scheme() == "musik-win" {
                        if let Some(w) = wh.get_webview_window("main") {
                            let cmd = url.host_str().unwrap_or("");
                            // only Streyn's own pages may use the app's functions; an outside page gets the window
                            // buttons and the way back, nothing else. The window's address does not tell which frame
                            // navigates (on Linux frames come through here too), so the call must also carry the key
                            // of this run, which only the init script of the top page knows: a frame of another
                            // site cannot read it.
                            let own = w.url().map(|u| is_app_page(&wh, &u)).unwrap_or(false) && query_param(url, "k") == nav_key();
                            if !own && !matches!(cmd, "min" | "max" | "close" | "drag" | "home") {
                                return false;
                            }
                            match cmd {
                                "min" => { let _ = w.minimize(); }
                                "max" => {
                                    if w.is_maximized().unwrap_or(false) { let _ = w.unmaximize(); } else { let _ = w.maximize(); }
                                }
                                "close" => { let _ = w.close(); }
                                "drag" => { let _ = w.start_dragging(); }
                                "offline" => {
                                    let (m, p, b, cb) = (query_param(url, "m"), query_param(url, "p"), query_param(url, "b"), query_param(url, "cb"));
                                    let cb: u64 = cb.parse().unwrap_or(0);
                                    let app = wh.clone();
                                    std::thread::spawn(move || {
                                        let out = local_call(&app, &m, &p, &b);
                                        if let Some(w) = app.get_webview_window("main") {
                                            let _ = w.eval(&format!("window.__musikOff && window.__musikOff({cb}, {})", serde_json::to_string(&out).unwrap_or_else(|_| "\"\"".into())));
                                        }
                                    });
                                }
                                "folder" => open_off_folder(&wh),
                                // Streyn's own Tailscale connection (settings, and the key the server handed out)
                                "netinfo" => {
                                    let cb: u64 = query_param(url, "cb").parse().unwrap_or(0);
                                    let out = net::info(&wh).to_string();
                                    let _ = w.eval(&format!("window.__musikNet && window.__musikNet({cb}, {out})"));
                                }
                                "netenroll" => net::enroll(&wh, &query_param(url, "key"), &query_param(url, "target"), &query_param(url, "auth")),
                                "netforget" => {
                                    let app = wh.clone();
                                    std::thread::spawn(move || net::forget(&app));
                                }
                                "goonline" => open_best(wh.clone(), w.clone()),
                                // handed to the one Discord worker; the newest state wins
                                "discord" => discord::update(&query_param(url, "d")),
                                // Chillscreen room open: the screen stays on (Windows; the call needs the long-lived UI thread)
                                "awake" => {
                                    let _on = query_param(url, "on") == "1";
                                    #[cfg(windows)]
                                    let _ = wh.run_on_main_thread(move || win::keep_display_on(_on));
                                    #[cfg(target_os = "macos")]
                                    mac::keep_display_on(_on);
                                }
                                // Settings > Hardware acceleration (Linux): remembered, then the app starts again with it
                                #[cfg(target_os = "linux")]
                                "gpu" => {
                                    let on = query_param(url, "on") == "1";
                                    // through the shared settings lock, so the server, the address for on the go and
                                    // the offline key stay as they are (also if the file cannot be read)
                                    let changed = update_config(&wh, |c| std::mem::replace(&mut c.gpu, Some(on)) != Some(on));
                                    match changed {
                                        Ok(true) => {
                                            for k in GFX_SET.lock().unwrap_or_else(|e| e.into_inner()).drain(..) {
                                                std::env::remove_var(k);
                                            }
                                            // with the exit events, so the offline server ends together with this run
                                            wh.request_restart();
                                        }
                                        // already saved like this: an own WEBKIT_DISABLE_COMPOSITING_MODE decides
                                        Ok(false) => {
                                            let _ = w.eval("dispatchEvent(new CustomEvent('musik-gpu', { detail: 'env' }))");
                                        }
                                        // not saved (no write access to the settings): the switch shows the old state again
                                        Err(e) => {
                                            eprintln!("hardware acceleration setting not saved: {e}");
                                            let _ = w.eval("dispatchEvent(new CustomEvent('musik-gpu', { detail: 'save' }))");
                                        }
                                    }
                                }
                                // outside links (Discord, Impressum, …) always in the system browser
                                "open" => open_browser(&query_param(url, "u")),
                                // back arrow on an outside page: to the server, else to the connect page
                                "home" => {
                                    let cfg = load_config(&wh);
                                    match cfg.server.filter(|_| !cfg.local) {
                                        Some(s) => open_server(&w, &s),
                                        None => {
                                            if let Ok(u) = Url::parse(home_url()) {
                                                let _ = w.navigate(u);
                                            }
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                        return false;
                    }
                    if url.host_str() == Some("accounts.spotify.com") {
                        open_browser(url.as_str());
                        return false;
                    }
                    // Windows reports only navigations of the window itself here (frames have their own event),
                    // so an outside page never replaces Streyn: it opens in the browser. On Linux frames come
                    // through here too (YouTube, Spotify players), so there the back arrow below is the safety net.
                    #[cfg(windows)]
                    if !is_app_page(&wh, url) {
                        open_browser(url.as_str());
                        return false;
                    }
                    true
                })
                // links with target=_blank and window.open: the system browser, never a second window
                .on_new_window(|url, _| {
                    open_browser(url.as_str());
                    tauri::webview::NewWindowResponse::Deny
                })
                .on_page_load({
                    let ph = app.handle().clone();
                    move |w, p| {
                        // a new page never inherits "screen stays on" from the room of the page before (reload, server switch)
                        #[cfg(windows)]
                        if matches!(p.event(), tauri::webview::PageLoadEvent::Started) {
                            let _ = ph.run_on_main_thread(|| win::keep_display_on(false));
                        }
                        #[cfg(target_os = "macos")]
                        if matches!(p.event(), tauri::webview::PageLoadEvent::Started) {
                            mac::keep_display_on(false);
                        }
                        if matches!(p.event(), tauri::webview::PageLoadEvent::Finished) && !is_app_page(&ph, p.url()) {
                            let _ = w.eval(BACK_BUTTON);
                        }
                    }
                })
                .initialization_script(&init)
                .build()?;
            // with "Run on this device" the start page starts the server itself (use_local)
            let cfg = load_config(&handle);
            if !cfg.local && (cfg.server.is_some() || has_offline(&handle)) {
                open_best(handle, win);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running Streyn")
        .run(|_, ev| {
            // the offline server and the server on this computer end with the app
            if let tauri::RunEvent::Exit = ev {
                stop_device();
                if let Some(mut c) = LOCAL_PROC.lock().unwrap_or_else(|e| e.into_inner()).take() {
                    let _ = c.kill();
                    let _ = c.wait();
                }
                net::stop();
            }
        });
}
