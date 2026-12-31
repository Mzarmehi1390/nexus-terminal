//! Session profiles: turns what the interface asks for (a built-in name or a
//! command line) into a program and argument list for the PTY.
//!
//! Windows consoles default to a legacy code page, so every console switches to
//! UTF-8 (65001): Persian and other Unicode text stays intact in both directions.

use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum Spec {
    Profile(String),
    Custom(CustomSpec),
}

#[derive(Debug, Clone, Deserialize)]
pub struct CustomSpec {
    #[serde(default)]
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub cwd: Option<String>,
    /// A board task must never quietly start in the home folder when its
    /// project or worktree folder is missing.
    #[serde(default)]
    pub strict_cwd: bool,
    /// A planning session reads the project but never edits it, so it does not
    /// take the shared-folder writer reservation.
    #[serde(default)]
    pub read_only: bool,
}

impl Spec {
    pub fn cwd(&self) -> Option<&str> {
        match self {
            Spec::Profile(_) => None,
            Spec::Custom(c) => c.cwd.as_deref(),
        }
    }

    /// Whether this session runs Claude Code. The command may be a bare name or a
    /// full path, quoted or not: the file name decides.
    pub fn is_claude(&self) -> bool {
        match self {
            Spec::Profile(name) => name == "claude",
            Spec::Custom(c) => {
                let command = c.command.trim();
                if command.is_empty() {
                    return false;
                }
                let (token, _) = first_token(command);
                let token = token.trim_matches('"');
                let base = token.rsplit(|c| c == '/' || c == '\\').next().unwrap_or(token);
                let lower = base.to_ascii_lowercase();
                let stem = lower
                    .strip_suffix(".exe")
                    .or_else(|| lower.strip_suffix(".cmd"))
                    .or_else(|| lower.strip_suffix(".bat"))
                    .or_else(|| lower.strip_suffix(".ps1"))
                    .unwrap_or(&lower);
                stem == "claude"
            }
        }
    }
}

/// How a command was wrapped, so extra flags (the Claude Code hook settings) can
/// be added in the right place: as real arguments for a direct program, or inside
/// the command line string for a shell wrapper.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wrap {
    None,
    PowerShell,
    Posix,
}

#[derive(Debug, Clone)]
pub struct Resolved {
    pub file: String,
    pub args: Vec<String>,
    pub wrap: Wrap,
}

#[cfg(windows)]
const UTF8: &str = "[Console]::InputEncoding=[Text.Encoding]::UTF8; [Console]::OutputEncoding=[Text.Encoding]::UTF8;";

pub fn resolve(spec: &Spec) -> Result<Resolved, String> {
    match spec {
        Spec::Profile(name) => builtin(name),
        Spec::Custom(c) => {
            let mut resolved = resolve_command(&c.command)?;
            if c.strict_cwd && resolved.wrap == Wrap::PowerShell {
                // A task's input must never land at a shell prompt after CLI exit.
                resolved.args.retain(|arg| arg != "-NoExit");
                resolved.args.insert(0, "-NoProfile".into());
            }
            Ok(resolved)
        },
    }
}

#[cfg(windows)]
fn builtin(name: &str) -> Result<Resolved, String> {
    match name {
        "powershell" | "terminal" => Ok(Resolved {
            file: "powershell.exe".into(),
            args: vec![
                "-NoLogo".into(),
                "-NoExit".into(),
                "-Command".into(),
                UTF8.into(),
            ],
            wrap: Wrap::PowerShell,
        }),
        "cmd" => Ok(Resolved {
            file: "cmd.exe".into(),
            args: vec!["/d".into(), "/k".into(), "chcp 65001>nul".into()],
            wrap: Wrap::None,
        }),
        "claude" => Ok(Resolved {
            file: "powershell.exe".into(),
            args: vec![
                "-NoLogo".into(),
                "-NoExit".into(),
                "-Command".into(),
                format!("{UTF8} claude"),
            ],
            wrap: Wrap::PowerShell,
        }),
        "wsl" => Ok(Resolved {
            file: "wsl.exe".into(),
            args: vec![],
            wrap: Wrap::None,
        }),
        "bash" | "zsh" | "sh" => Ok(Resolved {
            file: "wsl.exe".into(),
            args: vec![],
            wrap: Wrap::None,
        }),
        other => Err(format!("Unknown profile: {other}")),
    }
}

#[cfg(not(windows))]
fn builtin(name: &str) -> Result<Resolved, String> {
    match name {
        // Profiles saved by the Windows build still open a shell here.
        "powershell" | "cmd" | "wsl" | "terminal" => Ok(Resolved {
            file: default_shell(),
            args: vec![],
            wrap: Wrap::None,
        }),
        "bash" => Ok(Resolved {
            file: posix_shell("bash", "/bin/bash"),
            args: vec![],
            wrap: Wrap::None,
        }),
        "zsh" => Ok(Resolved {
            file: posix_shell("zsh", "/bin/zsh"),
            args: vec![],
            wrap: Wrap::None,
        }),
        "sh" => Ok(Resolved {
            file: posix_shell("sh", "/bin/sh"),
            args: vec![],
            wrap: Wrap::None,
        }),
        // The login shell evaluates PATH and aliases the same way as a hand-run
        // `claude`. It is wrapped as a shell command so `--settings` lands inside
        // that command line instead of becoming an argument to `sh` itself.
        "claude" => Ok(Resolved {
            file: default_shell(),
            args: vec!["-lc".into(), "claude".into()],
            wrap: Wrap::Posix,
        }),
        other => Err(format!("Unknown profile: {other}")),
    }
}

#[cfg(not(windows))]
fn posix_shell(name: &str, fallback: &str) -> String {
    if Path::new(fallback).is_file() {
        return fallback.to_string();
    }
    crate::detect::find_program(name).unwrap_or_else(|| fallback.to_string())
}

#[cfg(not(windows))]
fn default_shell() -> String {
    std::env::var("SHELL")
        .ok()
        .filter(|shell| !shell.trim().is_empty() && Path::new(shell).is_file())
        .unwrap_or_else(|| posix_shell("bash", "/bin/sh"))
}

fn resolve_command(command: &str) -> Result<Resolved, String> {
    let command = command.trim();
    if command.is_empty() || command.len() > 1000 || command.contains('\n') || command.contains('\r')
    {
        return Err("Invalid command".into());
    }

    let (file, rest) = first_token(command);
    let is_direct = Path::new(file).is_file()
        && ((cfg!(windows) && file.to_ascii_lowercase().ends_with(".exe")) || !cfg!(windows));
    if is_direct {
        return Ok(Resolved {
            file: file.to_string(),
            args: split_args(rest),
            wrap: Wrap::None,
        });
    }

    #[cfg(windows)]
    {
        // PowerShell reads a quoted path as a string, so a quoted command needs
        // the call operator. Everything else goes through PowerShell so .cmd and
        // .ps1 shims and aliases resolve the way they do when typed by hand.
        let line = if command.starts_with('"') {
            format!("& {command}")
        } else {
            command.to_string()
        };
        Ok(Resolved {
            file: "powershell.exe".into(),
            args: vec![
                "-NoLogo".into(),
                "-NoExit".into(),
                "-Command".into(),
                format!("{UTF8} {line}"),
            ],
            wrap: Wrap::PowerShell,
        })
    }
    #[cfg(not(windows))]
    {
        Ok(Resolved {
            file: default_shell(),
            args: vec!["-lc".into(), command.to_string()],
            wrap: Wrap::Posix,
        })
    }
}

/// Adds `--settings <path>` to a resolved command, quoting it for the shell that
/// will run it. This is what wires Claude Code's status hooks into a session
/// without touching the user's own settings.
pub fn append_settings(resolved: &mut Resolved, settings: &str) {
    match resolved.wrap {
        Wrap::None => {
            resolved.args.push("--settings".into());
            resolved.args.push(settings.to_string());
        }
        Wrap::PowerShell => {
            let quoted = format!("'{}'", settings.replace('\'', "''"));
            if let Some(last) = resolved.args.last_mut() {
                last.push_str(&format!(" --settings {quoted}"));
            }
        }
        Wrap::Posix => {
            let quoted = format!("'{}'", settings.replace('\'', "'\\''"));
            if let Some(last) = resolved.args.last_mut() {
                last.push_str(&format!(" --settings {quoted}"));
            }
        }
    }
}

/// The folder a session starts in: the requested worktree when it still exists,
/// otherwise the user's home folder.
pub fn working_dir(spec: &Spec) -> Result<PathBuf, String> {
    if matches!(spec, Spec::Custom(c) if c.strict_cwd && c.cwd.is_none()) {
        return Err("No task folder selected".into());
    }
    if let Some(dir) = spec.cwd() {
        let path = PathBuf::from(dir);
        if path.is_dir() {
            return Ok(path);
        }
        if let Spec::Custom(custom) = spec {
            if custom.strict_cwd {
                return Err(format!("Project folder not found: {dir}"));
            }
        }
    }
    Ok(home_dir())
}

pub fn home_dir() -> PathBuf {
    #[cfg(windows)]
    if let Some(home) = std::env::var_os("USERPROFILE") {
        return PathBuf::from(home);
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home);
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// Splits the first token of a command from the rest: a quoted path first, then
/// anything up to the next whitespace.
pub fn first_token(command: &str) -> (&str, &str) {
    let s = command.trim_start();
    if let Some(rest) = s.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            let token = &rest[..end];
            let after = rest[end + 1..].trim_start();
            return (token, after);
        }
    }
    match s.find(char::is_whitespace) {
        Some(i) => (&s[..i], s[i..].trim_start()),
        None => (s, ""),
    }
}

/// Splits an argument string on whitespace, honouring single and double quotes so
/// paths with spaces survive as one argument.
pub fn split_args(rest: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut has = false;
    for ch in rest.chars() {
        match quote {
            Some(q) => {
                if ch == q {
                    quote = None;
                } else {
                    cur.push(ch);
                }
            }
            None => {
                if ch == '"' || ch == '\'' {
                    quote = Some(ch);
                    has = true;
                } else if ch.is_whitespace() {
                    if has || !cur.is_empty() {
                        out.push(std::mem::take(&mut cur));
                        has = false;
                    }
                } else {
                    cur.push(ch);
                }
            }
        }
    }
    if has || !cur.is_empty() {
        out.push(cur);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_settings_are_quoted_for_the_wrapping_shell() {
        let mut resolved = builtin("claude").unwrap();
        append_settings(&mut resolved, "/tmp/hooks/it's.settings.json");
        #[cfg(windows)]
        {
            assert_eq!(resolved.wrap, Wrap::PowerShell);
            assert!(resolved
                .args
                .last()
                .unwrap()
                .ends_with(" --settings '/tmp/hooks/it''s.settings.json'"));
        }
        #[cfg(not(windows))]
        {
            assert_eq!(resolved.wrap, Wrap::Posix);
            assert_eq!(resolved.args.len(), 2);
            assert_eq!(
                resolved.args[1],
                "claude --settings '/tmp/hooks/it'\\''s.settings.json'"
            );
        }
    }

    #[test]
    fn every_shell_profile_resolves_on_this_platform() {
        for name in ["terminal", "claude"] {
            let resolved = builtin(name).unwrap();
            assert!(!resolved.file.is_empty());
        }
        #[cfg(windows)]
        for name in ["powershell", "cmd", "wsl", "bash", "zsh"] {
            assert!(builtin(name).is_ok());
        }
        #[cfg(not(windows))]
        for name in ["bash", "zsh", "sh", "powershell", "cmd", "wsl"] {
            assert!(builtin(name).is_ok());
        }
        assert!(builtin("no-such-profile").is_err());
    }

    #[test]
    fn tokens_and_arguments_keep_quoted_paths_together() {
        assert_eq!(
            first_token("  \"C:\\Program Files\\claude.exe\" --flag"),
            ("C:\\Program Files\\claude.exe", "--flag")
        );
        assert_eq!(first_token("claude --model sonnet"), ("claude", "--model sonnet"));
        assert_eq!(
            split_args("--flag \"a b\" 'c d'"),
            vec!["--flag".to_string(), "a b".to_string(), "c d".to_string()]
        );
    }

    #[test]
    fn claude_is_recognized_from_paths_and_wrappers() {
        assert!(Spec::Profile("claude".into()).is_claude());
        assert!(Spec::Custom(CustomSpec {
            name: String::new(),
            command: "/usr/local/bin/claude".into(),
            cwd: None,
            strict_cwd: false,
            read_only: false,
        })
        .is_claude());
        assert!(!Spec::Custom(CustomSpec {
            name: String::new(),
            command: "codex".into(),
            cwd: None,
            strict_cwd: false,
            read_only: false,
        })
        .is_claude());
    }
}
