//! Plain-text file reading and writing for the built-in editor.
//!
//! Files are read in UTF-8-safe chunks so large files can be loaded
//! progressively, folders are listed page by page, and project-wide search and
//! replace walk only source folders with bounded work.

use serde::Serialize;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_BYTES: u64 = 2 * 1024 * 1024;
const CHUNK_MIN: usize = 1024;
const CHUNK_MAX: usize = 1024 * 1024;
const CHUNK_DEFAULT: usize = 256 * 1024;
const TREE_PAGE_DEFAULT: usize = 200;
const TREE_PAGE_MAX: usize = 1000;
const INDEX_LIMIT_DEFAULT: usize = 5000;
const INDEX_LIMIT_MAX: usize = 20000;
const SEARCH_MAX: usize = 800;
const SEARCH_MAX_BYTES: u64 = 2 * 1024 * 1024;
const SEARCH_MAX_FILES: usize = 6000;
const REPLACE_MAX: usize = 20000;

const EXCLUDED: [&str; 2] = [".git", ".nexus-terminal"];
const SKIP_DIRS: [&str; 14] = [
    ".git",
    ".nexus-terminal",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".venv",
    "venv",
    "__pycache__",
    "coverage",
    "out",
    ".cache",
];

#[derive(Serialize)]
pub struct FileContent {
    pub content: String,
    pub size: u64,
}

pub fn read(path: &str) -> Result<FileContent, String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("Invalid path".into());
    }
    let meta = std::fs::metadata(path).map_err(|_| "File not found".to_string())?;
    if !meta.is_file() {
        return Err("Not a file".into());
    }
    if meta.len() > MAX_BYTES {
        return Err("File is larger than 2 MB".into());
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let content = String::from_utf8(bytes).map_err(|_| "File is not UTF-8 plain text".to_string())?;
    Ok(FileContent {
        content,
        size: meta.len(),
    })
}

pub fn write(path: &str, text: &str) -> Result<(), String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("Invalid path".into());
    }
    std::fs::write(path, text.as_bytes()).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct SavedFile {
    pub size: u64,
    pub mtime_ms: u64,
}

#[derive(Serialize)]
pub struct FileStat {
    pub exists: bool,
    pub is_file: bool,
    pub size: u64,
    pub mtime_ms: u64,
}

#[derive(Serialize)]
pub struct FileChunk {
    pub content: String,
    pub offset: u64,
    pub next_offset: u64,
    pub total: u64,
    pub eof: bool,
    pub mtime_ms: u64,
    pub binary: bool,
}

#[derive(Clone, Serialize)]
pub struct TreeEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

#[derive(Serialize)]
pub struct TreePage {
    pub path: String,
    pub entries: Vec<TreeEntry>,
    pub offset: usize,
    pub next_offset: usize,
    pub total: usize,
    pub eof: bool,
}

#[derive(Serialize)]
pub struct FileIndex {
    pub files: Vec<String>,
    pub truncated: bool,
}

#[derive(Serialize)]
pub struct SearchMatch {
    pub path: String,
    pub rel: String,
    pub line: u32,
    pub column: u32,
    pub length: u32,
    pub preview: String,
    pub preview_column: u32,
}

#[derive(Serialize)]
pub struct SearchResult {
    pub matches: Vec<SearchMatch>,
    pub truncated: bool,
    pub files_scanned: u32,
}

#[derive(Serialize)]
pub struct ReplaceResult {
    pub files_changed: Vec<String>,
    pub replacements: u32,
    pub truncated: bool,
}

fn clean(raw: &str) -> Result<PathBuf, String> {
    let value = raw.trim().trim_matches('"');
    if value.is_empty() {
        return Err("Invalid path".into());
    }
    Ok(PathBuf::from(value))
}

fn display(path: &Path) -> String {
    crate::project::display_path(path)
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn join_rel(root: &Path, rel: &str) -> PathBuf {
    let mut path = root.to_path_buf();
    for part in rel.split('/') {
        if !part.is_empty() {
            path.push(part);
        }
    }
    path
}

pub fn stat(path: &str) -> Result<FileStat, String> {
    let path = clean(path)?;
    match fs::metadata(&path) {
        Ok(meta) => Ok(FileStat {
            exists: true,
            is_file: meta.is_file(),
            size: meta.len(),
            mtime_ms: mtime_ms(&meta),
        }),
        Err(_) => Ok(FileStat {
            exists: false,
            is_file: false,
            size: 0,
            mtime_ms: 0,
        }),
    }
}

fn decode_chunk(bytes: &[u8], at_eof: bool) -> (String, usize) {
    if at_eof {
        return (String::from_utf8_lossy(bytes).into_owned(), bytes.len());
    }
    // Trim a trailing incomplete multi-byte UTF-8 sequence so the next chunk
    // starts at a character boundary.
    for cut in 0..4usize.min(bytes.len()) {
        let end = bytes.len() - cut;
        if let Ok(text) = std::str::from_utf8(&bytes[..end]) {
            return (text.to_string(), end);
        }
    }
    match std::str::from_utf8(bytes) {
        Ok(_) => (String::from_utf8_lossy(bytes).into_owned(), bytes.len()),
        Err(err) => {
            let valid = err.valid_up_to();
            if err.error_len().is_none() && valid > 0 {
                (String::from_utf8_lossy(&bytes[..valid]).into_owned(), valid)
            } else {
                (String::from_utf8_lossy(bytes).into_owned(), bytes.len())
            }
        }
    }
}

pub fn read_chunk(path: &str, offset: u64, limit: Option<u32>) -> Result<FileChunk, String> {
    let path = clean(path)?;
    let meta = fs::metadata(&path).map_err(|_| "File not found".to_string())?;
    if !meta.is_file() {
        return Err("Not a file".into());
    }
    let total = meta.len();
    let modified = mtime_ms(&meta);
    let start = offset.min(total);
    let wanted = limit.map(|v| v as usize).unwrap_or(CHUNK_DEFAULT);
    let cap = wanted.clamp(CHUNK_MIN, CHUNK_MAX);

    let mut file = File::open(&path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let remaining = total.saturating_sub(start);
    let mut bytes = Vec::with_capacity(remaining.min(cap as u64) as usize);
    let mut handle = file.take(cap as u64);
    handle.read_to_end(&mut bytes).map_err(|e| e.to_string())?;

    if start == 0 && bytes.iter().take(8192).any(|&b| b == 0) {
        let preview_len = bytes.len().min(8192);
        let content = String::from_utf8_lossy(&bytes[..preview_len]).into_owned();
        return Ok(FileChunk {
            content,
            offset: start,
            next_offset: total,
            total,
            eof: true,
            mtime_ms: modified,
            binary: true,
        });
    }

    let at_eof = start.saturating_add(bytes.len() as u64) >= total;
    let (content, consumed) = decode_chunk(&bytes, at_eof);
    let next_offset = start.saturating_add(consumed as u64);
    let eof = at_eof || next_offset >= total;
    Ok(FileChunk {
        content,
        offset: start,
        next_offset,
        total,
        eof,
        mtime_ms: modified,
        binary: false,
    })
}

pub fn write_saved(path: &str, text: &str) -> Result<SavedFile, String> {
    write(path, text)?;
    let path = clean(path)?;
    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    Ok(SavedFile {
        size: meta.len(),
        mtime_ms: mtime_ms(&meta),
    })
}

pub fn list_dir(path: &str, offset: usize, limit: Option<u32>) -> Result<TreePage, String> {
    let dir = clean(path)?;
    let meta = fs::metadata(&dir).map_err(|_| "Folder not found".to_string())?;
    if !meta.is_dir() {
        return Err("Not a folder".into());
    }
    let mut entries: Vec<TreeEntry> = Vec::new();
    let read = fs::read_dir(&dir).map_err(|e| e.to_string())?;
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if EXCLUDED.contains(&name.as_str()) {
            continue;
        }
        let entry_path = entry.path();
        let is_dir =
            entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) || entry_path.is_dir();
        entries.push(TreeEntry {
            name,
            path: display(&entry_path),
            is_dir,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    let total = entries.len();
    let page = limit
        .map(|v| v as usize)
        .unwrap_or(TREE_PAGE_DEFAULT)
        .clamp(1, TREE_PAGE_MAX);
    let start = offset.min(total);
    let end = start.saturating_add(page).min(total);
    let slice = entries[start..end].to_vec();
    let next = end;
    Ok(TreePage {
        path: display(&dir),
        entries: slice,
        offset: start,
        next_offset: next,
        total,
        eof: next >= total,
    })
}

fn walk_files(
    dir: &Path,
    rel: &str,
    depth: usize,
    limit: usize,
    out: &mut Vec<String>,
    truncated: &mut bool,
) {
    if out.len() >= limit {
        *truncated = true;
        return;
    }
    if depth > 16 {
        return;
    }
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    let mut items: Vec<(String, PathBuf, bool)> = Vec::new();
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if EXCLUDED.contains(&name.as_str()) {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let is_dir = kind.is_dir();
        if is_dir && SKIP_DIRS.contains(&name.as_str()) {
            continue;
        }
        items.push((name, entry.path(), is_dir));
    }
    items.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    for (name, path, is_dir) in items {
        if out.len() >= limit {
            *truncated = true;
            return;
        }
        let child_rel = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        if is_dir {
            walk_files(&path, &child_rel, depth + 1, limit, out, truncated);
        } else {
            out.push(child_rel);
        }
    }
}

pub fn file_index(root: &str, limit: Option<u32>) -> Result<FileIndex, String> {
    let root_path = clean(root)?;
    let meta = fs::metadata(&root_path).map_err(|_| "Folder not found".to_string())?;
    if !meta.is_dir() {
        return Err("Not a folder".into());
    }
    let cap = limit
        .map(|v| v as usize)
        .unwrap_or(INDEX_LIMIT_DEFAULT)
        .clamp(1, INDEX_LIMIT_MAX);
    let mut files = Vec::new();
    let mut truncated = false;
    walk_files(&root_path, "", 0, cap, &mut files, &mut truncated);
    files.sort();
    Ok(FileIndex { files, truncated })
}

#[derive(Clone, Copy)]
struct MatchOpts {
    sensitive: bool,
    word: bool,
}

fn chars_equal(a: char, b: char, sensitive: bool) -> bool {
    if sensitive {
        a == b
    } else {
        a.to_lowercase().eq(b.to_lowercase())
    }
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn find_matches_chars(chars: &[char], needle: &[char], opts: MatchOpts) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    if needle.is_empty() || needle.len() > chars.len() {
        return out;
    }
    let mut i = 0usize;
    while i + needle.len() <= chars.len() {
        let mut ok = true;
        for (j, want) in needle.iter().enumerate() {
            if !chars_equal(chars[i + j], *want, opts.sensitive) {
                ok = false;
                break;
            }
        }
        if ok && opts.word {
            if i > 0 && is_word(chars[i - 1]) {
                ok = false;
            }
            if i + needle.len() < chars.len() && is_word(chars[i + needle.len()]) {
                ok = false;
            }
        }
        if ok {
            out.push((i, needle.len()));
            i += needle.len();
        } else {
            i += 1;
        }
    }
    out
}

fn utf16_len(chars: &[char]) -> usize {
    chars.iter().map(|c| c.len_utf16()).sum()
}

fn make_preview(chars: &[char], start: usize, len: usize) -> (String, usize, usize) {
    let match_len = utf16_len(&chars[start..start + len]);
    if chars.len() <= 400 {
        let col = utf16_len(&chars[..start]);
        return (chars.iter().collect(), col, match_len);
    }
    let from = start.saturating_sub(100);
    let to = start.saturating_add(len).saturating_add(200).min(chars.len());
    let prefix = if from > 0 { "\u{2026}" } else { "" };
    let mut preview = String::from(prefix);
    let col = utf16_len(&chars[from..start]) + prefix.chars().map(|c| c.len_utf16()).sum::<usize>();
    for ch in &chars[from..to] {
        preview.push(*ch);
    }
    if to < chars.len() {
        preview.push('\u{2026}');
    }
    (preview, col, match_len)
}

pub fn search(
    root: &str,
    query: &str,
    sensitive: bool,
    word: bool,
    limit: Option<u32>,
) -> Result<SearchResult, String> {
    if query.is_empty() {
        return Err("Enter text to find.".into());
    }
    let root_path = clean(root)?;
    let meta = fs::metadata(&root_path).map_err(|_| "Folder not found".to_string())?;
    if !meta.is_dir() {
        return Err("Not a folder".into());
    }
    let max_results = limit
        .map(|v| v as usize)
        .unwrap_or(SEARCH_MAX)
        .clamp(1, 5000);
    let opts = MatchOpts { sensitive, word };
    let needle: Vec<char> = query.chars().collect();
    let mut files = Vec::new();
    let mut files_truncated = false;
    walk_files(&root_path, "", 0, SEARCH_MAX_FILES, &mut files, &mut files_truncated);
    files.sort();

    let mut matches: Vec<SearchMatch> = Vec::new();
    let mut truncated = files_truncated;
    let mut files_scanned = 0u32;

    'search: for rel in &files {
        if matches.len() >= max_results {
            truncated = true;
            break;
        }
        let full = join_rel(&root_path, rel);
        let Ok(meta) = fs::metadata(&full) else {
            continue;
        };
        if !meta.is_file() || meta.len() > SEARCH_MAX_BYTES {
            continue;
        }
        let Ok(bytes) = fs::read(&full) else {
            continue;
        };
        if bytes.iter().take(8192).any(|&b| b == 0) {
            continue;
        }
        files_scanned = files_scanned.saturating_add(1);
        let text = String::from_utf8_lossy(&bytes);
        for (idx, line) in text.lines().enumerate() {
            if line.is_empty() {
                continue;
            }
            let chars: Vec<char> = line.chars().collect();
            let found = find_matches_chars(&chars, &needle, opts);
            if found.is_empty() {
                continue;
            }
            for (start, len) in found {
                let column = utf16_len(&chars[..start]);
                let (preview, preview_column, match_len) = make_preview(&chars, start, len);
                matches.push(SearchMatch {
                    path: display(&full),
                    rel: rel.clone(),
                    line: (idx + 1) as u32,
                    column: column as u32,
                    length: match_len as u32,
                    preview,
                    preview_column: preview_column as u32,
                });
                if matches.len() >= max_results {
                    truncated = true;
                    break 'search;
                }
            }
        }
    }

    Ok(SearchResult {
        matches,
        truncated,
        files_scanned,
    })
}

fn replace_in_text(
    text: &str,
    needle: &[char],
    replacement: &str,
    opts: MatchOpts,
    cap: usize,
) -> (String, usize, bool) {
    let mut out = String::with_capacity(text.len());
    let mut count = 0usize;
    let mut hit_cap = false;
    for chunk in text.split_inclusive('\n') {
        if hit_cap {
            out.push_str(chunk);
            continue;
        }
        let (line, ending) = if let Some(stripped) = chunk.strip_suffix("\r\n") {
            (stripped, "\r\n")
        } else if let Some(stripped) = chunk.strip_suffix('\n') {
            (stripped, "\n")
        } else {
            (chunk, "")
        };
        let chars: Vec<char> = line.chars().collect();
        let matches = find_matches_chars(&chars, needle, opts);
        if matches.is_empty() {
            out.push_str(chunk);
            continue;
        }
        let mut last = 0usize;
        for (start, len) in matches {
            if count >= cap {
                hit_cap = true;
                break;
            }
            for ch in &chars[last..start] {
                out.push(*ch);
            }
            out.push_str(replacement);
            last = start + len;
            count += 1;
        }
        for ch in &chars[last..] {
            out.push(*ch);
        }
        out.push_str(ending);
    }
    (out, count, hit_cap)
}

pub fn replace(
    root: &str,
    query: &str,
    replacement: &str,
    sensitive: bool,
    word: bool,
) -> Result<ReplaceResult, String> {
    if query.is_empty() {
        return Err("Enter text to find.".into());
    }
    let root_path = clean(root)?;
    let meta = fs::metadata(&root_path).map_err(|_| "Folder not found".to_string())?;
    if !meta.is_dir() {
        return Err("Not a folder".into());
    }
    let opts = MatchOpts { sensitive, word };
    let needle: Vec<char> = query.chars().collect();
    let mut files = Vec::new();
    let mut files_truncated = false;
    walk_files(&root_path, "", 0, SEARCH_MAX_FILES, &mut files, &mut files_truncated);
    files.sort();

    let mut files_changed = Vec::new();
    let mut total = 0usize;
    let mut truncated = files_truncated;

    for rel in &files {
        if total >= REPLACE_MAX {
            truncated = true;
            break;
        }
        let full = join_rel(&root_path, rel);
        let Ok(meta) = fs::metadata(&full) else {
            continue;
        };
        if !meta.is_file() || meta.len() > SEARCH_MAX_BYTES {
            continue;
        }
        let Ok(bytes) = fs::read(&full) else {
            continue;
        };
        if bytes.iter().take(8192).any(|&b| b == 0) {
            continue;
        }
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        let (updated, count, hit_cap) =
            replace_in_text(text, &needle, replacement, opts, REPLACE_MAX.saturating_sub(total));
        if count == 0 {
            continue;
        }
        fs::write(&full, updated.as_bytes()).map_err(|e| e.to_string())?;
        total += count;
        files_changed.push(display(&full));
        if hit_cap {
            truncated = true;
            break;
        }
    }

    Ok(ReplaceResult {
        files_changed,
        replacements: total as u32,
        truncated,
    })
}

#[tauri::command]
pub async fn editor_stat(path: String) -> Result<FileStat, String> {
    tauri::async_runtime::spawn_blocking(move || stat(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn editor_read_file(
    path: String,
    offset: Option<u64>,
    limit: Option<u32>,
) -> Result<FileChunk, String> {
    tauri::async_runtime::spawn_blocking(move || read_chunk(&path, offset.unwrap_or(0), limit))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn editor_write_file(path: String, text: String) -> Result<SavedFile, String> {
    tauri::async_runtime::spawn_blocking(move || write_saved(&path, &text))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn editor_list_dir(
    path: String,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<TreePage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        list_dir(&path, offset.unwrap_or(0) as usize, limit)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn editor_file_index(root: String, limit: Option<u32>) -> Result<FileIndex, String> {
    tauri::async_runtime::spawn_blocking(move || file_index(&root, limit))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn editor_search(
    root: String,
    query: String,
    sensitive: bool,
    word: bool,
    limit: Option<u32>,
) -> Result<SearchResult, String> {
    tauri::async_runtime::spawn_blocking(move || search(&root, &query, sensitive, word, limit))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn editor_replace(
    root: String,
    query: String,
    replacement: String,
    sensitive: bool,
    word: bool,
) -> Result<ReplaceResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        replace(&root, &query, &replacement, sensitive, word)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "nexus-editor-{}-{}-{}",
            name,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn chunked_reads_preserve_utf8_characters() {
        let dir = temp_dir("chunks");
        let path = dir.join("persian.txt");
        let text = "سلام دنیا — hello world 🌍\n".repeat(400);
        fs::write(&path, text.as_bytes()).unwrap();
        let raw = path.to_str().unwrap();
        let mut offset = 0u64;
        let mut out = String::new();
        let mut guard = 0;
        loop {
            guard += 1;
            assert!(guard < 1000);
            let chunk = read_chunk(raw, offset, Some(1024)).unwrap();
            assert!(!chunk.binary);
            out.push_str(&chunk.content);
            assert_eq!(chunk.total, text.len() as u64);
            if chunk.eof {
                break;
            }
            assert!(chunk.next_offset > offset);
            offset = chunk.next_offset;
        }
        assert_eq!(out, text);
        let empty = read_chunk(raw, text.len() as u64, Some(1024)).unwrap();
        assert!(empty.eof);
        assert_eq!(empty.content, "");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn folder_listing_pages_and_skips_internal_folders() {
        let dir = temp_dir("tree");
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::create_dir_all(dir.join("src")).unwrap();
        for name in ["a.txt", "b.txt", "c.txt", "d.txt"] {
            fs::write(dir.join(name), name).unwrap();
        }
        fs::write(dir.join("src").join("main.js"), "x").unwrap();
        let raw = dir.to_str().unwrap();
        let first = list_dir(raw, 0, Some(2)).unwrap();
        assert_eq!(first.total, 5);
        assert!(!first.eof);
        assert_eq!(first.entries.len(), 2);
        assert!(first.entries[0].is_dir);
        let mut names = Vec::new();
        let mut offset = 0usize;
        loop {
            let page = list_dir(raw, offset, Some(2)).unwrap();
            for entry in page.entries {
                assert_ne!(entry.name, ".git");
                names.push(entry.name);
            }
            if page.eof {
                break;
            }
            offset = page.next_offset;
        }
        names.sort();
        assert_eq!(names, vec!["a.txt", "b.txt", "c.txt", "d.txt", "src"]);
        assert!(list_dir(dir.join("a.txt").to_str().unwrap(), 0, None).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn index_skips_build_folders_and_search_replace_respects_options() {
        let dir = temp_dir("search");
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::create_dir_all(dir.join("node_modules")).unwrap();
        fs::create_dir_all(dir.join("target")).unwrap();
        fs::write(dir.join("src").join("main.rs"), "let foo = 1;\n// foo bar\nlet foobar = 2;\n").unwrap();
        fs::write(dir.join("node_modules").join("x.js"), "foo").unwrap();
        fs::write(dir.join("target").join("y.js"), "foo").unwrap();
        let raw = dir.to_str().unwrap();
        let index = file_index(raw, Some(500)).unwrap();
        assert_eq!(index.files, vec!["src/main.rs".to_string()]);
        assert!(!index.truncated);

        let matches = search(raw, "foo", true, true, Some(100)).unwrap();
        assert_eq!(matches.matches.len(), 2);
        assert_eq!(matches.matches[0].line, 1);
        assert_eq!(matches.matches[0].column, 4);
        assert_eq!(matches.matches[1].line, 2);
        assert_eq!(matches.matches[1].column, 3);
        let insensitive = search(raw, "FOO", false, false, Some(100)).unwrap();
        assert_eq!(insensitive.matches.len(), 3);

        let replaced = replace(raw, "foo", "baz", true, true).unwrap();
        assert_eq!(replaced.replacements, 2);
        assert_eq!(replaced.files_changed.len(), 1);
        let after = fs::read_to_string(dir.join("src").join("main.rs")).unwrap();
        assert_eq!(after, "let baz = 1;\n// baz bar\nlet foobar = 2;\n");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stat_and_write_report_metadata() {
        let dir = temp_dir("stat");
        let path = dir.join("note.txt");
        let raw = path.to_str().unwrap();
        let missing = stat(raw).unwrap();
        assert!(!missing.exists);
        let saved = write_saved(raw, "سلام").unwrap();
        assert_eq!(saved.size, 8);
        assert!(saved.mtime_ms > 0);
        let info = stat(raw).unwrap();
        assert!(info.exists);
        assert!(info.is_file);
        assert_eq!(info.size, 8);
        assert_eq!(read_chunk(raw, 0, Some(1024)).unwrap().content, "سلام");
        fs::remove_dir_all(dir).unwrap();
    }
}
