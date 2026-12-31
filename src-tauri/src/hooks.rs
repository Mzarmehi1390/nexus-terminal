//! Claude Code status hooks.
//!
//! Claude Code reports its exact state through hook events. Each session gets a
//! generated settings file (passed with `--settings`, so the user's own settings
//! are untouched) and a state file that the hook script appends to. A background
//! watcher turns new state lines into `hook:state` events for the interface.

use crate::profiles::Spec;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const STATES: [&str; 4] = ["working", "idle", "input", "exited"];

const WORKING: &[&str] = &[
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "PostToolBatch",
    "SubagentStart",
    "TaskCreated",
    "PreCompact",
    "MessageDisplay",
];
const IDLE: &[&str] = &[
    "SessionStart",
    "Stop",
    "Interrupt",
    "SubagentStop",
    "TeammateIdle",
    "PostCompact",
    "InstructionsLoaded",
    "TaskCompleted",
];
const INPUT: &[&str] = &[
    "Notification",
    "PermissionRequest",
    "PermissionDenied",
    "Elicitation",
];
const EXITED: &[&str] = &["SessionEnd"];

const HOOK_JS: &str = "const fs = require('fs');\n\
const file = process.argv[2];\n\
const state = process.argv[3];\n\
if (file && state) {\n\
  try { fs.appendFileSync(file, state + '\\n'); } catch (e) {}\n\
}\n";

pub fn dir() -> PathBuf {
    // On Linux a per-user runtime folder keeps the hook files out of the shared
    // temporary folder when the desktop provides one.
    #[cfg(unix)]
    if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR") {
        if !runtime.is_empty() {
            return PathBuf::from(runtime).join("nexus-terminal-hooks");
        }
    }
    std::env::temp_dir().join("nexus-terminal-hooks")
}

fn valid_id(id: &str) -> bool {
    (4..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

pub struct Hooks {
    states: Mutex<HashMap<String, PathBuf>>,
    last: Mutex<HashMap<String, String>>,
}

impl Hooks {
    pub fn new() -> Self {
        Self {
            states: Mutex::new(HashMap::new()),
            last: Mutex::new(HashMap::new()),
        }
    }

    /// Writes a settings file for one session and returns the settings path and
    /// the state file path, or None when the session is not Claude Code.
    pub fn prepare(&self, id: &str, spec: &Spec) -> Option<(PathBuf, PathBuf)> {
        if !valid_id(id) || !spec.is_claude() {
            return None;
        }
        let dir = dir();
        fs::create_dir_all(&dir).ok()?;

        let script = dir.join("hook.js");
        if !script.exists() {
            fs::write(&script, HOOK_JS).ok()?;
        }

        let settings = dir.join(format!("{id}.settings.json"));
        let state = dir.join(format!("{id}.state"));
        let _ = fs::remove_file(&state);

        // The hook runs `node <script> <state file> <state>`. node is resolved to
        // its full path when it can be found, so hooks work even when the app's
        // own PATH differs from the user's shell.
        let node = crate::detect::find_program("node").unwrap_or_else(|| "node".to_string());
        let prefix = format!(
            "{} {} {}",
            quote_cmd(&node),
            quote_cmd(&script.to_string_lossy()),
            quote_cmd(&state.to_string_lossy())
        );

        let mut hooks = serde_json::Map::new();
        let groups: [(&str, &[&str]); 4] = [
            ("working", WORKING),
            ("idle", IDLE),
            ("input", INPUT),
            ("exited", EXITED),
        ];
        for (state_name, events) in groups {
            let command = format!("{prefix} {state_name}");
            for event in events {
                let entry = json!({
                    "hooks": [ { "type": "command", "command": command.clone() } ]
                });
                let list = hooks
                    .entry((*event).to_string())
                    .or_insert_with(|| Value::Array(Vec::new()));
                if let Some(arr) = list.as_array_mut() {
                    arr.push(entry);
                }
            }
        }

        let doc = json!({ "hooks": Value::Object(hooks) });
        fs::write(&settings, serde_json::to_vec(&doc).ok()?).ok()?;

        self.states
            .lock()
            .unwrap()
            .insert(id.to_string(), state.clone());
        self.last.lock().unwrap().remove(id);
        Some((settings, state))
    }

    pub fn clear(&self, id: &str) {
        if !valid_id(id) {
            return;
        }
        self.states.lock().unwrap().remove(id);
        self.last.lock().unwrap().remove(id);
        let dir = dir();
        let _ = fs::remove_file(dir.join(format!("{id}.state")));
        let _ = fs::remove_file(dir.join(format!("{id}.settings.json")));
    }

    /// Returns the sessions whose state file changed since the last poll.
    pub fn poll(&self) -> Vec<(String, String)> {
        let files: Vec<(String, PathBuf)> = self
            .states
            .lock()
            .unwrap()
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let mut changed = Vec::new();
        let mut last = self.last.lock().unwrap();
        for (id, path) in files {
            if let Some(state) = read_state(&path) {
                let differs = last.get(&id).map(|p| p != &state).unwrap_or(true);
                if differs {
                    last.insert(id.clone(), state.clone());
                    changed.push((id, state));
                }
            }
        }
        changed
    }
}

fn read_state(path: &Path) -> Option<String> {
    let text = fs::read_to_string(path).ok()?;
    let last = text.lines().rev().find(|l| !l.trim().is_empty())?.trim();
    if STATES.contains(&last) {
        Some(last.to_string())
    } else {
        None
    }
}

fn quote_cmd(value: &str) -> String {
    #[cfg(windows)]
    {
        format!("\"{}\"", value.replace('"', ""))
    }
    #[cfg(not(windows))]
    {
        // Single quotes keep `$` and backticks in a path literal in the shell
        // Claude Code runs the hook command with.
        format!("'{}'", value.replace('\'', "'\\''"))
    }
}

/// Polls the hook state files and emits `hook:state` when a session's state changes.
pub fn spawn_watcher(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(350));
        let changes = app.state::<Hooks>().poll();
        for (id, state) in changes {
            let _ = app.emit("hook:state", json!({ "id": id, "state": state }));
        }
    });
}
