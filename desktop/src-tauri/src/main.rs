//! The Appalachian Bitcoin desktop app.
//!
//! The window starts the bundled engine (the same Python engine the Docker install
//! runs), waits until it answers, then shows the ledger from it. The engine listens only
//! on this computer. When the app quits, the engine's input closes and it stops at once,
//! after any save in progress.
//!
//! Settings → Updates can check for a new version and install it (`check_update`,
//! `install_update`). The interface also calls `check_update` when it opens and every few hours,
//! to light its Update light; only the release feed is read. An update is downloaded and its
//! signature checked first; then the engine is stopped the same way as on quit, the new version is installed, and the app opens again.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use tauri::webview::DownloadEvent;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_updater::UpdaterExt;

/// One fixed port, so the interface's saved layouts (kept per address) survive restarts.
const PREFERRED_PORT: u16 = 47821;
const STARTUP_LIMIT: Duration = Duration::from_secs(90);

struct Engine(Mutex<Option<Child>>);

/// Set once the engine answers. From then on the window stays on the ledger.
static LEDGER_PORT: OnceLock<u16> = OnceLock::new();

/// Set while an update is downloading or installing, so a second press does nothing.
static UPDATING: AtomicBool = AtomicBool::new(false);

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // A second launch brings the open window forward instead of starting a second engine.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![check_update, install_update])
        .manage(Engine(Mutex::new(None)))
        .setup(|app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Appalachian Bitcoin")
                .inner_size(1440.0, 900.0)
                .min_inner_size(900.0, 600.0)
                .background_color(tauri::window::Color(7, 14, 19, 255))
                .on_navigation(allow_navigation)
                .on_download(|_webview, event| {
                    // Backups and exports go to Downloads, as in a browser.
                    matches!(event, DownloadEvent::Requested { .. } | DownloadEvent::Finished { .. })
                })
                .build()?;
            let handle = app.handle().clone();
            thread::spawn(move || start_engine(handle, window));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app could not start");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            stop_engine(app);
        }
    });
}

fn start_engine(app: AppHandle, window: WebviewWindow) {
    match launch(&app) {
        Ok(port) => {
            let _ = LEDGER_PORT.set(port);
            let url = Url::parse(&format!("http://127.0.0.1:{port}/")).expect("valid address");
            let _ = window.navigate(url);
        }
        Err(problem) => {
            let script = format!(
                "window.showProblem({}, {})",
                js_string("The ledger could not start. Quit the app and open it again. If this keeps happening, send us the file below."),
                js_string(&problem)
            );
            let _ = window.eval(script);
        }
    }
}

/// Keep the window on the ledger. A back keystroke or swipe must not return to the
/// loading screen, and links to other sites open in the person's own browser.
fn allow_navigation(url: &Url) -> bool {
    let Some(&port) = LEDGER_PORT.get() else {
        return true; // still on the loading screen
    };
    let ledger = url.host_str() == Some("127.0.0.1") && url.port() == Some(port);
    if !ledger && matches!(url.scheme(), "http" | "https") {
        open_in_browser(url.as_str());
    }
    ledger
}

fn open_in_browser(address: &str) {
    #[cfg(target_os = "macos")]
    let _ = Command::new("/usr/bin/open").arg(address).spawn();
    #[cfg(windows)]
    let _ = Command::new("explorer").arg(address).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let _ = Command::new("xdg-open").arg(address).spawn();
}

fn launch(app: &AppHandle) -> Result<u16, String> {
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&data).map_err(|e| format!("{}: {e}", data.display()))?;
    let log_path = data.join("engine.log");
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| format!("{}: {e}", log_path.display()))?;
    let engine = engine_path(app)?;
    let port = pick_port();

    let mut command = Command::new(&engine);
    #[cfg(windows)]
    {
        // The engine is a console program; without this Windows opens a black window behind the app.
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let child = command
        .arg("--port")
        .arg(port.to_string())
        .arg("--data-dir")
        .arg(&data)
        .stdin(Stdio::piped())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log)
        .spawn()
        .map_err(|e| format!("{}: {e}", engine.display()))?;
    let state = app.state::<Engine>();
    *state.0.lock().unwrap() = Some(child);

    let started = Instant::now();
    loop {
        if healthy(port) {
            return Ok(port);
        }
        if let Some(child) = state.0.lock().unwrap().as_mut() {
            if let Ok(Some(_status)) = child.try_wait() {
                return Err(log_path.display().to_string());
            }
        }
        if started.elapsed() > STARTUP_LIMIT {
            return Err(log_path.display().to_string());
        }
        thread::sleep(Duration::from_millis(150));
    }
}

fn engine_path(app: &AppHandle) -> Result<PathBuf, String> {
    let name = if cfg!(windows) { "ledger-engine.exe" } else { "ledger-engine" };
    let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
    let path = resources.join("engine").join(name);
    if path.is_file() {
        Ok(path)
    } else {
        Err(format!("missing {}", path.display()))
    }
}

fn pick_port() -> u16 {
    if TcpListener::bind(("127.0.0.1", PREFERRED_PORT)).is_ok() {
        return PREFERRED_PORT;
    }
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map(|address| address.port())
        .unwrap_or(PREFERRED_PORT)
}

fn healthy(port: u16) -> bool {
    let Ok(mut stream) = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(300)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let request = format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut reply = String::new();
    let _ = stream.read_to_string(&mut reply);
    reply.starts_with("HTTP/1.1 200") && reply.contains("\"ok\"")
}

/// Close the engine's input so it finishes writing and stops; force it only if it hangs.
/// The engine leaves within a few thousandths of a second, so look often: this runs while the
/// app is quitting, and a slow wait here shows as the spinning wheel.
fn stop_engine(app: &AppHandle) {
    let Some(mut child) = app.state::<Engine>().0.lock().unwrap().take() else {
        return;
    };
    drop(child.stdin.take());
    let deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < deadline {
        if let Ok(Some(_)) = child.try_wait() {
            return;
        }
        thread::sleep(Duration::from_millis(2));
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[derive(serde::Serialize)]
struct UpdateCheck {
    current: String,
    /// The newer version, if there is one.
    available: Option<String>,
    notes: Option<String>,
}

/// Ask the release feed whether a newer version exists. Sends nothing about the ledger.
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<UpdateCheck, String> {
    let current = app.package_info().version.to_string();
    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    Ok(UpdateCheck {
        current,
        available: update.as_ref().map(|u| u.version.clone()),
        notes: update.and_then(|u| u.body),
    })
}

/// Download `version`, check its signature, stop the engine, install it and open the app again.
/// On Windows the installer closes this app itself and opens the new one when it is done.
#[tauri::command]
async fn install_update(app: AppHandle, version: String) -> Result<(), String> {
    if UPDATING.swap(true, Ordering::SeqCst) {
        return Err("An update is already being installed.".into());
    }
    let result = download_and_install(&app, &version).await;
    if let Err(problem) = &result {
        note_in_log(&app, &format!("update to {version} failed: {problem}"));
        if ENGINE_STOPPED.load(Ordering::SeqCst) {
            // The ledger can't run without its engine: open the app again, as it was.
            app.restart();
        }
        UPDATING.store(false, Ordering::SeqCst);
    }
    result
}

/// Set once the engine has been stopped for an install.
static ENGINE_STOPPED: AtomicBool = AtomicBool::new(false);

async fn download_and_install(app: &AppHandle, version: &str) -> Result<(), String> {
    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("There is no newer version to install.")?;
    if update.version != version {
        return Err(format!("The newest version is now {}. Check again.", update.version));
    }
    // `download` checks the signature; nothing is installed from a file that fails it.
    let bytes = update.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    note_in_log(app, &format!("installing update {version}"));
    // Let the engine finish writing and close the ledger before any file is replaced.
    stop_engine(app);
    ENGINE_STOPPED.store(true, Ordering::SeqCst);
    update.install(bytes).map_err(|e| e.to_string())?;
    // Windows does not get here: the installer has already closed the app.
    app.restart();
}

/// A line in engine.log, the file the app already points people to when something goes wrong.
fn note_in_log(app: &AppHandle, line: &str) {
    if let Ok(data) = app.path().app_data_dir() {
        if let Ok(mut log) = OpenOptions::new().create(true).append(true).open(data.join("engine.log")) {
            let _ = writeln!(log, "[app] {line}");
        }
    }
}

fn js_string(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '<' => out.push_str("\\u003c"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}
