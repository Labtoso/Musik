mod algo;
mod api;
mod auth;
mod db;
mod ext;
mod invite;
mod library;
mod local;
mod mixes;
mod offline;
mod podcast;
mod presence;
mod recommend;
mod spotify;
mod sptaste;
mod tailnet;
mod taste;
mod yt;
mod ytdl;
mod update;
mod wrapped;

use api::{AppState, VERSION};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Minimal .env loader (KEY=VALUE per line). Real environment variables win.
fn load_env_file(file: &Path) {
    let Ok(text) = std::fs::read_to_string(file) else {
        return;
    };
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let k = k.trim();
            if k.is_empty()
                || !k
                    .chars()
                    .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
            {
                continue;
            }
            let v = v.trim().trim_matches('"').trim_matches('\'');
            // set_var panics on a NUL byte: report the key and skip it
            if v.contains('\0') {
                eprintln!(".env: {k} contains a NUL byte, ignored");
                continue;
            }
            if std::env::var_os(k).is_none() {
                std::env::set_var(k, v);
            }
        }
    }
}

/// Settings for the app itself: STREYN_<name>, or MUSIK_<name> from installs made before the app was renamed.
pub fn brand_env(name: &str) -> Option<String> {
    std::env::var(format!("STREYN_{name}")).or_else(|_| std::env::var(format!("MUSIK_{name}"))).ok()
}

/// After a self-update the old process may still hold the port for a moment (STREYN_RESTART).
async fn bind(host: &str, port: u16) -> std::io::Result<tokio::net::TcpListener> {
    let tries = if std::env::var_os("STREYN_RESTART").is_some() { 40 } else { 1 };
    let mut res = tokio::net::TcpListener::bind((host, port)).await;
    for _ in 1..tries {
        if res.is_ok() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        res = tokio::net::TcpListener::bind((host, port)).await;
    }
    res
}

fn main() {
    update::remove_leftover();
    if std::env::args().any(|a| a == "--version" || a == "-V") {
        println!("streyn-server {VERSION}");
        return;
    }
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("."));
    let base = std::env::current_dir().unwrap_or_else(|_| exe_dir.clone());
    // the server on the device takes its settings only from the app that started it
    if !local::enabled() {
        load_env_file(&base.join(".env"));
        load_env_file(&exe_dir.join(".env"));
        if let Some(f) = brand_env("ENV") {
            load_env_file(Path::new(&f));
        }
    }
    let var = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
    let resolve = |p: &str| {
        let p = PathBuf::from(p.trim());
        if p.is_absolute() {
            p
        } else {
            base.join(p)
        }
    };
    let port: u16 = var("PORT").and_then(|p| p.parse().ok()).unwrap_or(8484);
    let on_device = offline::enabled() || local::enabled();
    let mut host = var("HOST").unwrap_or_else(|| if on_device { "127.0.0.1".into() } else { "0.0.0.0".into() });
    // offline mode hands out sessions without a password, the local server belongs to this device alone:
    // both are only ever reachable from this device
    if on_device && !host.parse::<std::net::IpAddr>().map(|ip| ip.is_loopback()).unwrap_or(host == "localhost") {
        eprintln!("On-device mode listens on 127.0.0.1 only (HOST={host} ignored)");
        host = "127.0.0.1".into();
    }
    let data_dir = resolve(&var("DATA_DIR").unwrap_or_else(|| "data".into()));
    let sep: &[char] = if cfg!(windows) {
        &[';', '|']
    } else {
        &[':', '|']
    };
    let music_dirs: Vec<PathBuf> = var("MUSIC_DIRS")
        .map(|s| {
            s.split(sep)
                .filter(|d| !d.trim().is_empty())
                .map(resolve)
                .collect()
        })
        .unwrap_or_else(|| {
            // Default: the user's Music folder if there is one, else data/music.
            let home = std::env::var_os("USERPROFILE")
                .or_else(|| std::env::var_os("HOME"))
                .map(PathBuf::from);
            match home.map(|h| h.join("Music")).filter(|m| m.is_dir()) {
                Some(m) => vec![m],
                None => vec![data_dir.join("music")],
            }
        });
    let web_dir = var("WEB_DIR")
        .map(|d| resolve(&d))
        .filter(|d| d.join("index.html").is_file());
    let scan_minutes: u64 = var("SCAN_INTERVAL")
        .and_then(|v| v.parse().ok())
        .unwrap_or(30u64)
        // at most a week: larger values would overflow the interval
        .min(7 * 24 * 60);
    // installs from before the rename still say Musik
    let name = var("SERVER_NAME").filter(|n| n.trim() != "Musik").unwrap_or_else(|| "Streyn".into());
    let remote = var("REMOTE_URL")
        .map(|u| u.trim().trim_end_matches('/').to_string())
        .filter(|u| u.starts_with("http"));
    // public links: a second door that only Tailscale Funnel (or a tunnel) opens to the internet
    let public = var("PUBLIC_URL")
        .map(|u| u.trim().trim_end_matches('/').to_string())
        .filter(|u| u.starts_with("http"));
    let public_port: u16 = var("PUBLIC_PORT").and_then(|p| p.parse().ok()).unwrap_or(8485);
    let public_host = var("PUBLIC_HOST").unwrap_or_else(|| "127.0.0.1".into());

    if local::enabled() {
        local::exit_with_app();
    }
    for d in &music_dirs {
        std::fs::create_dir_all(d).ok();
    }
    let conn = db::open(Some(&data_dir)).expect("cannot open database");
    if !offline::enabled() {
        ytdl::init(&data_dir);
    }
    let state = Arc::new(AppState {
        db: Arc::new(Mutex::new(conn)),
        library: library::Library::new(
            music_dirs,
            Some(data_dir.join("uploads")),
            Some(data_dir.join("covers")),
        ),
        rec: recommend::Recommender::new(None, None),
        web_dir,
        name,
        remote,
        public,
    });

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("runtime");
    rt.block_on(async move {
        let listener = match bind(&host, port).await {
            Ok(l) => l,
            Err(e) => {
                eprintln!("Cannot listen on {host}:{port}: {e}");
                std::process::exit(1);
            }
        };
        println!("Streyn server {VERSION}");
        println!(
            "Music folders: {}",
            state
                .library
                .roots()
                .iter()
                .map(|p| p.display().to_string())
                .collect::<Vec<_>>()
                .join(", ")
        );
        println!("Data: {}", data_dir.display());
        let mut addrs = vec![format!("http://localhost:{port}")];
        // Only a server reachable from the network lists the network addresses. One that listens on
        // 127.0.0.1 (offline mode inside the apps) does not look at the network setup at all.
        let loopback = host.parse::<std::net::IpAddr>().map(|ip| ip.is_loopback()).unwrap_or(host == "localhost");
        if !loopback {
            for (_, ip) in local_ip_address::list_afinet_netifas().unwrap_or_default() {
                if ip.is_ipv4() && !ip.is_loopback() {
                    addrs.push(format!("http://{ip}:{port}"));
                }
            }
        }
        println!("Open: {}", addrs.join("  "));

        api::start_scan(&state);
        podcast::start_refresher(state.clone());
        if scan_minutes > 0 {
            let st = state.clone();
            tokio::spawn(async move {
                let mut iv =
                    tokio::time::interval(std::time::Duration::from_secs(scan_minutes * 60));
                iv.tick().await;
                loop {
                    iv.tick().await;
                    api::start_scan(&st);
                }
            });
        }
        if public_port != 0 && public_port != port && !on_device {
            let public_app = api::router(state.clone()).layer(axum::middleware::from_fn(api::public_guard));
            match bind(&public_host, public_port).await {
                Ok(l) => {
                    println!("Public links: {public_host}:{public_port}{}", state.public.as_deref().map(|u| format!(" -> {u}")).unwrap_or_default());
                    tokio::spawn(async move { axum::serve(l, public_app).await.ok() });
                }
                Err(e) => eprintln!("Public links off, cannot listen on {public_host}:{public_port}: {e}"),
            }
        }
        let app = api::router(state);
        axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let ctrl_c = tokio::signal::ctrl_c();
                #[cfg(unix)]
                {
                    let mut term =
                        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                            .unwrap();
                    tokio::select! { _ = ctrl_c => {}, _ = term.recv() => {} }
                }
                #[cfg(not(unix))]
                ctrl_c.await.ok();
            })
            .await
            .ok();
    });
}
