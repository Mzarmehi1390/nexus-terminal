//! Git worktrees for agents: each agent gets its own branch (`nexus/NAME`) and
//! folder next to the repository, so parallel agents never write over each other.
//! Git is always run directly with an argument list, never through a shell.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;

fn git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    Ok(git_raw(cwd, args)?.trim().to_string())
}

/// Runs git and returns stdout with no trailing newline, preserving leading
/// spaces (porcelain status codes depend on them).
fn git_raw(cwd: &Path, args: &[&str]) -> Result<String, String> {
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
    Ok(String::from_utf8_lossy(&out.stdout)
        .trim_end_matches(|c| c == '\r' || c == '\n')
        .to_string())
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

// ---------------------------------------------------------------------------
// Review and merge of a worktree's results into the destination branch
// ---------------------------------------------------------------------------

#[derive(Clone, Serialize)]
pub struct ReviewFile {
    pub path: String,
    pub status: String,
    pub additions: u32,
    pub deletions: u32,
    pub committed: bool,
    pub uncommitted: bool,
    pub conflict: bool,
    pub target_changed: bool,
    pub patch: String,
}

#[derive(Clone, Serialize)]
pub struct ReviewConflict {
    pub path: String,
    pub reason: String,
}

#[derive(Clone, Serialize)]
pub struct Review {
    pub repo: String,
    pub worktree: String,
    pub branch: String,
    pub target_branch: String,
    pub base: String,
    pub files: Vec<ReviewFile>,
    pub conflicts: Vec<ReviewConflict>,
    pub target_dirty: Vec<String>,
}

#[derive(Clone, Serialize)]
pub struct MergeResult {
    pub status: String,
    pub reason: String,
    pub branch: String,
    pub target_branch: String,
    pub files: Vec<String>,
    pub conflicts: Vec<ReviewConflict>,
    pub local_changes: Vec<String>,
    pub stashed: bool,
    pub commit: String,
    pub message: String,
}

fn git_owned(cwd: &Path, args: &[String]) -> Result<String, String> {
    let refs: Vec<&str> = args.iter().map(|arg| arg.as_str()).collect();
    git(cwd, &refs)
}

fn common_dir(path: &Path) -> Result<PathBuf, String> {
    let raw = git(path, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
    std::fs::canonicalize(raw).map_err(|e| e.to_string())
}

fn clean_branch(path: &Path, raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 160
        || value.starts_with('-')
        || value.contains('\n')
        || value.contains('\r')
        || value.contains(' ')
        || value.contains('\\')
    {
        return Err("Invalid branch name".into());
    }
    git(path, &["check-ref-format", "--branch", value])
        .map_err(|_| "Invalid branch name".to_string())?;
    Ok(value.to_string())
}

fn current_branch(path: &Path) -> Result<String, String> {
    git(path, &["symbolic-ref", "--short", "HEAD"])
        .map_err(|_| "The repository is not on a branch".to_string())
}

fn porcelain_status(repo: &Path) -> Result<Vec<(String, String)>, String> {
    let raw = git_raw(
        repo,
        &["-c", "core.quotePath=false", "status", "--porcelain"],
    )?;
    let mut out = Vec::new();
    for line in raw.lines() {
        if line.len() < 4 {
            continue;
        }
        let code = line[..2].to_string();
        let mut path = line[3..].trim().to_string();
        if let Some(idx) = path.find(" -> ") {
            path = path[idx + 4..].to_string();
        }
        if path.starts_with('"') && path.ends_with('"') && path.len() >= 2 {
            path = path[1..path.len() - 1].trim().to_string();
        }
        if !path.is_empty() {
            out.push((code, path.replace('\\', "/")));
        }
    }
    Ok(out)
}

fn safe_rel(path: &str) -> Result<PathBuf, String> {
    let normalized = path.replace('\\', "/");
    let mut out = PathBuf::new();
    for part in normalized.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains(':') {
            return Err("Invalid path from Git".into());
        }
        out.push(part);
    }
    if out.as_os_str().is_empty() {
        return Err("Invalid path from Git".into());
    }
    Ok(out)
}

fn join_rel(root: &Path, rel: &str) -> Result<PathBuf, String> {
    Ok(root.join(safe_rel(rel)?))
}

fn line_set(output: &str) -> Vec<String> {
    output
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect()
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut end = max;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n… (diff truncated)", &text[..end])
}

fn new_file_patch(rel: &str, source: &Path) -> (String, u32) {
    let Ok(bytes) = std::fs::read(source) else {
        return (String::new(), 0);
    };
    if bytes.len() > 512 * 1024 || bytes.iter().take(8192).any(|&b| b == 0) {
        return ("Binary file".to_string(), 0);
    }
    let Ok(content) = String::from_utf8(bytes) else {
        return ("Binary file".to_string(), 0);
    };
    let content = truncate_chars(&content, 160_000);
    let mut lines = 0u32;
    let mut body = String::new();
    for line in content.split_inclusive('\n') {
        let text = line.trim_end_matches('\n').trim_end_matches('\r');
        body.push('+');
        body.push_str(text);
        body.push('\n');
        lines += 1;
    }
    if !content.is_empty() && !content.ends_with('\n') && lines == 0 {
        lines = 1;
    }
    let header = format!(
        "diff --git a/{0} b/{0}\nnew file mode 100644\n--- /dev/null\n+++ b/{0}\n@@ -0,0 +1,{1} @@\n",
        rel, lines
    );
    (format!("{}{}", header, body), lines)
}

fn count_patch(patch: &str) -> (u32, u32) {
    if patch.trim() == "Binary file" {
        return (0, 0);
    }
    let mut additions = 0u32;
    let mut deletions = 0u32;
    for line in patch.lines() {
        if line.starts_with("+++") || line.starts_with("---") {
            continue;
        }
        if line.starts_with('+') {
            additions += 1;
        } else if line.starts_with('-') {
            deletions += 1;
        }
    }
    (additions, deletions)
}

fn review_inner(
    repo_path: &str,
    worktree_path: &str,
    branch_arg: Option<&str>,
) -> Result<Review, String> {
    let repo = repository_root(repo_path)
        .ok_or_else(|| "The project is not a Git repository".to_string())?;
    let worktree_raw = PathBuf::from(worktree_path.trim());
    let worktree = std::fs::canonicalize(&worktree_raw).map_err(|_| "Worktree folder not found".to_string())?;
    if !worktree.is_dir() {
        return Err("Worktree folder not found".into());
    }
    if worktree == repo {
        return Err("Choose an agent worktree, not the project folder".into());
    }
    if common_dir(&repo)? != common_dir(&worktree)? {
        return Err("That folder is not a worktree of this repository".into());
    }
    let branch = match branch_arg {
        Some(value) if !value.trim().is_empty() => clean_branch(&worktree, value)?,
        _ => current_branch(&worktree)?,
    };
    let checked_out = current_branch(&worktree)?;
    if branch != checked_out {
        return Err(format!("The worktree is on {checked_out}, not {branch}"));
    }
    let target_branch = current_branch(&repo)?;
    if target_branch == branch {
        return Err("The worktree is on the destination branch".into());
    }
    let base = git(
        &worktree,
        &["merge-base", target_branch.as_str(), branch.as_str()],
    )
    .map_err(|_| format!("{branch} has no common history with {target_branch}"))?;

    let changed_raw = git(
        &worktree,
        &[
            "-c",
            "core.quotePath=false",
            "diff",
            "--name-status",
            "--no-renames",
            base.as_str(),
        ],
    )
    .unwrap_or_default();
    let mut status_map: std::collections::BTreeMap<String, String> =
        std::collections::BTreeMap::new();
    for line in changed_raw.lines() {
        let Some((code, path)) = line.split_once('\t') else {
            continue;
        };
        let path = path.trim().to_string();
        if path.is_empty() {
            continue;
        }
        let status = if code.starts_with('A') {
            "added"
        } else if code.starts_with('D') {
            "deleted"
        } else {
            "modified"
        };
        status_map.insert(path, status.to_string());
    }
    let untracked_raw = git(
        &worktree,
        &["-c", "core.quotePath=false", "ls-files", "--others", "--exclude-standard"],
    )
    .unwrap_or_default();
    let untracked: Vec<String> = line_set(&untracked_raw);
    for path in &untracked {
        status_map.entry(path.clone()).or_insert_with(|| "added".to_string());
    }

    let committed_range = format!("{}..HEAD", base);
    let committed_raw = git(
        &worktree,
        &[
            "-c",
            "core.quotePath=false",
            "diff",
            "--name-only",
            "--no-renames",
            committed_range.as_str(),
        ],
    )
    .unwrap_or_default();
    let committed: std::collections::HashSet<String> = line_set(&committed_raw).into_iter().collect();
    let uncommitted_raw = git(
        &worktree,
        &[
            "-c",
            "core.quotePath=false",
            "diff",
            "--name-only",
            "--no-renames",
            "HEAD",
        ],
    )
    .unwrap_or_default();
    let mut uncommitted: std::collections::HashSet<String> =
        line_set(&uncommitted_raw).into_iter().collect();
    for path in &untracked {
        uncommitted.insert(path.clone());
    }
    let target_range = format!("{}..{}", base, target_branch);
    let target_raw = git(
        &repo,
        &[
            "-c",
            "core.quotePath=false",
            "diff",
            "--name-only",
            "--no-renames",
            target_range.as_str(),
        ],
    )
    .unwrap_or_default();
    let target_changed: std::collections::HashSet<String> = line_set(&target_raw).into_iter().collect();

    let mut files = Vec::new();
    let mut conflicts = Vec::new();
    for (path, status) in &status_map {
        let is_untracked = untracked.iter().any(|item| item == path);
        let patch = if is_untracked {
            let source = join_rel(&worktree, path)?;
            new_file_patch(path, &source).0
        } else {
            let args = vec![
                "-c".to_string(),
                "core.quotePath=false".to_string(),
                "diff".to_string(),
                "--no-color".to_string(),
                "--unified=3".to_string(),
                base.clone(),
                "--".to_string(),
                path.clone(),
            ];
            let text = git_owned(&worktree, &args).unwrap_or_default();
            truncate_chars(&text, 160_000)
        };
        let (mut additions, mut deletions) = count_patch(&patch);
        if is_untracked {
            let (_, lines) = new_file_patch(path, &join_rel(&worktree, path)?);
            additions = lines;
            deletions = 0;
        }
        let both = target_changed.contains(path);
        if both {
            conflicts.push(ReviewConflict {
                path: path.clone(),
                reason: format!("{target_branch} also changed this file since the worktree started"),
            });
        }
        files.push(ReviewFile {
            path: path.clone(),
            status: status.clone(),
            additions,
            deletions,
            committed: committed.contains(path),
            uncommitted: uncommitted.contains(path),
            conflict: both,
            target_changed: both,
            patch,
        });
    }

    let dirty: Vec<String> = porcelain_status(&repo)?
        .into_iter()
        .map(|(_, path)| path)
        .collect();

    Ok(Review {
        repo: crate::project::display_path(&repo),
        worktree: crate::project::display_path(&worktree),
        branch,
        target_branch,
        base,
        files,
        conflicts,
        target_dirty: dirty,
    })
}

fn path_risky(path: &str, selected: &[String]) -> bool {
    let clean = path.trim_end_matches('/');
    selected.iter().any(|item| {
        item.as_str() == clean
            || item.starts_with(&format!("{}/", clean))
            || clean.starts_with(&format!("{}/", item.as_str()))
    })
}

fn commit_with_fallback(repo: &Path, message: &str) -> Result<String, String> {
    let args = vec!["commit".to_string(), "-m".to_string(), message.to_string()];
    match git_owned(repo, &args) {
        Ok(text) => Ok(text),
        Err(err) => {
            let lower = err.to_lowercase();
            if lower.contains("who are you")
                || lower.contains("identity unknown")
                || lower.contains("auto-detect")
                || lower.contains("unable to auto")
            {
                let fallback = vec![
                    "-c".to_string(),
                    "user.name=Nexus Terminal".to_string(),
                    "-c".to_string(),
                    "user.email=nexus@localhost".to_string(),
                    "commit".to_string(),
                    "-m".to_string(),
                    message.to_string(),
                ];
                git_owned(repo, &fallback)
            } else {
                Err(err)
            }
        }
    }
}

/// Public entry for the review view.
pub fn review(repo_path: &str, worktree_path: &str, branch: Option<&str>) -> Result<Review, String> {
    review_inner(repo_path, worktree_path, branch)
}

/// Merges only the selected worktree files into the checked-out destination
/// branch with one commit. Returns a blocked result (not an error) when local
/// changes are at risk or selected files conflict with the destination branch,
/// so the interface can offer an explicit resolution.
pub fn merge_selected(
    repo_path: &str,
    worktree_path: &str,
    target: &str,
    selected: &[String],
    message: &str,
    overwrite_conflicts: bool,
    stash_local: bool,
) -> Result<MergeResult, String> {
    let review = review_inner(repo_path, worktree_path, None)?;
    let target_branch = if target.trim().is_empty() {
        review.target_branch.clone()
    } else {
        clean_branch(&PathBuf::from(repo_path), target)?
    };
    if target_branch != review.target_branch {
        return Err(format!(
            "The project repository is on {}; switch it to {target_branch} before merging",
            review.target_branch
        ));
    }
    let repo = PathBuf::from(&review.repo);
    let worktree = PathBuf::from(&review.worktree);
    let mut files: Vec<String> = Vec::new();
    for item in selected {
        let value = item.trim().replace('\\', "/");
        if value.is_empty() || files.contains(&value) {
            continue;
        }
        if !review.files.iter().any(|file| file.path == value) {
            return Err(format!("{value} is not changed in this worktree"));
        }
        files.push(value);
    }
    if files.is_empty() {
        return Err("Select at least one file to merge".into());
    }
    if message.trim().is_empty() {
        return Err("Enter a commit message for the merge".into());
    }
    if message.len() > 2000 {
        return Err("The merge message is too long".into());
    }

    let selected_conflicts: Vec<ReviewConflict> = review
        .conflicts
        .iter()
        .filter(|conflict| files.contains(&conflict.path))
        .cloned()
        .collect();

    let status = porcelain_status(&repo)?;
    let staged_any = status
        .iter()
        .any(|(code, _)| !code.starts_with(' ') && !code.starts_with('?'));
    let risky: Vec<String> = status
        .iter()
        .filter(|(code, path)| {
            staged_any && !code.starts_with(' ') && !code.starts_with('?') || path_risky(path, &files)
        })
        .map(|(_, path)| path.clone())
        .collect();

    let mut stashed = false;
    if !risky.is_empty() {
        if !stash_local {
            return Ok(MergeResult {
                status: "blocked".into(),
                reason: "local-changes".into(),
                branch: review.branch,
                target_branch,
                files,
                conflicts: selected_conflicts,
                local_changes: risky,
                stashed: false,
                commit: String::new(),
                message: "Local changes in the destination branch may be overwritten. Stash them or resolve them before merging.".into(),
            });
        }
        let stash_args = vec![
            "-c".to_string(),
            "core.quotePath=false".to_string(),
            "stash".to_string(),
            "push".to_string(),
            "--include-untracked".to_string(),
            "-m".to_string(),
            format!("Nexus review merge: local changes before merging {}", review.branch),
        ];
        git_owned(&repo, &stash_args)
            .map_err(|e| format!("Could not stash local changes: {e}"))?;
        stashed = true;
        let left = porcelain_status(&repo)?;
        if !left.is_empty() {
            return Err("Local changes are still present after stashing; merge stopped".into());
        }
    }
    if !selected_conflicts.is_empty() && !overwrite_conflicts {
        return Ok(MergeResult {
            status: "blocked".into(),
            reason: "conflicts".into(),
            branch: review.branch,
            target_branch,
            files,
            conflicts: selected_conflicts,
            local_changes: Vec::new(),
            stashed,
            commit: String::new(),
            message: "Selected files also changed on the destination branch. Confirm to merge the worktree versions over them.".into(),
        });
    }

    for path in &files {
        let file = review
            .files
            .iter()
            .find(|item| &item.path == path)
            .ok_or_else(|| format!("{path} is not changed in this worktree"))?;
        let dest = join_rel(&repo, path)?;
        if file.status == "deleted" {
            if dest.is_file() {
                std::fs::remove_file(&dest).map_err(|e| format!("Cannot remove {path}: {e}"))?;
            }
            continue;
        }
        let source = join_rel(&worktree, path)?;
        if !source.is_file() {
            return Err(format!("The worktree file is missing: {path}"));
        }
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::copy(&source, &dest).map_err(|e| format!("Cannot copy {path}: {e}"))?;
    }

    let mut add_args = vec!["add".to_string(), "-A".to_string(), "--".to_string()];
    add_args.extend(files.iter().cloned());
    git_owned(&repo, &add_args).map_err(|e| format!("Cannot stage the selected files: {e}"))?;
    let commit_args = vec!["commit".to_string(), "-m".to_string(), message.trim().to_string()];
    commit_with_fallback(&repo, &commit_args[2])?;
    let commit = git(&repo, &["rev-parse", "HEAD"]).unwrap_or_default();
    Ok(MergeResult {
        status: "merged".into(),
        reason: String::new(),
        branch: review.branch,
        target_branch,
        files,
        conflicts: selected_conflicts,
        local_changes: Vec::new(),
        stashed,
        commit,
        message: "Merged the selected changes into the destination branch.".into(),
    })
}

/// Removes a worktree, and optionally its branch, only when called after an
/// explicit confirmation. A dirty worktree is never forced.
pub fn remove_worktree(
    repo_path: &str,
    worktree_path: &str,
    branch: &str,
    delete_branch: bool,
) -> Result<String, String> {
    let repo = repository_root(repo_path)
        .ok_or_else(|| "The project is not a Git repository".to_string())?;
    let worktree = std::fs::canonicalize(worktree_path.trim())
        .map_err(|_| "Worktree folder not found".to_string())?;
    if worktree == repo {
        return Err("The project folder itself cannot be removed".into());
    }
    if common_dir(&repo)? != common_dir(&worktree)? {
        return Err("That folder is not a worktree of this repository".into());
    }
    let branch = clean_branch(&repo, branch)?;
    let wt_display = crate::project::display_path(&worktree);
    git(&repo, &["worktree", "remove", wt_display.as_str()])
        .map_err(|e| format!("Cannot remove the worktree: {e}"))?;
    let mut done = format!("Removed worktree {wt_display}");
    if delete_branch {
        let target = current_branch(&repo)?;
        if target == branch {
            return Err(format!(
                "Worktree removed, but {branch} is the checked-out branch and was kept"
            ));
        }
        git(&repo, &["branch", "-D", branch.as_str()])
            .map_err(|e| format!("Worktree removed, but the branch could not be deleted: {e}"))?;
        done.push_str(&format!(" and branch {branch}"));
    }
    Ok(done)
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

    #[test]
    fn review_lists_changes_and_merge_stops_for_local_changes_and_conflicts() {
        let dir = std::env::temp_dir().join(format!(
            "nexus review {}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let repo = dir.join("project");
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init"]).unwrap();
        git(&repo, &["config", "user.name", "Nexus"]).unwrap();
        git(&repo, &["config", "user.email", "test@example.org"]).unwrap();
        fs::write(repo.join("a.txt"), "one\n").unwrap();
        fs::write(repo.join("b.txt"), "keep\n").unwrap();
        git(&repo, &["add", "."]).unwrap();
        git(&repo, &["commit", "--no-gpg-sign", "-m", "Initial"]).unwrap();
        let repo_text = crate::project::display_path(&repo);
        let main_branch = current_branch(&repo).unwrap();
        let wt = ensure_worktree(&repo_text, "task-review").unwrap();
        let wt_path = PathBuf::from(&wt);
        let branch = git(&wt_path, &["symbolic-ref", "--short", "HEAD"]).unwrap();
        fs::write(wt_path.join("a.txt"), "one\nwork tree\n").unwrap();
        fs::write(wt_path.join("new.txt"), "brand new\n").unwrap();

        let rv = review(&repo_text, &wt, None).unwrap();
        assert_eq!(rv.branch, branch);
        assert_eq!(rv.target_branch, main_branch);
        assert!(rv.files.iter().any(|file| file.path == "a.txt"
            && file.status == "modified" && file.uncommitted && !file.conflict));
        assert!(rv.files.iter().any(|file| file.path == "new.txt"
            && file.status == "added" && file.uncommitted && file.patch.contains("+brand new")));
        assert!(rv.conflicts.is_empty());
        assert!(rv.target_dirty.is_empty());

        // A local edit on the destination branch must stop the merge first.
        fs::write(repo.join("a.txt"), "local edit\n").unwrap();
        let blocked = merge_selected(
            &repo_text,
            &wt,
            &main_branch,
            &["a.txt".to_string(), "new.txt".to_string()],
            "Merge task",
            false,
            false,
        )
        .unwrap();
        assert_eq!(blocked.status, "blocked");
        assert_eq!(blocked.reason, "local-changes");
        assert!(blocked.local_changes.iter().any(|path| path == "a.txt"));
        assert!(!repo.join("new.txt").exists());
        assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "local edit\n");

        // Stashing local changes safely completes the selected merge.
        let merged = merge_selected(
            &repo_text,
            &wt,
            &main_branch,
            &["a.txt".to_string(), "new.txt".to_string()],
            "Merge task",
            false,
            true,
        )
        .unwrap();
        assert_eq!(merged.status, "merged");
        assert!(merged.stashed);
        assert!(!merged.commit.is_empty());
        assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "one\nwork tree\n");
        assert_eq!(fs::read_to_string(repo.join("new.txt")).unwrap(), "brand new\n");
        assert!(wt_path.is_dir());
        let branch_ref = format!("refs/heads/{branch}");
        assert!(git(&repo, &["rev-parse", "--verify", branch_ref.as_str()]).is_ok());
        assert!(!git(&repo, &["stash", "list"]).unwrap().is_empty());

        // A destination branch that changed the same file conflicts and needs confirmation.
        fs::write(wt_path.join("a.txt"), "one\nwork tree v2\n").unwrap();
        let rv2 = review(&repo_text, &wt, None).unwrap();
        assert!(rv2.conflicts.iter().any(|conflict| conflict.path == "a.txt"));
        let cblocked = merge_selected(
            &repo_text,
            &wt,
            &main_branch,
            &["a.txt".to_string()],
            "Merge v2",
            false,
            false,
        )
        .unwrap();
        assert_eq!(cblocked.status, "blocked");
        assert_eq!(cblocked.reason, "conflicts");
        assert!(cblocked.conflicts.iter().any(|conflict| conflict.path == "a.txt"));
        assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "one\nwork tree\n");
        let cmerged = merge_selected(
            &repo_text,
            &wt,
            &main_branch,
            &["a.txt".to_string()],
            "Merge v2",
            true,
            false,
        )
        .unwrap();
        assert_eq!(cmerged.status, "merged");
        assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "one\nwork tree v2\n");

        // A dirty worktree is never removed; cleanup keeps or deletes the branch only when asked.
        assert!(remove_worktree(&repo_text, &wt, &branch, true).is_err());
        assert!(wt_path.is_dir());
        git(&wt_path, &["add", "."]).unwrap();
        git(&wt_path, &["commit", "--no-gpg-sign", "-m", "Worktree commit"]).unwrap();
        let removed = remove_worktree(&repo_text, &wt, &branch, false).unwrap();
        assert!(removed.contains("Removed worktree"));
        assert!(!wt_path.exists());
        let branch_ref2 = format!("refs/heads/{branch}");
        assert!(git(&repo, &["rev-parse", "--verify", branch_ref2.as_str()]).is_ok());

        let wt2 = ensure_worktree(&repo_text, "task-clean").unwrap();
        let branch2 = git(Path::new(&wt2), &["symbolic-ref", "--short", "HEAD"]).unwrap();
        let removed2 = remove_worktree(&repo_text, &wt2, &branch2, true).unwrap();
        assert!(removed2.contains(&branch2));
        assert!(!Path::new(&wt2).exists());
        let branch2_ref = format!("refs/heads/{branch2}");
        assert!(git(&repo, &["rev-parse", "--verify", branch2_ref.as_str()]).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
