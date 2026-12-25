//! Opening a project folder for the task workspace. The native folder picker is
//! Windows-only (the app's build target); elsewhere the path field still works.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Serialize)]
pub struct ProjectInfo {
    pub path: String,
    pub name: String,
    pub is_git: bool,
    pub git_root: Option<String>,
}

pub fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
}

fn clean(path: PathBuf) -> PathBuf {
    std::fs::canonicalize(&path).unwrap_or(path)
}

/// Keep a subfolder distinct from its repository root, including in the board key.
pub fn inspect(folder: &str) -> Result<ProjectInfo, String> {
    let raw = folder.trim().trim_matches('"');
    if raw.is_empty() {
        return Err("Choose a project folder first.".into());
    }
    let selected = PathBuf::from(raw);
    if !selected.is_dir() {
        return Err(format!("Project folder not found: {raw}"));
    }
    let selected = std::fs::canonicalize(selected).map_err(|e| e.to_string())?;
    let selected_text = display_path(&selected);

    let root = crate::git::repository_root(&selected_text);
    if root.is_none() && selected.ancestors().any(|p| p.join(".git").exists()) {
        return Err("Cannot verify this Git project. Check Git and the folder permissions.".into());
    }
    let project = selected;
    let name = project
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| display_path(&project));
    let path = display_path(&project);

    Ok(ProjectInfo {
        git_root: root.as_deref().map(display_path),
        is_git: root.is_some(),
        name,
        path,
    })
}

#[tauri::command]
pub async fn project_inspect(folder: String) -> Result<ProjectInfo, String> {
    tauri::async_runtime::spawn_blocking(move || inspect(&folder))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn project_pick_folder() -> Option<String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(|| {
            rfd::FileDialog::new()
                .set_title("Choose project folder")
                .pick_folder()
                .map(|p| display_path(&clean(p)))
        })
        .await
        .ok()
        .flatten()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

const SKIP_DIRS: [&str; 15] = [
    "node_modules", "target", "dist", "build", ".next", ".nuxt", "vendor", "coverage",
    "out", ".cache", ".venv", "venv", "__pycache__", ".idea", ".vscode",
];

fn collect_files(root: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
    if depth > 8 || out.len() >= 400 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.filter_map(Result::ok).collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if out.len() >= 400 {
            break;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".git" || name == ".nexus-terminal" || SKIP_DIRS.contains(&name.as_str()) {
            continue;
        }
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            collect_files(root, &path, depth + 1, out);
        } else if kind.is_file() {
            if let Ok(relative) = path.strip_prefix(root) {
                let parts: Vec<String> = relative
                    .components()
                    .map(|part| part.as_os_str().to_string_lossy().to_string())
                    .collect();
                out.push(parts.join("/"));
            }
        }
    }
}

/// A bounded list of project paths, used only as context for the planning agent.
pub fn list_files(root: &str) -> Result<Vec<String>, String> {
    let path = PathBuf::from(root.trim());
    if !path.is_dir() {
        return Err("Project folder not found".into());
    }
    let path = fs::canonicalize(path).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    collect_files(&path, &path, 0, &mut out);
    out.sort();
    Ok(out)
}

fn valid_plan_id(id: &str) -> bool {
    (6..=64).contains(&id.len())
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn plans_dir(root: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(root.trim());
    if !path.is_dir() {
        return Err("Project folder not found".into());
    }
    let path = fs::canonicalize(path).map_err(|e| e.to_string())?;
    Ok(path.join(".nexus-terminal").join("plans"))
}

/// Gives the planning agent a private JSON file inside the project, where its
/// editor can write without leaving the workspace. It is removed after reading.
pub fn planner_prepare(root: &str, id: &str) -> Result<String, String> {
    if !valid_plan_id(id) {
        return Err("Invalid plan id".into());
    }
    let dir = plans_dir(root)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{id}.json"));
    if path.exists() {
        fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(display_path(&path))
}

pub fn planner_cleanup(root: &str, id: &str) -> Result<(), String> {
    if !valid_plan_id(id) {
        return Err("Invalid plan id".into());
    }
    let dir = plans_dir(root)?;
    let path = dir.join(format!("{id}.json"));
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    let _ = fs::remove_dir(&dir);
    if let Some(parent) = dir.parent() {
        let _ = fs::remove_dir(parent);
    }
    Ok(())
}

#[tauri::command]
pub async fn project_files(root: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || list_files(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn planner_prepare_file(root: String, id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || planner_prepare(&root, &id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn planner_cleanup_file(root: String, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || planner_cleanup(&root, &id))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn planner_file_is_inside_project_and_cleaned_up() {
        let dir = std::env::temp_dir().join(format!("nexus plan {}-{}",
            std::process::id(), std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(dir.join("src").join("main.js"), "x").unwrap();
        fs::write(dir.join(".git"), "gitdir: ignored").unwrap();
        let files = list_files(dir.to_str().unwrap()).unwrap();
        assert_eq!(files, vec!["src/main.js".to_string()]);
        let path = planner_prepare(dir.to_str().unwrap(), "plan-123456").unwrap();
        assert!(path.replace('\\', "/").ends_with("/.nexus-terminal/plans/plan-123456.json"));
        fs::write(&path, "{}").unwrap();
        planner_cleanup(dir.to_str().unwrap(), "plan-123456").unwrap();
        assert!(!Path::new(&path).exists());
        assert!(!dir.join(".nexus-terminal").exists());
        assert!(planner_prepare(dir.to_str().unwrap(), "../bad").is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
