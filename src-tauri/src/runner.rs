//! Project commands (run, build, test and Node debugging) executed from the
//! interface. Each command streams combined output as `run:output` events and
//! one final `run:exit` with its exit code, so a running command can be
//! reviewed, stopped and tied to a task without blocking the window.

use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone)]
struct Running {
    pid: u32,
    stopped: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct Runner {
    runs: Mutex<HashMap<String, Running>>,
}

#[derive(Clone, Serialize)]
struct OutputPayload {
    id: String,
    data: String,
}

#[derive(Clone, Serialize)]
struct ExitPayload {
    id: String,
    code: i32,
    stopped: bool,
}

fn valid_id(id: &str) -> bool {
    (4..=64).contains(&id.len())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Builds the shell invocation for a project command. Windows uses cmd.exe with
/// an explicit raw command line (so quoted paths inside the command survive)
/// and passes the command's exit code through; other platforms use sh.
fn shell_command(command: &str) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("cmd.exe");
        cmd.raw_arg(format!("/d /s /c \"chcp 65001>nul & {}\"", command));
        cmd
    }
    #[cfg(not(windows))]
    {
        let mut cmd = Command::new("sh");
        cmd.arg("-c").arg(command);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // Run the command in its own process group so Stop can end everything
            // it spawned (the shell, the test runner and their child processes).
            cmd.process_group(0);
        }
        cmd
    }
}

fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }
    #[cfg(unix)]
    {
        let pgid = -(pid as i32);
        unsafe {
            libc::kill(pgid, libc::SIGTERM);
        }
        // A process that ignores SIGTERM must not keep the whole run alive.
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(800));
            unsafe {
                if libc::kill(pgid, 0) == 0 {
                    libc::kill(pgid, libc::SIGKILL);
                }
            }
        });
    }
    #[cfg(not(any(windows, unix)))]
    let _ = pid;
}

/// Incremental UTF-8 decoder so a multi-byte character split across reads is
/// never replaced with U+FFFD in the run report.
struct Utf8Stream {
    pending: Vec<u8>,
}

impl Utf8Stream {
    fn new() -> Self {
        Self {
            pending: Vec::new(),
        }
    }

    fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();
        loop {
            let (valid, bad) = match std::str::from_utf8(&self.pending) {
                Ok(text) => {
                    out.push_str(text);
                    self.pending.clear();
                    break;
                }
                Err(err) => (err.valid_up_to(), err.error_len()),
            };
            if valid > 0 {
                if let Ok(text) = std::str::from_utf8(&self.pending[..valid]) {
                    out.push_str(text);
                }
            }
            match bad {
                Some(bad) => {
                    out.push('\u{FFFD}');
                    self.pending.drain(..valid + bad);
                }
                None => {
                    self.pending.drain(..valid);
                    break;
                }
            }
        }
        out
    }

    fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let text = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        text
    }
}

fn emit_stream(app: AppHandle, id: String, mut reader: impl Read + Send + 'static) {
    std::thread::spawn(move || {
        let mut decoder = Utf8Stream::new();
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let text = decoder.push(&buf[..n]);
                    if !text.is_empty() {
                        let _ = app.emit(
                            "run:output",
                            OutputPayload {
                                id: id.clone(),
                                data: text,
                            },
                        );
                    }
                }
                Err(_) => break,
            }
        }
        let tail = decoder.finish();
        if !tail.is_empty() {
            let _ = app.emit(
                "run:output",
                OutputPayload {
                    id: id.clone(),
                    data: tail,
                },
            );
        }
    });
}

impl Runner {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn start(
        &self,
        app: &AppHandle,
        id: &str,
        command: &str,
        cwd: &str,
    ) -> Result<(), String> {
        if !valid_id(id) {
            return Err("Invalid run id".into());
        }
        let command = command.trim();
        if command.is_empty() || command.len() > 2000 || command.contains('\n') || command.contains('\r')
        {
            return Err("Enter a single-line command to run".into());
        }
        let folder = PathBuf::from(cwd.trim());
        if !folder.is_dir() {
            return Err("Working folder not found".into());
        }
        {
            let runs = self.runs.lock().unwrap();
            if runs.contains_key(id) {
                return Err("That run is already active".into());
            }
        }

        let mut cmd = shell_command(command);
        cmd.current_dir(&folder);
        cmd.stdin(Stdio::null());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Cannot start command: {e}"))?;
        let pid = child.id();
        let stopped = Arc::new(AtomicBool::new(false));
        {
            let mut runs = self.runs.lock().unwrap();
            runs.insert(
                id.to_string(),
                Running {
                    pid,
                    stopped: Arc::clone(&stopped),
                },
            );
        }

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        if let Some(out) = stdout {
            emit_stream(app.clone(), id.to_string(), out);
        }
        if let Some(err) = stderr {
            emit_stream(app.clone(), id.to_string(), err);
        }

        let app_handle = app.clone();
        let run_id = id.to_string();
        std::thread::spawn(move || {
            let code = child
                .wait()
                .map(|status| status.code().unwrap_or(-1))
                .unwrap_or(-1);
            // Let the output readers flush before the exit event reaches the view.
            std::thread::sleep(std::time::Duration::from_millis(60));
            {
                let runner = app_handle.state::<Runner>();
                runner.runs.lock().unwrap().remove(&run_id);
            }
            let _ = app_handle.emit(
                "run:exit",
                ExitPayload {
                    id: run_id,
                    code,
                    stopped: stopped.load(Ordering::SeqCst),
                },
            );
        });
        Ok(())
    }

    pub fn stop(&self, id: &str) -> Result<(), String> {
        let running = {
            let runs = self.runs.lock().unwrap();
            runs.get(id).cloned()
        };
        let Some(running) = running else {
            return Err("That run is not active".into());
        };
        running.stopped.store(true, Ordering::SeqCst);
        kill_tree(running.pid);
        Ok(())
    }

    pub fn stop_all(&self) {
        let ids: Vec<String> = self
            .runs
            .lock()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        for id in ids {
            let _ = self.stop(&id);
        }
    }

    /// Active command root processes, for per-project resource measurement.
    pub fn pids(&self) -> Vec<(String, u32)> {
        self.runs
            .lock()
            .unwrap()
            .iter()
            .map(|(id, running)| (id.clone(), running.pid))
            .collect()
    }
}

#[tauri::command]
pub fn run_start(
    app: AppHandle,
    runner: tauri::State<'_, Runner>,
    id: String,
    command: String,
    cwd: String,
) -> Result<(), String> {
    runner.start(&app, &id, &command, &cwd)
}

#[tauri::command]
pub fn run_stop(runner: tauri::State<'_, Runner>, id: String) -> Result<(), String> {
    runner.stop(&id)
}

#[tauri::command]
pub fn node_detect() -> Option<String> {
    crate::detect::find_program("node")
}

#[tauri::command]
pub fn debug_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .map(|addr| addr.port())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_streams_its_output_and_exit_code() {
        let dir = std::env::temp_dir().join(format!(
            "nexus runner {}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let command = if cfg!(windows) {
            "echo runner-ok & exit 3"
        } else {
            "printf runner-ok; exit 3"
        };
        let mut cmd = shell_command(command);
        cmd.current_dir(&dir);
        let output = cmd.output().unwrap();
        assert_eq!(output.status.code(), Some(3));
        assert!(String::from_utf8_lossy(&output.stdout).contains("runner-ok"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn debug_port_is_available() {
        let port = debug_port();
        assert!(port > 0);
    }
}
