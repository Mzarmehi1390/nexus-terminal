//! Plain-text file reading and writing for the built-in editor (up to 2 MB).

use serde::Serialize;

const MAX_BYTES: u64 = 2 * 1024 * 1024;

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
