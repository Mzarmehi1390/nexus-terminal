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

/// Canonical path of the repository that contains `path`, if it is inside one.
pub fn repository_root(path: &str) -> Option<PathBuf> {
    let root = PathBuf::from(path);
    if !root.is_dir() {
        return None;
    }
    let raw = git(&root, &["rev-parse", "--show-toplevel"]).ok()?;
    let top = PathBuf::from(raw.trim());
    Some(std::fs::canonicalize(&top).unwrap_or(top))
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
    let dir_str = crate::project::display_path(&dir);
    git(&root, &["worktree", "add", "-b", &branch, &dir_str])?;
    Ok(dir_str)
}

/// Returns a task's existing worktree, or creates it. Unlike `create_worktree`
/// this is idempotent: sending a task again reuses its own folder and branch,
/// while another task still gets a different worktree.
pub fn ensure_worktree(repo: &str, name: &str) -> Result<String, String> {
    if repo.trim().is_empty() {
        return Err("Repository folder not found".into());
    }
    if !valid_name(name) {
        return Err("Worktree name: letters, digits, - and _ only".into());
    }
    let root = PathBuf::from(repo.trim());
    if !root.is_dir() {
        return Err("Repository folder not found".into());
    }
    use crate::project::display_path;
    let selected = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let top = repository_root(repo).ok_or("The project is no longer a Git working tree")?;
    let relative = selected.strip_prefix(&top).map_err(|_| "Project is outside the repository")?;
    let parent = top.parent().ok_or("Repository folder has no parent")?;
    let base = top.file_name().ok_or("No repository name")?.to_string_lossy();
    let dir = parent.join(format!("{base}-worktrees")).join(name);
    let dir_str = display_path(&dir);
    let branch = format!("nexus/{name}");
    if !dir.exists() {
        git(Path::new(repo), &["rev-parse", "--verify", "HEAD"])
            .map_err(|_| "Create the first Git commit before running tasks in worktrees")?;
        create_worktree(repo, name)?;
    }
    // Never adopt an arbitrary existing directory, another repository, or a
    // task folder that the user checked out on a different branch.
    let common = |path: &Path| -> Result<PathBuf, String> {
        let raw = git(path, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
        std::fs::canonicalize(raw).map_err(|e| e.to_string())
    };
    let actual = std::fs::canonicalize(&dir).map_err(|e| e.to_string())?;
    let path = Path::new(&dir_str);
    if actual != dir || repository_root(&dir_str).as_ref() != Some(&actual)
        || common(path)? != common(Path::new(repo))?
        || git(path, &["symbolic-ref", "--short", "HEAD"])? != branch
    {
        return Err(format!("Expected {branch} in the project's own worktree: {dir_str}"));
    }
    let target = std::fs::canonicalize(actual.join(relative))
        .map_err(|_| "The selected subfolder is missing from the task worktree")?;
    if !target.is_dir() || !target.starts_with(&actual) {
        return Err("Invalid working folder in task worktree".into());
    }
    Ok(display_path(&target))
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


#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn task_worktrees_keep_subfolders_and_reject_changed_branches() {
        let dir = std::env::temp_dir().join(format!("nexus board {}-{}",
            std::process::id(), std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let repo = dir.join("project");
        let sub = repo.join("src");
        fs::create_dir_all(&sub).unwrap();
        let selected = sub.to_str().unwrap();
        assert!(!crate::project::inspect(selected).unwrap().is_git);
        git(&repo, &["init"]).unwrap();
        assert!(ensure_worktree(selected, "task-a").is_err());
        fs::write(sub.join("data.txt"), "original").unwrap();
        git(&repo, &["add", "src"]).unwrap();
        git(&repo, &["-c", "user.name=Nexus", "-c", "user.email=test@example.org",
            "commit", "--no-gpg-sign", "-m", "Fixture"]).unwrap();
        let info = crate::project::inspect(selected).unwrap();
        assert!(info.is_git);
        assert_eq!(info.name, "src");
        let a = ensure_worktree(&info.path, "task-a").unwrap();
        let b = ensure_worktree(&info.path, "task-b").unwrap();
        assert_ne!(a, b);
        fs::write(Path::new(&a).join("data.txt"), "edited").unwrap();
        assert_eq!(ensure_worktree(selected, "task-a").unwrap(), a);
        assert_eq!(fs::read_to_string(Path::new(&b).join("data.txt")).unwrap(), "original");
        assert_eq!(fs::read_to_string(sub.join("data.txt")).unwrap(), "original");
        git(Path::new(&a), &["checkout", "-b", "other"]).unwrap();
        assert!(ensure_worktree(selected, "task-a").is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
