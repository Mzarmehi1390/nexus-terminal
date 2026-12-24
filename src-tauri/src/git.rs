//! Git worktrees for agents: each agent gets its own branch (`nexus/NAME`) and
//! folder next to the repository, so parallel agents never write over each other.
//! Git is always run directly with an argument list, never through a shell.

use std::path::{Path, PathBuf};
use std::process::Command;

fn git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(cwd).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "Git is not installed or not on PATH".to_string()
        } else {
            e.to_string()
        }
    })?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if err.is_empty() {
            return Err(format!("git exited with {}", out.status));
        }
        return Err(err);
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn valid_name(name: &str) -> bool {
    (1..=40).contains(&name.len())
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Gives one agent its own branch and folder, next to the repository.
pub fn create_worktree(repo: &str, name: &str) -> Result<String, String> {
    if repo.trim().is_empty() {
        return Err("Repository folder not found".into());
    }
    if !valid_name(name) {
        return Err("Agent name: letters, digits, - and _ only".into());
    }
    let root = PathBuf::from(repo.trim());
    if !root.is_dir() {
        return Err("Repository folder not found".into());
    }

    let top_raw = git(&root, &["rev-parse", "--show-toplevel"])?;
    let top = std::fs::canonicalize(&top_raw).unwrap_or_else(|_| PathBuf::from(&top_raw));
    let parent = top
        .parent()
        .ok_or_else(|| "Repository folder has no parent".to_string())?;
    let base = top
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "repo".to_string());
    let dir = parent.join(format!("{base}-worktrees")).join(name);
    if dir.exists() {
        return Err("A worktree with this name already exists".into());
    }
    if let Some(parent) = dir.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let branch = format!("nexus/{name}");
    let dir_str = dir.to_string_lossy().to_string();
    git(&top, &["worktree", "add", "-b", &branch, &dir_str])?;
    Ok(dir_str)
}

/// Changes in a worktree against its last commit, including new files git does
/// not track yet. Repositories without any commit are handled too.
pub fn changes(cwd: &str) -> Result<String, String> {
    let cwd = PathBuf::from(cwd);
    if !cwd.is_dir() {
        return Err("Folder not found".into());
    }
    let stat = git(&cwd, &["diff", "--shortstat", "HEAD"]);
    let untracked = git(&cwd, &["ls-files", "--others", "--exclude-standard"])
        .map(|text| text.lines().filter(|l| !l.trim().is_empty()).count())
        .unwrap_or(0);

    match stat {
        Ok(stat) => {
            let collapsed = stat.split_whitespace().collect::<Vec<_>>().join(" ");
            let mut parts = Vec::new();
            parts.push(if collapsed.is_empty() {
                "no changes".to_string()
            } else {
                collapsed
            });
            if untracked > 0 {
                parts.push(format!("{untracked} new"));
            }
            Ok(parts.join(" · "))
        }
        Err(_) => {
            // No commits yet (or HEAD is unborn): describe the working tree instead
            // of reporting that changes are unavailable.
            match git(&cwd, &["status", "--porcelain"]) {
                Ok(status) => {
                    let files = status.lines().filter(|l| !l.trim().is_empty()).count();
                    let mut parts = vec!["no commits yet".to_string()];
                    if files > 0 {
                        parts.push(format!("{files} new"));
                    }
                    Ok(parts.join(" · "))
                }
                Err(err) => Err(err),
            }
        }
    }
}

/// The full patch of a worktree against its last commit, for the changes dialog.
pub fn diff(cwd: &str) -> Result<String, String> {
    let cwd = PathBuf::from(cwd);
    if !cwd.is_dir() {
        return Err("Folder not found".into());
    }
    let text = match git(&cwd, &["diff", "HEAD"]) {
        Ok(text) => text,
        Err(_) => git(&cwd, &["diff"])?,
    };
    const MAX: usize = 1_500_000;
    if text.len() > MAX {
        let mut end = MAX;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        Ok(format!("{}\n… (diff truncated)", &text[..end]))
    } else {
        Ok(text)
    }
}
