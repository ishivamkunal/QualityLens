//! QualityLens desktop shell.
//!
//! Starts the QualityLens Node server on a port the OS chooses, shows a
//! splash screen until it answers, then loads the dashboard in the window.
//! The server and everything it starts (browsers, Lighthouse, the native
//! engine) never outlive the app. On Windows they live in a Job Object. On
//! macOS and Linux they share a process group this app ends when it quits,
//! and the server watches for its parent disappearing (QL_WATCH_PARENT), which
//! covers a crash.
//!
//! Layout of an installed copy (resource directory):
//!   app/       the QualityLens project (package.json, cli.js, node_modules…)
//!   runtime/   node.exe, or node
//!   browsers/  the pinned headless Chromium
//! In development the repository itself is used, with `node` from PATH.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_notification::NotificationExt;

const START_TIMEOUT: Duration = Duration::from_secs(90);

struct Server {
    child: Mutex<Option<Child>>,
    port: Mutex<Option<u16>>,
    quitting: std::sync::atomic::AtomicBool,
    #[cfg(windows)]
    _job: Option<job::Job>,
}

/// Where the project and Node live: bundled resources, or the repository.
fn locate(app: &tauri::AppHandle) -> (PathBuf, PathBuf) {
    if let Ok(dir) = std::env::var("QL_APP_DIR") {
        return (PathBuf::from(dir), PathBuf::from("node"));
    }
    // Debug builds always run the live repository, never a staged copy.
    if cfg!(debug_assertions) {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        return (repo.canonicalize().unwrap_or(repo), PathBuf::from("node"));
    }
    if let Ok(res) = app.path().resource_dir() {
        let bundled = res.join("app");
        if bundled.join("package.json").exists() {
            let node = res.join("runtime").join(if cfg!(windows) { "node.exe" } else { "node" });
            return (bundled, if node.exists() { node } else { PathBuf::from("node") });
        }
    }
    // Development: desktop/ sits inside the repository.
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    (repo.canonicalize().unwrap_or(repo), PathBuf::from("node"))
}

/// Builds before 3.0.0 kept setups under the `dev.qualitylens.desktop`
/// identifier and runs inside the install folder. Bring both forward once, so
/// an upgrade never appears to lose a user's work. Never deletes a setup;
/// results are moved (same volume) and left in place if a move is impossible.
fn migrate_legacy(data_dir: &Path, app_dir: &Path, setups: &Path, results: &Path) -> Vec<String> {
    let mut notes = Vec::new();
    let empty = |p: &Path| std::fs::read_dir(p).map(|mut d| d.next().is_none()).unwrap_or(true);

    if let Some(parent) = data_dir.parent() {
        let old = parent.join("dev.qualitylens.desktop").join("saved-configs");
        if let Ok(entries) = std::fs::read_dir(&old) {
            let mut copied = 0;
            for e in entries.flatten() {
                let target = setups.join(e.file_name());
                if e.path().is_file() && !target.exists() && std::fs::copy(e.path(), &target).is_ok() {
                    copied += 1;
                }
            }
            if copied > 0 {
                notes.push(format!("Copied {copied} saved setup(s) from {}", old.display()));
            }
        }
    }

    let old_results = app_dir.join("backstop_data");
    if old_results.is_dir() && !empty(&old_results) && empty(results) {
        let _ = std::fs::remove_dir(results);
        match std::fs::rename(&old_results, results) {
            Ok(()) => notes.push(format!("Moved earlier runs from {} to {}", old_results.display(), results.display())),
            Err(e) => {
                let _ = std::fs::create_dir_all(results);
                notes.push(format!("Earlier runs remain in {} (could not move: {e})", old_results.display()));
            }
        }
    }
    notes
}

fn command(node: &Path, app_dir: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new(node);
    cmd.args(args).current_dir(app_dir).env("VQA_SKIP_OPEN", "1").env("FORCE_COLOR", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
        // Apps started from the Finder get a bare PATH.
        let path = std::env::var("PATH").unwrap_or_default();
        cmd.env("PATH", format!("{path}:/usr/local/bin:/opt/homebrew/bin"));
    }
    cmd
}

/// End the server and everything it started.
fn stop_server(child: &mut Child) {
    #[cfg(unix)]
    {
        let group = child.id() as i32;
        // SAFETY: plain signals to the process group this app created.
        unsafe { libc::kill(-group, libc::SIGTERM) };
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        unsafe { libc::kill(-group, libc::SIGKILL) };
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// A web address in the person's own browser. Only http(s): the argument
/// comes from a page, and other schemes can start programs.
fn open_in_browser(url: &tauri::Url) {
    if !matches!(url.scheme(), "http" | "https") {
        return;
    }
    #[cfg(windows)]
    let (program, first) = ("rundll32.exe", Some("url.dll,FileProtocolHandler"));
    #[cfg(target_os = "macos")]
    let (program, first) = ("open", None::<&str>);
    #[cfg(not(any(windows, target_os = "macos")))]
    let (program, first) = ("xdg-open", None::<&str>);
    let _ = Command::new(program).args(first).arg(url.as_str()).spawn();
}

/// "report.html", then "report (2).html": a download never replaces a file.
fn free_name(wanted: &Path) -> PathBuf {
    if !wanted.exists() {
        return wanted.to_path_buf();
    }
    let stem = wanted.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let ext = wanted.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (2..1000).map(|n| wanted.with_file_name(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).unwrap_or_else(|| wanted.to_path_buf())
}

fn say(window: &WebviewWindow, js_fn: &str, text: &str) {
    let arg = serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into());
    let _ = window.eval(format!("window.{js_fn} && window.{js_fn}({arg})"));
}

/// Browser checks need Playwright's Chromium. Download it once if missing.
fn ensure_browser(node: &Path, app_dir: &Path, window: &WebviewWindow) -> Result<(), String> {
    // A bundled headless shell is enough: every engine in this app runs
    // headless. Checking for it avoids a first-run download on installed
    // copies, while the check below still works in development.
    let probe = command(node, app_dir, &["-e", "const fs=require('fs'),path=require('path');const home=require('os').homedir();const root=process.env.PLAYWRIGHT_BROWSERS_PATH||path.join({win32:process.env.LOCALAPPDATA||'',darwin:path.join(home,'Library','Caches')}[process.platform]||path.join(home,'.cache'),'ms-playwright');const exe=require('playwright').chromium.executablePath();const shell=fs.existsSync(root)&&fs.readdirSync(root).some(n=>n.startsWith('chromium_headless_shell-'));process.exit((fs.existsSync(exe)||shell)?0:3)"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| format!("Could not start Node ({}): {e}", node.display()))?;
    if probe.success() {
        return Ok(());
    }
    say(window, "qlStatus", "Downloading the browser engine (one time, about 270 MB)…");
    let cli = app_dir.join("node_modules").join("playwright").join("cli.js");
    let out = command(node, app_dir, &[&cli.to_string_lossy(), "install", "chromium", "--only-shell"])
        .output()
        .map_err(|e| format!("Could not download the browser engine: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("Downloading the browser engine failed:\n{}", String::from_utf8_lossy(&out.stderr)))
    }
}

/// GET a small JSON document from the local server (Connection: close).
fn get_json(port: u16, path: &str) -> Option<serde_json::Value> {
    let mut s = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(800)).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    s.write_all(format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").as_bytes()).ok()?;
    let mut raw = Vec::new();
    s.read_to_end(&mut raw).ok()?;
    let text = String::from_utf8_lossy(&raw);
    let (head, body) = text.split_once("\r\n\r\n")?;
    if head.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        return serde_json::from_str(&dechunk(body)?).ok();
    }
    serde_json::from_str(body).ok()
}

/// Decode an HTTP/1.1 chunked body.
fn dechunk(mut rest: &str) -> Option<String> {
    let mut out = String::new();
    loop {
        let (size_line, after) = rest.split_once("\r\n")?;
        let size = usize::from_str_radix(size_line.split(';').next()?.trim(), 16).ok()?;
        if size == 0 {
            return Some(out);
        }
        out.push_str(after.get(..size)?);
        rest = after.get(size..)?.strip_prefix("\r\n")?;
    }
}

/// Watch for monitor alerts and show each new one as a native notification.
fn watch_alerts(app: tauri::AppHandle, port: u16) {
    std::thread::spawn(move || {
        // Only alerts raised after the app started; older ones are in the dashboard.
        let mut since = get_json(port, "/api/monitors/alerts")
            .and_then(|v| v.as_array().and_then(|a| a.first().cloned()))
            .and_then(|a| a["at"].as_str().map(String::from))
            .unwrap_or_default();
        loop {
            std::thread::sleep(Duration::from_secs(20));
            let path = format!("/api/monitors/alerts?since={}", since.replace(':', "%3A"));
            let Some(list) = get_json(port, &path).and_then(|v| v.as_array().cloned()) else { continue };
            for alert in list.iter().rev() {
                let title = alert["title"].as_str().unwrap_or("QualityLens alert");
                let body = alert["body"].as_str().unwrap_or("Open QualityLens for details.");
                let _ = app.notification().builder().title(title).body(if body.is_empty() { "Open QualityLens for details." } else { body }).show();
                if let Some(at) = alert["at"].as_str() {
                    if at > since.as_str() {
                        since = at.to_string();
                    }
                }
            }
        }
    });
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// One GET to the server; true when it answers 200.
fn answers(port: u16) -> bool {
    let Ok(mut s) = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(800)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_secs(3)));
    // The Host header must carry the port: the server refuses any other Host
    // (protection against DNS rebinding), and the window would never open.
    if s.write_all(format!("GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").as_bytes()).is_err() {
        return false;
    }
    let mut head = [0u8; 16];
    matches!(s.read(&mut head), Ok(n) if n >= 12 && &head[9..12] == b"200")
}

fn start_server(app: &tauri::AppHandle, window: &WebviewWindow, adopt: &dyn Fn(&Child)) -> Result<(u16, Child), String> {
    let (app_dir, node) = locate(app);
    // Installed copies carry a headless Chromium shell next to the app. Point
    // every child (the probe, the fallback download and the Node server) at it.
    if let Ok(res) = app.path().resource_dir() {
        let browsers = res.join("browsers");
        let bundled = std::fs::read_dir(&browsers).ok().map(|entries| {
            entries.flatten().any(|e| e.file_name().to_string_lossy().starts_with("chromium_headless_shell-"))
        }).unwrap_or(false);
        if bundled {
            std::env::set_var("PLAYWRIGHT_BROWSERS_PATH", &browsers);
        }
    }
    ensure_browser(&node, &app_dir, window)?;
    say(window, "qlStatus", "Starting the local engine…");

    let log_dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&log_dir).map_err(|e| e.to_string())?;
    let log_path = log_dir.join("server.log");
    let log = Arc::new(Mutex::new(std::fs::File::create(&log_path).map_err(|e| e.to_string())?));

    // Port 0: the OS picks a free port and the server prints the address.
    // Saved setups live in the app's data folder, outside the program
    // folder, so an uninstall or upgrade keeps them.
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let setups = data_dir.join("saved-configs");
    std::fs::create_dir_all(&setups).map_err(|e| e.to_string())?;
    let mut cmd = command(&node, &app_dir, &["cli.js", "studio"]);
    cmd.env("STUDIO_PORT", "0");
    if cfg!(unix) {
        cmd.env("QL_WATCH_PARENT", "1");
    }
    // Installed copies only; a debug build shares the repository's setups.
    if !cfg!(debug_assertions) {
        cmd.env("QL_SAVED_CONFIGS_DIR", &setups);
        // Runs, screenshots, baselines and reports belong to the user, not to
        // the install folder: uninstall must never destroy evidence.
        let results = data_dir.join("backstop_data");
        std::fs::create_dir_all(&results).map_err(|e| e.to_string())?;
        for note in migrate_legacy(&data_dir, &app_dir, &setups, &results) {
            if let Ok(mut f) = log.lock() {
                let _ = writeln!(f, "[desktop] {note}");
            }
        }
        cmd.env("QL_BACKSTOP_DATA_DIR", &results);
    }
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start Node ({}): {e}", node.display()))?;
    // Into the job before it can start anything of its own.
    adopt(&child);

    let (tx, rx) = std::sync::mpsc::channel::<u16>();
    let stdout = child.stdout.take().expect("piped");
    let stderr = child.stderr.take().expect("piped");
    {
        let log = log.clone();
        std::thread::spawn(move || {
            let mut sent = false;
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(mut f) = log.lock() {
                    let _ = writeln!(f, "{line}");
                }
                if !sent {
                    if let Some(port) = line.split("http://127.0.0.1:").nth(1).and_then(|r| r.split(|c: char| !c.is_ascii_digit()).next()).and_then(|p| p.parse().ok()) {
                        let _ = tx.send(port);
                        sent = true;
                    }
                }
            }
        });
    }
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if let Ok(mut f) = log.lock() {
                let _ = writeln!(f, "{line}");
            }
        }
    });

    let started = Instant::now();
    let port = loop {
        if let Ok(port) = rx.recv_timeout(Duration::from_millis(250)) {
            break port;
        }
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("The local engine stopped ({status}). Details: {}", log_path.display()));
        }
        if started.elapsed() > START_TIMEOUT {
            stop_server(&mut child);
            return Err(format!("The local engine did not start within {} s. Details: {}", START_TIMEOUT.as_secs(), log_path.display()));
        }
    };
    while !answers(port) {
        if started.elapsed() > START_TIMEOUT {
            stop_server(&mut child);
            return Err(format!("The local engine is not answering. Details: {}", log_path.display()));
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Ok((port, child))
}

fn main() {
    let app = tauri::Builder::default()
        // First: a second start shows the window that is already open. Two
        // copies would write to the same results.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        // The window opens where, and as large as, it was left.
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(tauri_plugin_window_state::StateFlags::SIZE | tauri_plugin_window_state::StateFlags::POSITION | tauri_plugin_window_state::StateFlags::MAXIMIZED).build())
        .setup(|app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("QualityLens")
                .inner_size(1440.0, 920.0)
                .min_inner_size(960.0, 640.0)
                .center()
                // Reports, tested pages and tickets open in the person's own
                // browser, where they can print, inspect and keep them.
                .on_new_window(|url, _features| {
                    open_in_browser(&url);
                    tauri::webview::NewWindowResponse::Deny
                })
                .on_download(|_webview, event| {
                    if let tauri::webview::DownloadEvent::Requested { destination, .. } = event {
                        *destination = free_name(destination);
                    }
                    true
                })
                .build()?;

            #[cfg(windows)]
            let job = job::Job::new();
            let state = Arc::new(Server {
                child: Mutex::new(None),
                port: Mutex::new(None),
                quitting: std::sync::atomic::AtomicBool::new(false),
                #[cfg(windows)]
                _job: job,
            });
            app.manage(state.clone());

            let handle = app.handle().clone();
            std::thread::spawn(move || {
                // Give the splash a moment to load so status updates land.
                std::thread::sleep(Duration::from_millis(300));
                let adopt = |_child: &Child| {
                    #[cfg(windows)]
                    if let Some(job) = &state._job {
                        job.assign(_child);
                    }
                };
                match start_server(&handle, &window, &adopt) {
                    Ok((port, child)) => {
                        *state.child.lock().unwrap() = Some(child);
                        *state.port.lock().unwrap() = Some(port);
                        watch_alerts(handle.clone(), port);
                        let url = format!("http://127.0.0.1:{port}/");
                        if let Ok(parsed) = url.parse() {
                            let _ = window.navigate(parsed);
                        }
                    }
                    Err(message) => say(&window, "qlError", &message),
                }
            });
            // Tray: monitors keep running while the window is closed.
            let open = MenuItem::with_id(app, "open", "Open QualityLens", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            TrayIconBuilder::with_id("main")
                .tooltip("QualityLens")
                .icon(app.default_window_icon().cloned().expect("bundled icon"))
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => {
                        if let Some(state) = app.try_state::<Arc<Server>>() {
                            state.quitting.store(true, std::sync::atomic::Ordering::SeqCst);
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        .plugin(tauri_plugin_notification::init())
        .on_window_event(|window, event| {
            // Closing the window hides it to the tray when monitors are set up,
            // so scheduled runs continue; otherwise it quits as usual.
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let Some(state) = app.try_state::<Arc<Server>>() else { return };
                if state.quitting.load(std::sync::atomic::Ordering::SeqCst) {
                    return;
                }
                let port = *state.port.lock().unwrap();
                let has_monitors = port
                    .and_then(|p| get_json(p, "/api/monitors"))
                    .and_then(|v| v.as_array().map(|a| a.iter().any(|m| m["enabled"].as_bool().unwrap_or(false))))
                    .unwrap_or(false);
                if has_monitors {
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = app.notification().builder().title("QualityLens is still running").body(if cfg!(target_os = "macos") { "Monitors keep running in the background. Open or quit it from the menu bar icon." } else { "Monitors keep running in the background. Open or quit it from the tray icon." }).show();
                } else if cfg!(target_os = "macos") {
                    // Mac apps stay open when their window closes; ⌘Q quits.
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("QualityLens could not start");

    app.run(|handle, event| match event {
        RunEvent::Exit => {
            if let Some(state) = handle.try_state::<Arc<Server>>() {
                if let Some(mut child) = state.child.lock().unwrap().take() {
                    stop_server(&mut child);
                }
            }
        }
        // The Dock icon, clicked while the window is hidden.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(handle),
        _ => {}
    });
}

#[cfg(windows)]
mod job {
    //! A Job Object that kills every process in it when its last handle
    //! closes, which happens when this app exits for any reason.
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    pub struct Job(HANDLE);
    // The handle is only used to assign processes and is closed once.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn new() -> Option<Self> {
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() {
                    return None;
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const _,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if ok == 0 {
                    CloseHandle(handle);
                    return None;
                }
                Some(Job(handle))
            }
        }

        /// Children of an assigned process join the job automatically.
        pub fn assign(&self, child: &std::process::Child) {
            unsafe {
                AssignProcessToJobObject(self.0, child.as_raw_handle() as HANDLE);
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{free_name, migrate_legacy};
    use std::fs;

    #[test]
    fn a_download_never_replaces_a_file() {
        let dir = std::env::temp_dir().join(format!("ql-names-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let wanted = dir.join("pack.v1.html");
        assert_eq!(free_name(&wanted), wanted);
        fs::write(&wanted, "1").unwrap();
        assert_eq!(free_name(&wanted), dir.join("pack.v1 (2).html"));
        fs::write(dir.join("pack.v1 (2).html"), "2").unwrap();
        assert_eq!(free_name(&wanted), dir.join("pack.v1 (3).html"));
        fs::write(dir.join("noext"), "").unwrap();
        assert_eq!(free_name(&dir.join("noext")), dir.join("noext (2)"));
        let _ = fs::remove_dir_all(&dir);
    }

    // The unix half of "never outlives the app": the whole group ends.
    #[cfg(unix)]
    #[test]
    fn stopping_the_server_ends_what_it_started() {
        use std::io::Read;
        let mut child = super::command(std::path::Path::new("sh"), std::path::Path::new("/"), &["-c", "sleep 300 & echo $!; wait"])
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut out = child.stdout.take().unwrap();
        let mut text = String::new();
        let mut byte = [0u8; 1];
        while out.read(&mut byte).unwrap() == 1 && byte[0] != b'\n' {
            text.push(byte[0] as char);
        }
        let grandchild: i32 = text.trim().parse().unwrap();
        assert_eq!(unsafe { libc::kill(grandchild, 0) }, 0, "started");
        super::stop_server(&mut child);
        std::thread::sleep(std::time::Duration::from_millis(200));
        let gone = unsafe { libc::kill(grandchild, 0) } != 0 || fs::read_to_string(format!("/proc/{grandchild}/stat")).map(|s| s.contains(") Z ")).unwrap_or(false);
        assert!(gone, "the grandchild is gone too");
    }

    #[test]
    fn legacy_setups_and_runs_come_forward_without_overwriting() {
        let root = std::env::temp_dir().join(format!("ql-migrate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let data = root.join("com.qualitylens.desktop");
        let old_setups = root.join("dev.qualitylens.desktop").join("saved-configs");
        let app = root.join("install").join("app");
        let setups = data.join("saved-configs");
        let results = data.join("backstop_data");
        for d in [&old_setups, &app.join("backstop_data").join("run-1"), &setups, &results] {
            fs::create_dir_all(d).unwrap();
        }
        fs::write(old_setups.join("a.json"), "old-a").unwrap();
        fs::write(old_setups.join("b.json"), "old-b").unwrap();
        fs::write(setups.join("b.json"), "new-b").unwrap();
        fs::write(app.join("backstop_data").join("run-1").join("r.json"), "run").unwrap();

        let notes = migrate_legacy(&data, &app, &setups, &results);
        assert_eq!(fs::read_to_string(setups.join("a.json")).unwrap(), "old-a");
        assert_eq!(fs::read_to_string(setups.join("b.json")).unwrap(), "new-b", "never overwrite a newer setup");
        assert!(old_setups.join("a.json").exists(), "setups are copied, never deleted");
        assert_eq!(fs::read_to_string(results.join("run-1").join("r.json")).unwrap(), "run");
        assert_eq!(notes.len(), 2);

        // Second start: nothing left to do, and existing results are never replaced.
        fs::create_dir_all(app.join("backstop_data").join("run-2")).unwrap();
        fs::write(app.join("backstop_data").join("run-2").join("x"), "x").unwrap();
        let again = migrate_legacy(&data, &app, &setups, &results);
        assert!(again.is_empty());
        assert!(!results.join("run-2").exists());
        let _ = fs::remove_dir_all(&root);
    }
}
