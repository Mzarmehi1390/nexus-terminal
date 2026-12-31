//! Finds the AI coding CLIs installed on this machine. The sidebar shows what is
//! actually installed instead of one hard-coded product, and detection runs in
//! parallel so a slow PATH never delays the start of the app.

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Clone, Serialize)]
pub struct CliInfo {
    pub id: String,
    pub name: String,
    pub command: String,
}

const KNOWN: [(&str, &str, &str); 11] = [
    ("claude", "Claude Code", "claude"),
    ("codex", "Codex", "codex"),
    ("gemini", "Gemini CLI", "gemini"),
    ("qwen", "Qwen Code", "qwen"),
    ("opencode", "OpenCode", "opencode"),
    ("crush", "Crush", "crush"),
    ("aider", "Aider", "aider"),
    ("goose", "Goose", "goose"),
    ("amp", "Amp", "amp"),
    ("copilot", "Copilot CLI", "copilot"),
    ("cursor-agent", "Cursor Agent", "cursor-agent"),
];

fn extensions() -> &'static [&'static str] {
    if cfg!(windows) {
        &[".exe", ".cmd", ".bat", ".ps1"]
    } else {
        &[""]
    }
}

fn is_executable(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn probe_dir(dir: &Path, name: &str) -> Option<String> {
    for ext in extensions() {
        let candidate = if ext.is_empty() {
            dir.join(name)
        } else {
            dir.join(format!("{name}{ext}"))
        };
        if is_executable(&candidate) {
            return Some(candidate.to_string_lossy().to_string());
        }
    }
    None
}

fn path_dirs() -> Vec<PathBuf> {
    match std::env::var_os("PATH") {
        Some(value) => std::env::split_paths(&value).collect(),
        None => Vec::new(),
    }
}

/// Folders where installers put CLIs that a freshly updated PATH may not have
/// reached the running app yet. Claude Code's native installer uses
/// ~/.local/bin, npm uses %APPDATA%\npm on Windows and ~/.npm-global on Linux,
/// and Node itself lives in Program Files. On Linux, version managers (nvm,
/// volta, fnm, asdf) live below the home folder and are not on a desktop
/// launcher's PATH at all.
pub(crate) fn candidate_dirs() -> Vec<PathBuf> {
    let home = crate::profiles::home_dir();
    let mut dirs = vec![
        home.join(".local").join("bin"),
        home.join(".npm-global").join("bin"),
        home.join(".bun").join("bin"),
        home.join(".cargo").join("bin"),
        home.join("bin"),
    ];
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(&local).join("Programs"));
        dirs.push(PathBuf::from(&local).join("Programs").join("nodejs"));
    }
    if let Some(pf) = std::env::var_os("ProgramFiles") {
        dirs.push(PathBuf::from(pf).join("nodejs"));
    }
    #[cfg(not(windows))]
    dirs.extend(unix_extra_dirs(&home));
    dirs
}

#[cfg(not(windows))]
fn unix_extra_dirs(home: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![
        home.join(".volta").join("bin"),
        home.join(".asdf").join("shims"),
        home.join(".fnm").join("aliases").join("default").join("bin"),
        home.join(".local")
            .join("share")
            .join("fnm")
            .join("aliases")
            .join("default")
            .join("bin"),
        home.join(".local").join("share").join("pnpm"),
        home.join(".local").join("share").join("npm").join("bin"),
        home.join(".nix-profile").join("bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/snap/bin"),
    ];
    if let Some(data) = std::env::var_os("XDG_DATA_HOME") {
        dirs.push(PathBuf::from(data).join("npm").join("bin"));
    }
    if let Ok(entries) = std::fs::read_dir(home.join(".nvm").join("versions").join("node")) {
        let mut bins: Vec<PathBuf> = entries
            .filter_map(Result::ok)
            .map(|entry| entry.path().join("bin"))
            .filter(|dir| dir.is_dir())
            .collect();
        bins.sort();
        dirs.extend(bins);
    }
    dirs
}

/// Full path of a program on PATH, or in the installer folders when PATH misses it.
pub fn find_program(name: &str) -> Option<String> {
    for dir in path_dirs() {
        if let Some(found) = probe_dir(&dir, name) {
            return Some(found);
        }
    }
    for dir in candidate_dirs() {
        if let Some(found) = probe_dir(&dir, name) {
            return Some(found);
        }
    }
    None
}

fn find_on_path(name: &str) -> Option<String> {
    for dir in path_dirs() {
        if let Some(found) = probe_dir(&dir, name) {
            return Some(found);
        }
    }
    None
}

fn find_in_candidates(name: &str) -> Option<String> {
    for dir in candidate_dirs() {
        if let Some(found) = probe_dir(&dir, name) {
            return Some(found);
        }
    }
    None
}

fn quote_if_needed(path: &str) -> String {
    if path.chars().any(|c| c.is_whitespace()) {
        format!("\"{}\"", path.replace('"', ""))
    } else {
        path.to_string()
    }
}

/// The known CLIs that are installed, with the command that starts each.
pub fn list() -> Vec<CliInfo> {
    let mut handles = Vec::new();
    for (id, name, command) in KNOWN {
        handles.push(std::thread::spawn(move || {
            if find_on_path(command).is_some() {
                return Some(CliInfo {
                    id: id.to_string(),
                    name: name.to_string(),
                    command: command.to_string(),
                });
            }
            if let Some(full) = find_in_candidates(command) {
                return Some(CliInfo {
                    id: id.to_string(),
                    name: name.to_string(),
                    command: quote_if_needed(&full),
                });
            }
            None
        }));
    }
    let mut out = Vec::new();
    for handle in handles {
        if let Ok(Some(info)) = handle.join() {
            out.push(info);
        }
    }
    out
}
