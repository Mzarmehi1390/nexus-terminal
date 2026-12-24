//! Terminal sessions: a real PTY per session (ConPTY on Windows, the native PTY
//! elsewhere), streamed to the interface as `pty:data` events.
//!
//! Fixes over the original Electron version:
//! - output is decoded with a streaming UTF-8 decoder, so a multi-byte Persian
//!   character split across two reads is never mangled;
//! - closing a session kills the whole process tree on Windows (taskkill /T),
//!   not only the shell that was started directly;
//! - Claude Code hook settings are passed as a proper argument instead of being
//!   glued into a quoted string.

use crate::hooks::Hooks;
use crate::profiles::{self, Spec};
use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

struct Session {
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    pid: Option<u32>,
}

#[derive(Default)]
pub struct SessionManager {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
}

#[derive(Clone, Serialize)]
struct DataPayload {
    id: String,
    data: String,
}

#[derive(Clone, Serialize)]
struct ExitPayload {
    id: String,
    code: u32,
}

fn clamp_cols(cols: u16) -> u16 {
    cols.clamp(2, 500)
}

fn clamp_rows(rows: u16) -> u16 {
    rows.clamp(2, 200)
}

fn valid_id(id: &str) -> bool {
    (4..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

impl SessionManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn create(
        &self,
        app: &AppHandle,
        id: &str,
        spec: &Spec,
        cols: u16,
        rows: u16,
        hooks_enabled: bool,
    ) -> Result<(), String> {
        if !valid_id(id) {
            return Err("Invalid session id".into());
        }
        {
            let map = self.sessions.lock().unwrap();
            if map.contains_key(id) {
                return Err(format!("Session already running: {id}"));
            }
        }

        let mut resolved = profiles::resolve(spec)?;

        // Claude Code sessions get a generated settings file with status hooks.
        // `claude --settings` adds them without changing the user's own settings.
        if hooks_enabled && spec.is_claude() {
            if let Some((settings, _state)) = app.state::<Hooks>().prepare(id, spec) {
                profiles::append_settings(&mut resolved, &settings.to_string_lossy());
            }
        }

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: clamp_rows(rows),
                cols: clamp_cols(cols),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Cannot open a terminal: {e}"))?;

        let mut cmd = CommandBuilder::new(&resolved.file);
        cmd.args(&resolved.args);
        cmd.cwd(profiles::working_dir(spec));
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Cannot start {}: {e}", resolved.file))?;
        // The slave handle must be dropped here: while it is open the master
        // never sees EOF when the child exits.
        drop(pair.slave);

        let pid = child.process_id();
        let killer = child.clone_killer();
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("Cannot read the terminal: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("Cannot write to the terminal: {e}"))?;

        let session = Arc::new(Session {
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            killer: Mutex::new(killer),
            pid,
        });
        self.sessions
            .lock()
            .unwrap()
            .insert(id.to_string(), session);

        let app_handle = app.clone();
        let session_id = id.to_string();
        std::thread::spawn(move || {
            let mut reader = reader;
            let mut child = child;
            let mut decoder = Utf8Stream::new();
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let text = decoder.push(&buf[..n]);
                        if !text.is_empty() {
                            let _ = app_handle.emit(
                                "pty:data",
                                DataPayload {
                                    id: session_id.clone(),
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
                let _ = app_handle.emit(
                    "pty:data",
                    DataPayload {
                        id: session_id.clone(),
                        data: tail,
                    },
                );
            }

            let code = child.wait().map(|status| status.exit_code()).unwrap_or(0);
            app_handle
                .state::<SessionManager>()
                .remove_finished(&session_id);
            app_handle.state::<Hooks>().clear(&session_id);
            let _ = app_handle.emit(
                "pty:exit",
                ExitPayload {
                    id: session_id,
                    code,
                },
            );
        });

        Ok(())
    }

    fn remove_finished(&self, id: &str) {
        self.sessions.lock().unwrap().remove(id);
    }

    pub fn write(&self, id: &str, data: &str) -> Result<(), String> {
        let session = self
            .sessions
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| "Session is not running".to_string())?;
        let mut writer = session.writer.lock().unwrap();
        writer
            .write_all(data.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|e| e.to_string())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let session = self
            .sessions
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| "Session is not running".to_string())?;
        let mut master = session.master.lock().unwrap();
        let result = master
            .resize(PtySize {
                rows: clamp_rows(rows),
                cols: clamp_cols(cols),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string());
        result
    }

    pub fn kill(&self, id: &str) {
        let session = self.sessions.lock().unwrap().remove(id);
        let Some(session) = session else {
            return;
        };
        kill_tree(session.pid);
        let killer = session.killer.lock();
        if let Ok(mut killer) = killer {
            let _ = killer.kill();
        }
    }

    pub fn kill_all(&self) {
        let ids: Vec<String> = self
            .sessions
            .lock()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        for id in ids {
            self.kill(&id);
        }
    }

    pub fn count(&self) -> usize {
        self.sessions.lock().unwrap().len()
    }
}

/// Ends the whole process tree of a session. On Windows the PTY child is usually
/// PowerShell, which has spawned the actual agent; killing only PowerShell would
/// leave the agent running in the background.
fn kill_tree(pid: Option<u32>) {
    #[cfg(windows)]
    if let Some(pid) = pid {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }
    #[cfg(not(windows))]
    let _ = pid;
}

/// Incremental UTF-8 decoder: bytes that end in the middle of a code point are
/// held back until the next chunk arrives instead of being replaced by U+FFFD.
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
