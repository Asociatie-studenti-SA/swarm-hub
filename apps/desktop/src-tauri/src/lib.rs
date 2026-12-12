use serde::Serialize;
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{Manager, RunEvent};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[derive(Clone, Serialize)]
struct ControlConnection {
    base_url: String,
    token: String,
}

struct SidecarState {
    conn: ControlConnection,
    child: Mutex<Option<Child>>,
}

fn generate_random_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let mixed = nanos ^ (pid.wrapping_mul(0x9E37_79B9_7F4A_7C15));
    format!("ctrl_{:032x}", mixed)
}

fn find_free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .map(|addr| addr.port())
        .unwrap_or(47870)
}

fn find_node_binary() -> PathBuf {
    let mut candidates: Vec<PathBuf> = if cfg!(target_os = "windows") {
        vec![
            PathBuf::from("node.exe"),
            PathBuf::from(r"C:\Program Files\nodejs\node.exe"),
            PathBuf::from(r"C:\Program Files (x86)\nodejs\node.exe"),
        ]
    } else {
        vec![
            PathBuf::from("node"),
            PathBuf::from("/usr/local/bin/node"),
            PathBuf::from("/usr/bin/node"),
            PathBuf::from("/opt/homebrew/bin/node"),
        ]
    };

    #[cfg(not(target_os = "windows"))]
    if let Ok(home) = std::env::var("HOME") {
        let nvm_versions = PathBuf::from(home).join(".nvm").join("versions").join("node");
        if let Ok(entries) = std::fs::read_dir(nvm_versions) {
            let mut nvm_bins: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path().join("bin").join("node"))
                .filter(|p| p.exists())
                .collect();
            nvm_bins.sort();
            nvm_bins.reverse();
            candidates.extend(nvm_bins);
        }
    }

    for cand in candidates {
        if cand.components().count() == 1 || cand.exists() {
            let mut cmd = Command::new(&cand);
            cmd.arg("--version")
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            #[cfg(target_os = "windows")]
            cmd.creation_flags(0x0800_0000);
            if cmd.status().map(|s| s.success()).unwrap_or(false) {
                return cand;
            }
        }
    }
    PathBuf::from("node")
}

fn wait_for_control_port(port: u16) {
    for _ in 0..30 {
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn resolve_core_bundle(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("core").join("swarmhub-core.mjs");
        if bundled.exists() {
            return Some(bundled);
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        let candidates = [
            cwd.join("packages/core/dist/swarmhub-core.mjs"),
            cwd.join("../../packages/core/dist/swarmhub-core.mjs"),
            cwd.join("../../../packages/core/dist/swarmhub-core.mjs"),
        ];
        for c in candidates {
            if c.exists() {
                return Some(c);
            }
        }
    }
    None
}

fn spawn_control_sidecar(app: &tauri::AppHandle, port: u16, token: &str) -> Option<Child> {
    let bundle = resolve_core_bundle(app)?;
    let node_bin = find_node_binary();
    let data_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("swarmhub"));
    let _ = std::fs::create_dir_all(&data_dir);

    let mut cmd = Command::new(node_bin);
    cmd.arg(bundle)
        .arg("--mode")
        .arg("control")
        .arg("--port")
        .arg(port.to_string())
        .arg("--token")
        .arg(token)
        .arg("--data-dir")
        .arg(data_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x0800_0000);

    cmd.spawn().ok()
}

#[tauri::command]
fn get_control_connection(state: tauri::State<'_, SidecarState>) -> ControlConnection {
    state.conn.clone()
}

#[tauri::command]
fn launch_gh_login_terminal() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/c", "start", "cmd", "/k", "gh auth login && gh auth setup-git"])
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        for term in ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"] {
            let res = if term == "gnome-terminal" {
                Command::new(term)
                    .args(["--", "bash", "-c", "gh auth login && gh auth setup-git; read -p 'Press Enter to close...'"])
                    .spawn()
            } else {
                Command::new(term)
                    .args(["-e", "bash", "-c", "gh auth login && gh auth setup-git; read -p 'Press Enter to close...'"])
                    .spawn()
            };
            if res.is_ok() {
                return Ok(());
            }
        }
        Err("No supported terminal emulator found. Run 'gh auth login && gh auth setup-git' manually.".to_string())
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        Err("Open your terminal and run: gh auth login && gh auth setup-git".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let port = find_free_port();
    let token = generate_random_token();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_control_connection,
            launch_gh_login_terminal
        ])
        .setup(move |app| {
            let child = spawn_control_sidecar(app.handle(), port, &token);
            if child.is_some() {
                wait_for_control_port(port);
            }
            app.manage(SidecarState {
                conn: ControlConnection {
                    base_url: format!("http://127.0.0.1:{}", port),
                    token,
                },
                child: Mutex::new(child),
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building SwarmHub Tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<SidecarState>() {
                if let Ok(mut guard) = state.child.lock() {
                    if let Some(mut child) = guard.take() {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        }
    });
}
