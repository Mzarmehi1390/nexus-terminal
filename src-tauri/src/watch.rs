//! Event-driven file change tracking for the project folder and agent worktrees.
//!
//! The interface registers the folders it wants watched with `watch_set`. A
//! background watcher keeps a bounded text snapshot of every watched root and,
//! when a file appears, changes or disappears, emits `fs:changes` with the
//! before and after text. Attribution (agent worktree, manual save or unknown
//! origin) stays in the interface where the sessions and tasks are known.

use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const POLL_MS: u64 = 800;
const MAX_ROOTS: usize = 16;
const MAX_FILES: usize = 1500;
const MAX_FILE_BYTES: u64 = 512 * 1024;
const MAX_TOTAL_BYTES: usize = 12 * 1024 * 1024;
const MAX_DEPTH: usize = 14;
const MAX_CHANGES_PER_BATCH: usize = 25;
const MAX_BATCH_BYTES: usize = 1024 * 1024;
const SKIP_DIRS: [&str; 15] = [
    ".git",
    ".nexus-terminal",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    "vendor",
    "coverage",
    "out",
    ".cache",
    ".venv",
    "venv",
    "__pycache__",
];

#[derive(Clone)]
struct FileState {
    mtime_ms: u64,
    size: u64,
    content: String,
}

#[derive(Clone)]
pub struct Change {
    pub rel: String,
    pub kind: &'static str,
    pub before: Option<String>,
    pub after: Option<String>,
}

#[derive(Clone)]
struct RootEntry {
    key: String,
    display: String,
    path: PathBuf,
    snapshot: BTreeMap<String, FileState>,
}

pub struct Watcher {
    roots: Mutex<Vec<RootEntry>>,
}

impl Watcher {
    pub fn new() -> Self {
        Self {
            roots: Mutex::new(Vec::new()),
        }
    }

    /// Replaces the watched roots. A root that was not watched before starts
    /// from its current contents, so opening a project never replays old edits.
    pub fn set_roots(&self, inputs: Vec<String>) -> Vec<String> {
        let mut wanted: Vec<(String, PathBuf, String)> = Vec::new();
        for raw in inputs {
            let trimmed = raw.trim().trim_matches('"');
            if trimmed.is_empty() {
                continue;
            }
            let Ok(canon) = fs::canonicalize(trimmed) else {
                continue;
            };
            if !canon.is_dir() {
                continue;
            }
            let display = crate::project::display_path(&canon);
            let key = path_key(&display);
            if key.is_empty() || wanted.iter().any(|(existing, _, _)| *existing == key) {
                continue;
            }
            wanted.push((key, canon, display));
            if wanted.len() >= MAX_ROOTS {
                break;
            }
        }
        let mut roots = self.roots.lock().unwrap();
        let mut next = Vec::new();
        for (key, canon, display) in wanted {
            if let Some(existing) = roots.iter().find(|entry| entry.key == key) {
                let mut copy = existing.clone();
                copy.path = canon;
                copy.display = display;
                next.push(copy);
            } else {
                let snapshot = scan_root(&canon, &BTreeMap::new());
                next.push(RootEntry {
                    key,
                    display,
                    path: canon,
                    snapshot,
                });
            }
        }
        *roots = next;
        roots.iter().map(|entry| entry.display.clone()).collect()
    }

    /// Compares every watched root against its previous snapshot.
    pub fn poll(&self) -> Vec<(String, Vec<Change>)> {
        let mut roots = self.roots.lock().unwrap();
        let mut events = Vec::new();
        for entry in roots.iter_mut() {
            if !entry.path.is_dir() {
                continue;
            }
            let next = scan_root(&entry.path, &entry.snapshot);
            let changes = diff_snapshots(&entry.snapshot, &next);
            entry.snapshot = next;
            if !changes.is_empty() {
                events.push((entry.display.clone(), changes));
            }
        }
        events
    }
}

fn path_key(path: &str) -> String {
    let slash = path.replace('\\', "/");
    let trimmed = slash.trim_end_matches('/');
    if cfg!(windows) || path.contains('\\') {
        trimmed.to_lowercase()
    } else {
        trimmed.to_string()
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

struct ScanBudget {
    total: usize,
    count: usize,
}

fn scan_root(root: &Path, previous: &BTreeMap<String, FileState>) -> BTreeMap<String, FileState> {
    let mut out = BTreeMap::new();
    let mut budget = ScanBudget { total: 0, count: 0 };
    walk(root, root, 0, previous, &mut out, &mut budget);
    out
}

fn walk(
    root: &Path,
    dir: &Path,
    depth: usize,
    previous: &BTreeMap<String, FileState>,
    out: &mut BTreeMap<String, FileState>,
    budget: &mut ScanBudget,
) {
    if depth > MAX_DEPTH || budget.count >= MAX_FILES {
        return;
    }
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = read.filter_map(Result::ok).collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if budget.count >= MAX_FILES {
            break;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            if SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            walk(root, &entry.path(), depth + 1, previous, out, budget);
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let path = entry.path();
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        let rel = relative
            .components()
            .map(|part| part.as_os_str().to_string_lossy().to_string())
            .collect::<Vec<_>>()
            .join("/");
        if rel.is_empty() {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let size = meta.len();
        if size > MAX_FILE_BYTES {
            continue;
        }
        let modified = mtime_ms(&meta);
        if let Some(prev) = previous.get(&rel) {
            if prev.size == size && prev.mtime_ms == modified {
                let len = prev.content.len();
                if budget.total + len <= MAX_TOTAL_BYTES {
                    budget.total += len;
                    budget.count += 1;
                    out.insert(rel, prev.clone());
                    continue;
                }
            }
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        if bytes.len() as u64 > MAX_FILE_BYTES {
            continue;
        }
        if bytes.iter().take(8192).any(|&b| b == 0) {
            continue;
        }
        let Ok(content) = String::from_utf8(bytes) else {
            continue;
        };
        if budget.total + content.len() > MAX_TOTAL_BYTES {
            continue;
        }
        budget.total += content.len();
        budget.count += 1;
        out.insert(
            rel,
            FileState {
                mtime_ms: modified,
                size,
                content,
            },
        );
    }
}

fn diff_snapshots(
    old: &BTreeMap<String, FileState>,
    new: &BTreeMap<String, FileState>,
) -> Vec<Change> {
    let mut out = Vec::new();
    for (rel, state) in new {
        match old.get(rel) {
            None => out.push(Change {
                rel: rel.clone(),
                kind: "created",
                before: None,
                after: Some(state.content.clone()),
            }),
            Some(prev) => {
                if prev.content != state.content {
                    out.push(Change {
                        rel: rel.clone(),
                        kind: "modified",
                        before: Some(prev.content.clone()),
                        after: Some(state.content.clone()),
                    });
                }
            }
        }
    }
    for (rel, state) in old {
        if !new.contains_key(rel) {
            out.push(Change {
                rel: rel.clone(),
                kind: "deleted",
                before: Some(state.content.clone()),
                after: None,
            });
        }
    }
    out.sort_by(|a, b| a.rel.cmp(&b.rel));
    out
}

fn join_display(root: &str, rel: &str) -> String {
    let sep = if root.contains('\\') { "\\" } else { "/" };
    let base = root.trim_end_matches(|c| c == '\\' || c == '/');
    format!("{}{}{}", base, sep, rel.replace('/', sep))
}

fn emit_batch(app: &AppHandle, root: &str, at: u64, changes: Vec<Value>) {
    let _ = app.emit(
        "fs:changes",
        json!({ "root": root, "at": at, "changes": changes }),
    );
}

fn emit_changes(app: &AppHandle, root: &str, changes: Vec<Change>) {
    let at = now_ms();
    let mut batch: Vec<Value> = Vec::new();
    let mut bytes = 0usize;
    for change in changes {
        let before = change.before.unwrap_or_default();
        let after = change.after.unwrap_or_default();
        let size = before.len() + after.len();
        if !batch.is_empty()
            && (batch.len() >= MAX_CHANGES_PER_BATCH || bytes + size > MAX_BATCH_BYTES)
        {
            emit_batch(app, root, at, std::mem::take(&mut batch));
            bytes = 0;
        }
        bytes += size;
        let path = join_display(root, &change.rel);
        batch.push(json!({
            "root": root,
            "rel": change.rel,
            "path": path,
            "kind": change.kind,
            "at": at,
            "before": before,
            "after": after,
        }));
    }
    if !batch.is_empty() {
        emit_batch(app, root, at, batch);
    }
}

#[tauri::command]
pub fn watch_set(watcher: tauri::State<'_, Watcher>, roots: Vec<String>) -> Vec<String> {
    watcher.set_roots(roots)
}

/// Scans the watched roots and emits `fs:changes` for every batch of changes.
pub fn spawn_watcher(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(POLL_MS));
        let batches = {
            let watcher = app.state::<Watcher>();
            watcher.poll()
        };
        for (root, changes) in batches {
            emit_changes(&app, &root, changes);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "nexus watch {}-{}-{}",
            name,
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn snapshots_report_created_modified_and_deleted_files() {
        let dir = temp_dir("snapshots");
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::create_dir_all(dir.join("node_modules")).unwrap();
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::write(dir.join("src").join("main.js"), "one").unwrap();
        fs::write(dir.join("node_modules").join("skip.js"), "skip").unwrap();
        fs::write(dir.join(".git").join("config"), "ignored").unwrap();
        fs::write(dir.join("binary.dat"), [0u8, 1, 2, 3]).unwrap();

        let first = scan_root(&dir, &BTreeMap::new());
        assert!(first.contains_key("src/main.js"));
        assert!(!first.contains_key("node_modules/skip.js"));
        assert!(!first.contains_key(".git/config"));
        assert!(!first.contains_key("binary.dat"));
        assert!(diff_snapshots(&first, &first).is_empty());

        fs::write(dir.join("src").join("main.js"), "two!").unwrap();
        let second = scan_root(&dir, &first);
        let changes = diff_snapshots(&first, &second);
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].rel, "src/main.js");
        assert_eq!(changes[0].kind, "modified");
        assert_eq!(changes[0].before.as_deref(), Some("one"));
        assert_eq!(changes[0].after.as_deref(), Some("two!"));

        fs::write(dir.join("src").join("new.js"), "new").unwrap();
        fs::remove_file(dir.join("src").join("main.js")).unwrap();
        let third = scan_root(&dir, &second);
        let changes = diff_snapshots(&second, &third);
        assert_eq!(changes.len(), 2);
        assert!(changes
            .iter()
            .any(|change| change.rel == "src/new.js" && change.kind == "created"));
        assert!(changes
            .iter()
            .any(|change| change.rel == "src/main.js" && change.kind == "deleted"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn watcher_takes_a_baseline_and_polls_only_new_changes() {
        let dir = temp_dir("poll");
        fs::write(dir.join("a.txt"), "one").unwrap();
        let watcher = Watcher::new();
        let watched = watcher.set_roots(vec![dir.to_string_lossy().to_string()]);
        assert_eq!(watched.len(), 1);
        assert!(watcher.poll().is_empty());

        fs::write(dir.join("a.txt"), "changed!").unwrap();
        let polled = watcher.poll();
        assert_eq!(polled.len(), 1);
        assert_eq!(polled[0].0, watched[0]);
        assert_eq!(polled[0].1.len(), 1);
        assert_eq!(polled[0].1[0].kind, "modified");
        assert_eq!(polled[0].1[0].after.as_deref(), Some("changed!"));
        assert!(watcher.poll().is_empty());

        watcher.set_roots(Vec::new());
        assert!(watcher.poll().is_empty());
        fs::remove_dir_all(dir).unwrap();
    }
}
