//! Local Language Server Protocol (LSP) support for the editor.
//!
//! Servers are started lazily the first time a supported file needs language
//! intelligence, and stopped when no open editor tab uses them. Rust uses
//! `rust-analyzer`; JavaScript and TypeScript use `typescript-language-server`
//! from the project's `node_modules` or the global npm folder. If a server is
//! missing the editor keeps working and receives a setup guide.

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const INIT_TIMEOUT: Duration = Duration::from_secs(30);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(700);

#[derive(Clone, Serialize)]
pub struct GuideStep {
    pub text: String,
    pub command: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct LspFeatures {
    pub completion: bool,
    pub hover: bool,
    pub definition: bool,
    pub references: bool,
    pub rename: bool,
    pub formatting: bool,
}

#[derive(Serialize)]
pub struct EnsureResult {
    pub language: String,
    pub available: bool,
    pub server: String,
    pub command: String,
    pub session_id: String,
    pub root: String,
    pub message: String,
    pub guide: Vec<GuideStep>,
    pub features: LspFeatures,
}

fn no_features() -> LspFeatures {
    LspFeatures {
        completion: false,
        hover: false,
        definition: false,
        references: false,
        rename: false,
        formatting: false,
    }
}

struct Session {
    id: String,
    language: String,
    root: String,
    command: String,
    child: Mutex<Child>,
    stdin: Mutex<ChildStdin>,
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>,
    alive: AtomicBool,
    intentional: AtomicBool,
    capabilities: Mutex<Value>,
    stderr_tail: Mutex<VecDeque<String>>,
}

/// Managed Tauri state holding the running language server sessions.
pub struct LspManager {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
}

impl LspManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn shutdown_all(&self) {
        let sessions: Vec<Arc<Session>> = {
            let mut map = self.sessions.lock().unwrap();
            map.drain().map(|(_, session)| session).collect()
        };
        for session in sessions {
            shutdown_session(&session);
        }
    }
}

struct ResolvedServer {
    program: String,
    args: Vec<String>,
    display: String,
}

async fn run_blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

fn normalize_language(language: &str) -> Result<&'static str, String> {
    match language {
        "rust" => Ok("rust"),
        "typescript" => Ok("typescript"),
        _ => Err(format!("Unsupported language server: {language}")),
    }
}

fn server_name(language: &str) -> &'static str {
    match language {
        "rust" => "rust-analyzer",
        _ => "typescript-language-server",
    }
}

fn guide_for(language: &str) -> Vec<GuideStep> {
    if language == "rust" {
        let install_hint = if cfg!(windows) {
            "Make sure rust-analyzer is on PATH. rustup installs it in %USERPROFILE%\\.cargo\\bin on Windows."
        } else {
            "Make sure rust-analyzer is on PATH. rustup installs it in ~/.cargo/bin."
        };
        return vec![
            GuideStep {
                text: "Install Rust with rustup from https://rustup.rs, then add the language server:".into(),
                command: Some("rustup component add rust-analyzer".into()),
            },
            GuideStep {
                text: install_hint.into(),
                command: Some("rust-analyzer --version".into()),
            },
            GuideStep {
                text: "Click Retry. The editor keeps working without a language server.".into(),
                command: None,
            },
        ];
    }
    vec![
        GuideStep {
            text: "Install Node.js LTS from https://nodejs.org and reopen Nexus Terminal.".into(),
            command: None,
        },
        GuideStep {
            text: "Install the TypeScript language server globally:".into(),
            command: Some("npm install -g typescript typescript-language-server".into()),
        },
        GuideStep {
            text: "Or install it inside this project so its own TypeScript is used:".into(),
            command: Some("npm install --save-dev typescript typescript-language-server".into()),
        },
        GuideStep {
            text: "Make sure node and typescript-language-server are on PATH, then click Retry.".into(),
            command: Some("typescript-language-server --version".into()),
        },
    ]
}

fn clean_root(root: &str) -> Result<PathBuf, String> {
    let value = root.trim().trim_matches('"');
    if value.is_empty() {
        return Err("Invalid project folder".into());
    }
    let path = PathBuf::from(value);
    if !path.is_dir() {
        return Err("Project folder not found".into());
    }
    Ok(path)
}

fn clean_path(path: &str) -> Result<PathBuf, String> {
    let value = path.trim().trim_matches('"');
    if value.is_empty() {
        return Err("Invalid path".into());
    }
    Ok(PathBuf::from(value))
}

fn display_path(path: &Path) -> String {
    crate::project::display_path(path)
}

fn path_key(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    if cfg!(windows) {
        normalized.to_lowercase()
    } else {
        normalized
    }
}

fn session_key(language: &str, root: &str) -> String {
    format!("{language}|{}", path_key(root))
}

fn percent_encode_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for byte in path.as_bytes() {
        let ch = *byte as char;
        let keep = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'.' | b'_' | b'~' | b'/' | b':');
        if keep {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn path_to_uri(path: &str) -> String {
    let normalized = path.trim().replace('\\', "/");
    if normalized.starts_with("//") {
        return format!("file:{}", percent_encode_path(&normalized));
    }
    let trimmed = normalized.trim_start_matches('/');
    format!("file:///{}", percent_encode_path(trimmed))
}

fn marker_exists(dir: &Path, language: &str) -> bool {
    if language == "rust" {
        return dir.join("Cargo.toml").is_file();
    }
    ["tsconfig.json", "jsconfig.json", "package.json"]
        .iter()
        .any(|name| dir.join(name).is_file())
}

fn resolve_workspace_root(root: &Path, language: &str, file: Option<&str>) -> PathBuf {
    let root_canon = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    if let Some(file) = file {
        let file_path = PathBuf::from(file.trim().trim_matches('"'));
        if let Some(parent) = file_path.parent() {
            if let Ok(mut current) = std::fs::canonicalize(parent) {
                if current.starts_with(&root_canon) {
                    loop {
                        if marker_exists(&current, language) {
                            return current;
                        }
                        if current == root_canon {
                            break;
                        }
                        let Some(next) = current.parent().map(|p| p.to_path_buf()) else {
                            break;
                        };
                        if !next.starts_with(&root_canon) {
                            break;
                        }
                        current = next;
                    }
                }
            }
        }
    }
    root_canon
}

fn extensions() -> Vec<&'static str> {
    if cfg!(windows) {
        vec![".exe", ".cmd", ".bat"]
    } else {
        vec![""]
    }
}

fn is_executable_file(path: &Path) -> bool {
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

fn find_in_dirs(name: &str, dirs: &[PathBuf]) -> Option<String> {
    for dir in dirs {
        for ext in extensions() {
            let candidate = if ext.is_empty() {
                dir.join(name)
            } else {
                dir.join(format!("{name}{ext}"))
            };
            if is_executable_file(&candidate) {
                return Some(candidate.to_string_lossy().to_string());
            }
        }
    }
    None
}

fn search_dirs(root: &Path, include_project_local: bool) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if include_project_local {
        dirs.push(root.join("node_modules").join(".bin"));
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    // Installer folders and Linux version managers the app's own PATH may miss.
    dirs.extend(crate::detect::candidate_dirs());
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let home = PathBuf::from(home);
        dirs.push(home.join(".cargo").join("bin"));
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".npm-global").join("bin"));
        dirs.push(home.join(".bun").join("bin"));
    }
    if let Some(cargo) = std::env::var_os("CARGO_HOME") {
        dirs.push(PathBuf::from(cargo).join("bin"));
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let local = PathBuf::from(local);
        dirs.push(local.join("Programs").join("nodejs"));
        dirs.push(local.join("Programs"));
        dirs.push(local.join("pnpm"));
    }
    if let Some(pf) = std::env::var_os("ProgramFiles") {
        dirs.push(PathBuf::from(pf).join("nodejs"));
    }
    dirs
}

fn find_program(name: &str, root: &Path, include_project_local: bool) -> Option<String> {
    find_in_dirs(name, &search_dirs(root, include_project_local))
}

fn package_cli(package_dir: &Path) -> Option<PathBuf> {
    if let Ok(text) = std::fs::read_to_string(package_dir.join("package.json")) {
        if let Ok(json) = serde_json::from_str::<Value>(&text) {
            if let Some(bin) = json.get("bin") {
                let rel = if let Some(value) = bin.as_str() {
                    Some(value.to_string())
                } else if let Some(obj) = bin.as_object() {
                    obj.get("typescript-language-server")
                        .and_then(|value| value.as_str())
                        .map(|value| value.to_string())
                        .or_else(|| obj.values().find_map(|value| value.as_str()).map(|v| v.to_string()))
                } else {
                    None
                };
                if let Some(rel) = rel {
                    let candidate = package_dir.join(rel);
                    if candidate.is_file() {
                        return Some(candidate);
                    }
                }
            }
        }
    }
    for rel in ["lib/cli.mjs", "lib/cli.js", "out/cli.js", "bin/typescript-language-server"] {
        let candidate = package_dir.join(rel);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn package_dirs_for_shim(shim: &str) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let path = PathBuf::from(shim);
    let Some(parent) = path.parent() else {
        return dirs;
    };
    let is_bin = parent
        .file_name()
        .map(|name| name.to_string_lossy().eq_ignore_ascii_case(".bin"))
        .unwrap_or(false);
    if is_bin {
        if let Some(node_modules) = parent.parent() {
            dirs.push(node_modules.join("typescript-language-server"));
        }
    } else {
        dirs.push(parent.join("node_modules").join("typescript-language-server"));
        if let Some(parent_parent) = parent.parent() {
            dirs.push(
                parent_parent
                    .join("node_modules")
                    .join("typescript-language-server"),
            );
        }
    }
    dirs
}

fn node_script(node: &str, script: &Path) -> ResolvedServer {
    ResolvedServer {
        program: node.to_string(),
        args: vec![script.to_string_lossy().to_string(), "--stdio".into()],
        display: script.to_string_lossy().to_string(),
    }
}

fn cmd_wrapper(shim: &str) -> ResolvedServer {
    if cfg!(windows) {
        ResolvedServer {
            program: "cmd.exe".into(),
            args: vec![
                "/d".into(),
                "/s".into(),
                "/c".into(),
                format!("\"{}\" --stdio", shim),
            ],
            display: shim.to_string(),
        }
    } else {
        ResolvedServer {
            program: shim.to_string(),
            args: vec!["--stdio".into()],
            display: shim.to_string(),
        }
    }
}

fn server_from_shim(
    shim: &str,
    package_dirs: &[PathBuf],
    node: Option<&String>,
) -> Option<ResolvedServer> {
    let lower = shim.to_lowercase();
    if lower.ends_with(".cmd") || lower.ends_with(".bat") {
        if let Some(node) = node {
            for dir in package_dirs {
                if let Some(script) = package_cli(dir) {
                    return Some(node_script(node, &script));
                }
            }
        }
        return Some(cmd_wrapper(shim));
    }
    Some(ResolvedServer {
        program: shim.to_string(),
        args: vec!["--stdio".into()],
        display: shim.to_string(),
    })
}

fn resolve_typescript(root: &Path) -> Option<ResolvedServer> {
    let node = find_program("node", root, false);
    if let Some(shim) = find_in_dirs(
        "typescript-language-server",
        &[root.join("node_modules").join(".bin")],
    ) {
        if let Some(server) = server_from_shim(&shim, &package_dirs_for_shim(&shim), node.as_ref()) {
            return Some(server);
        }
    }
    if let Some(shim) = find_program("typescript-language-server", root, false) {
        if let Some(server) = server_from_shim(&shim, &package_dirs_for_shim(&shim), node.as_ref()) {
            return Some(server);
        }
    }
    if let Some(node) = node.as_ref() {
        let local = root.join("node_modules").join("typescript-language-server");
        if let Some(script) = package_cli(&local) {
            return Some(node_script(node, &script));
        }
        if let Some(appdata) = std::env::var_os("APPDATA") {
            let global = PathBuf::from(appdata)
                .join("npm")
                .join("node_modules")
                .join("typescript-language-server");
            if let Some(script) = package_cli(&global) {
                return Some(node_script(node, &script));
            }
        }
        if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
            let home = PathBuf::from(home);
            for base in [
                home.join(".npm-global").join("lib").join("node_modules"),
                home.join(".local").join("lib").join("node_modules"),
            ] {
                let pkg = base.join("typescript-language-server");
                if let Some(script) = package_cli(&pkg) {
                    return Some(node_script(node, &script));
                }
            }
        }
        if !cfg!(windows) {
            for base in ["/usr/local/lib/node_modules", "/usr/lib/node_modules"] {
                let pkg = PathBuf::from(base).join("typescript-language-server");
                if let Some(script) = package_cli(&pkg) {
                    return Some(node_script(node, &script));
                }
            }
        }
        if !cfg!(windows) {
            if let Some(data) = std::env::var_os("XDG_DATA_HOME") {
                let pkg = PathBuf::from(data)
                    .join("npm")
                    .join("lib")
                    .join("node_modules")
                    .join("typescript-language-server");
                if let Some(script) = package_cli(&pkg) {
                    return Some(node_script(node, &script));
                }
            }
        }
    }
    None
}

fn resolve_rust(root: &Path) -> Option<ResolvedServer> {
    let shim = find_program("rust-analyzer", root, false)?;
    let lower = shim.to_lowercase();
    if cfg!(windows) && (lower.ends_with(".cmd") || lower.ends_with(".bat")) {
        return Some(cmd_wrapper(&shim));
    }
    Some(ResolvedServer {
        program: shim.clone(),
        args: Vec::new(),
        display: shim,
    })
}

fn resolve_server(language: &str, root: &Path) -> Option<ResolvedServer> {
    if language == "rust" {
        resolve_rust(root)
    } else {
        resolve_typescript(root)
    }
}

fn has_capability(caps: &Value, key: &str) -> bool {
    match caps.get(key) {
        Some(Value::Bool(value)) => *value,
        Some(Value::Null) | None => false,
        Some(_) => true,
    }
}

fn features_from(caps: &Value) -> LspFeatures {
    LspFeatures {
        completion: has_capability(caps, "completionProvider"),
        hover: has_capability(caps, "hoverProvider"),
        definition: has_capability(caps, "definitionProvider"),
        references: has_capability(caps, "referencesProvider"),
        rename: has_capability(caps, "renameProvider"),
        formatting: has_capability(caps, "documentFormattingProvider"),
    }
}

fn write_message(writer: &mut impl Write, message: &Value) -> Result<(), String> {
    let body = serde_json::to_string(message).map_err(|e| e.to_string())?;
    let header = format!("Content-Length: {}\r\n\r\n", body.len());
    writer.write_all(header.as_bytes()).map_err(|e| e.to_string())?;
    writer.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())
}

fn read_message(reader: &mut impl BufRead) -> Result<Option<Value>, String> {
    let mut content_length: Option<usize> = None;
    loop {
        let mut line = String::new();
        let read = reader.read_line(&mut line).map_err(|e| e.to_string())?;
        if read == 0 {
            return Ok(None);
        }
        let trimmed = line.trim_end_matches(|c| c == '\r' || c == '\n');
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            if name.eq_ignore_ascii_case("Content-Length") {
                content_length = Some(
                    value
                        .trim()
                        .parse::<usize>()
                        .map_err(|_| "Invalid Content-Length header".to_string())?,
                );
            }
        }
    }
    let length = content_length.ok_or_else(|| "Missing Content-Length header".to_string())?;
    let mut buffer = vec![0u8; length];
    reader.read_exact(&mut buffer).map_err(|e| e.to_string())?;
    let value = serde_json::from_slice(&buffer).map_err(|e| e.to_string())?;
    Ok(Some(value))
}

fn send_json(session: &Arc<Session>, message: &Value) -> Result<(), String> {
    if !session.alive.load(Ordering::SeqCst) {
        return Err("Language server is not running".into());
    }
    let mut stdin = session.stdin.lock().map_err(|_| "Language server input is locked".to_string())?;
    write_message(&mut *stdin, message)
}

fn send_notification(session: &Arc<Session>, method: &str, params: Value) -> Result<(), String> {
    send_json(
        session,
        &json!({"jsonrpc": "2.0", "method": method, "params": params}),
    )
}

fn send_request(
    session: &Arc<Session>,
    method: &str,
    params: Value,
    timeout: Duration,
) -> Result<Value, String> {
    if !session.alive.load(Ordering::SeqCst) {
        return Err("Language server is not running".into());
    }
    let id = session.next_id.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = mpsc::channel();
    {
        let mut pending = session.pending.lock().map_err(|_| "Language server state is locked".to_string())?;
        pending.insert(id, tx);
    }
    let message = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
    if let Err(err) = send_json(session, &message) {
        if let Ok(mut pending) = session.pending.lock() {
            pending.remove(&id);
        }
        return Err(err);
    }
    match rx.recv_timeout(timeout) {
        Ok(result) => result,
        Err(mpsc::RecvTimeoutError::Timeout) => {
            if let Ok(mut pending) = session.pending.lock() {
                pending.remove(&id);
            }
            Err(format!("The language server did not answer {method} in time"))
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            Err("The language server stopped".into())
        }
    }
}

fn stderr_tail(session: &Session) -> String {
    let tail = session.stderr_tail.lock().unwrap();
    tail.iter().rev().find(|line| !line.trim().is_empty()).cloned().unwrap_or_default()
}

fn handle_server_request(session: &Arc<Session>, id: &Value, method: &str, params: &Value) {
    let result = if method == "workspace/configuration" {
        let count = params
            .get("items")
            .and_then(|items| items.as_array())
            .map(|items| items.len())
            .unwrap_or(0);
        Value::Array((0..count).map(|_| json!({})).collect())
    } else if method == "workspace/workspaceFolders" {
        let uri = path_to_uri(&session.root);
        let name = Path::new(&session.root)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| session.root.clone());
        json!([{ "uri": uri, "name": name }])
    } else if method == "workspace/applyEdit" {
        json!({"applied": false})
    } else {
        Value::Null
    };
    let _ = send_json(
        session,
        &json!({"jsonrpc": "2.0", "id": id, "result": result}),
    );
}

fn handle_incoming(app: &AppHandle, session: &Arc<Session>, message: Value) {
    let id = message.get("id").cloned();
    let method = message
        .get("method")
        .and_then(|value| value.as_str())
        .map(|value| value.to_string());
    if let (Some(id), Some(method)) = (id.as_ref(), method.as_ref()) {
        handle_server_request(session, id, method, message.get("params").unwrap_or(&Value::Null));
        return;
    }
    if let Some(id) = id.as_ref() {
        let Some(numeric) = id.as_u64() else {
            return;
        };
        let sender = session.pending.lock().unwrap().remove(&numeric);
        if let Some(sender) = sender {
            if let Some(result) = message.get("result") {
                let _ = sender.send(Ok(result.clone()));
            } else if let Some(error) = message.get("error") {
                let text = error
                    .get("message")
                    .and_then(|value| value.as_str())
                    .map(|value| value.to_string())
                    .unwrap_or_else(|| error.to_string());
                let _ = sender.send(Err(text));
            } else {
                let _ = sender.send(Ok(Value::Null));
            }
        }
        return;
    }
    let Some(method) = method else {
        return;
    };
    if method == "textDocument/publishDiagnostics" {
        let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
        let uri = params.get("uri").and_then(|value| value.as_str()).unwrap_or("").to_string();
        let diagnostics = params.get("diagnostics").cloned().unwrap_or_else(|| json!([]));
        let _ = app.emit(
            "lsp:diagnostics",
            json!({
                "session_id": session.id,
                "language": session.language,
                "root": session.root,
                "uri": uri,
                "diagnostics": diagnostics,
            }),
        );
    }
}

fn spawn_reader(app: AppHandle, session: Arc<Session>, stdout: std::process::ChildStdout) {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut error_message = String::from("Language server closed the connection");
        loop {
            match read_message(&mut reader) {
                Ok(Some(message)) => handle_incoming(&app, &session, message),
                Ok(None) => break,
                Err(err) => {
                    error_message = format!("Language server protocol error: {err}");
                    break;
                }
            }
        }
        session.alive.store(false, Ordering::SeqCst);
        if let Ok(mut pending) = session.pending.lock() {
            for (_, sender) in pending.drain() {
                let _ = sender.send(Err("The language server stopped".into()));
            }
        }
        if !session.intentional.load(Ordering::SeqCst) {
            let detail = stderr_tail(&session);
            let message = if detail.is_empty() {
                error_message
            } else {
                format!("{error_message}: {detail}")
            };
            let _ = app.emit(
                "lsp:exit",
                json!({
                    "session_id": session.id,
                    "language": session.language,
                    "root": session.root,
                    "message": message,
                }),
            );
        }
    });
}

fn spawn_stderr_reader(session: Arc<Session>, stderr: std::process::ChildStderr) {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        let mut bytes = Vec::new();
        loop {
            bytes.clear();
            match reader.read_until(b'\n', &mut bytes) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&bytes).trim().to_string();
                    if line.is_empty() {
                        continue;
                    }
                    if let Ok(mut tail) = session.stderr_tail.lock() {
                        if tail.len() >= 20 {
                            tail.pop_front();
                        }
                        tail.push_back(line);
                    }
                }
            }
        }
    });
}

fn start_session(
    app: &AppHandle,
    language: &str,
    root_path: &Path,
    resolved: &ResolvedServer,
) -> Result<Arc<Session>, String> {
    let root = display_path(root_path);
    let id = format!(
        "lsp-{}-{}-{}",
        language,
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let mut command = Command::new(&resolved.program);
    command.args(&resolved.args);
    command.current_dir(root_path);
    command.stdin(Stdio::piped());
    command.stdout(Stdio::piped());
    command.stderr(Stdio::piped());
    if let Some(dir) = Path::new(&resolved.program).parent() {
        if let Some(path) = std::env::var_os("PATH") {
            let mut parts = vec![dir.to_path_buf()];
            parts.extend(std::env::split_paths(&path));
            if let Ok(joined) = std::env::join_paths(parts) {
                command.env("PATH", joined);
            }
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", resolved.display))?;
    let stdin = child.stdin.take().ok_or_else(|| "Language server input was unavailable".to_string())?;
    let stdout = child.stdout.take().ok_or_else(|| "Language server output was unavailable".to_string())?;
    let stderr = child.stderr.take();
    let session = Arc::new(Session {
        id,
        language: language.to_string(),
        root: root.clone(),
        command: resolved.display.clone(),
        child: Mutex::new(child),
        stdin: Mutex::new(stdin),
        next_id: AtomicU64::new(1),
        pending: Mutex::new(HashMap::new()),
        alive: AtomicBool::new(true),
        intentional: AtomicBool::new(false),
        capabilities: Mutex::new(Value::Null),
        stderr_tail: Mutex::new(VecDeque::new()),
    });
    if let Some(stderr) = stderr {
        spawn_stderr_reader(Arc::clone(&session), stderr);
    }
    spawn_reader(<AppHandle as Clone>::clone(app), Arc::clone(&session), stdout);

    let root_uri = path_to_uri(&root);
    let root_name = root_path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| root.clone());
    let params = json!({
        "processId": std::process::id(),
        "clientInfo": { "name": "Nexus Terminal", "version": env!("CARGO_PKG_VERSION") },
        "locale": "en",
        "rootPath": root,
        "rootUri": root_uri,
        "workspaceFolders": [{ "uri": root_uri, "name": root_name }],
        "initializationOptions": {},
        "capabilities": {
            "textDocument": {
                "synchronization": {
                    "dynamicRegistration": false,
                    "willSave": false,
                    "willSaveWaitUntil": false,
                    "didSave": true
                },
                "completion": {
                    "dynamicRegistration": false,
                    "contextSupport": true,
                    "completionItem": {
                        "snippetSupport": false,
                        "documentationFormat": ["markdown", "plaintext"]
                    }
                },
                "hover": {
                    "dynamicRegistration": false,
                    "contentFormat": ["markdown", "plaintext"]
                },
                "definition": { "dynamicRegistration": false, "linkSupport": true },
                "references": { "dynamicRegistration": false },
                "rename": { "dynamicRegistration": false, "prepareSupport": false },
                "formatting": { "dynamicRegistration": false },
                "publishDiagnostics": { "relatedInformation": true }
            },
            "workspace": {
                "workspaceFolders": true,
                "configuration": true,
                "didChangeConfiguration": { "dynamicRegistration": false }
            },
            "window": { "workDoneProgress": true },
            "general": { "positionEncodings": ["utf-16"] }
        }
    });
    match send_request(&session, "initialize", params, INIT_TIMEOUT) {
        Ok(result) => {
            let capabilities = result.get("capabilities").cloned().unwrap_or(Value::Null);
            *session.capabilities.lock().unwrap() = capabilities;
            if let Err(err) = send_notification(&session, "initialized", json!({})) {
                shutdown_session(&session);
                return Err(err);
            }
            Ok(session)
        }
        Err(err) => {
            let detail = stderr_tail(&session);
            shutdown_session(&session);
            if detail.is_empty() {
                Err(format!("Language server initialization failed: {err}"))
            } else {
                Err(format!("Language server initialization failed: {err} ({detail})"))
            }
        }
    }
}

fn shutdown_session(session: &Arc<Session>) {
    if session.alive.load(Ordering::SeqCst) {
        let _ = send_request(session, "shutdown", Value::Null, SHUTDOWN_TIMEOUT);
        let _ = send_notification(session, "exit", Value::Null);
    }
    session.intentional.store(true, Ordering::SeqCst);
    session.alive.store(false, Ordering::SeqCst);
    if let Ok(mut child) = session.child.lock() {
        let _ = child.kill();
        let _ = child.wait();
    }
    if let Ok(mut pending) = session.pending.lock() {
        for (_, sender) in pending.drain() {
            let _ = sender.send(Err("Language server stopped".into()));
        }
    }
}

fn ensure_result(
    app: &AppHandle,
    manager: &LspManager,
    root_raw: &str,
    language_raw: &str,
    file: Option<&str>,
) -> Result<EnsureResult, String> {
    let language = normalize_language(language_raw)?;
    let root_input = clean_root(root_raw)?;
    let guide = guide_for(language);
    let workspace_root = resolve_workspace_root(&root_input, language, file);
    let root_display = display_path(&workspace_root);
    let key = session_key(language, &root_display);

    if let Some(existing) = manager.sessions.lock().unwrap().get(&key).cloned() {
        if existing.alive.load(Ordering::SeqCst) {
            let features = features_from(&existing.capabilities.lock().unwrap());
            return Ok(EnsureResult {
                language: language.to_string(),
                available: true,
                server: server_name(language).to_string(),
                command: existing.command.clone(),
                session_id: existing.id.clone(),
                root: root_display,
                message: String::new(),
                guide,
                features,
            });
        }
        manager.sessions.lock().unwrap().remove(&key);
    }

    let Some(resolved) = resolve_server(language, &workspace_root) else {
        return Ok(EnsureResult {
            language: language.to_string(),
            available: false,
            server: server_name(language).to_string(),
            command: String::new(),
            session_id: String::new(),
            root: root_display,
            message: format!("{} was not found on PATH or in the usual install folders.", server_name(language)),
            guide,
            features: no_features(),
        });
    };

    match start_session(app, language, &workspace_root, &resolved) {
        Ok(session) => {
            let features = features_from(&session.capabilities.lock().unwrap());
            let session_id = session.id.clone();
            let command = resolved.display.clone();
            manager.sessions.lock().unwrap().insert(key, Arc::clone(&session));
            Ok(EnsureResult {
                language: language.to_string(),
                available: true,
                server: server_name(language).to_string(),
                command,
                session_id,
                root: root_display,
                message: String::new(),
                guide,
                features,
            })
        }
        Err(err) => Ok(EnsureResult {
            language: language.to_string(),
            available: false,
            server: server_name(language).to_string(),
            command: resolved.display,
            session_id: String::new(),
            root: root_display,
            message: err,
            guide,
            features: no_features(),
        }),
    }
}

fn with_session<T>(
    app: &AppHandle,
    session_id: &str,
    work: impl FnOnce(&Arc<Session>) -> Result<T, String>,
) -> Result<T, String> {
    let manager = app.state::<LspManager>();
    let session = manager
        .sessions
        .lock()
        .unwrap()
        .get(session_id)
        .cloned()
        .ok_or_else(|| "Language server session is not running".to_string())?;
    work(&session)
}

fn uri_for(path: &str) -> Result<String, String> {
    let clean = clean_path(path)?;
    Ok(path_to_uri(&display_path(&clean)))
}

fn language_id_for(session_language: &str, path: &str) -> &'static str {
    let lower = path.to_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or("");
    if session_language == "rust" || ext == "rs" {
        return "rust";
    }
    match ext {
        "tsx" => "typescriptreact",
        "jsx" => "javascriptreact",
        "ts" | "mts" | "cts" => "typescript",
        _ => "javascript",
    }
}

#[tauri::command]
pub async fn lsp_ensure(
    app: AppHandle,
    root: String,
    language: String,
    file: Option<String>,
) -> Result<EnsureResult, String> {
    let handle = app.clone();
    run_blocking(move || {
        let manager_state = handle.state::<LspManager>();
        ensure_result(&handle, &manager_state, &root, &language, file.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn lsp_open(
    app: AppHandle,
    session: String,
    path: String,
    text: String,
    version: i64,
) -> Result<(), String> {
    run_blocking(move || {
        with_session(&app, &session, |active| {
            let uri = uri_for(&path)?;
            let language_id = language_id_for(&active.language, &path);
            send_notification(
                active,
                "textDocument/didOpen",
                json!({
                    "textDocument": {
                        "uri": uri,
                        "languageId": language_id,
                        "version": version,
                        "text": text
                    }
                }),
            )
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_change(
    app: AppHandle,
    session: String,
    path: String,
    text: String,
    version: i64,
) -> Result<(), String> {
    run_blocking(move || {
        with_session(&app, &session, |active| {
            let uri = uri_for(&path)?;
            send_notification(
                active,
                "textDocument/didChange",
                json!({
                    "textDocument": { "uri": uri, "version": version },
                    "contentChanges": [{ "text": text }]
                }),
            )
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_save(
    app: AppHandle,
    session: String,
    path: String,
    text: Option<String>,
) -> Result<(), String> {
    run_blocking(move || {
        with_session(&app, &session, |active| {
            let uri = uri_for(&path)?;
            let mut params = json!({ "textDocument": { "uri": uri } });
            if let Some(text) = text {
                params["text"] = Value::String(text);
            }
            send_notification(active, "textDocument/didSave", params)
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_close(
    app: AppHandle,
    session: String,
    path: String,
) -> Result<(), String> {
    run_blocking(move || {
        with_session(&app, &session, |active| {
            let uri = uri_for(&path)?;
            send_notification(
                active,
                "textDocument/didClose",
                json!({ "textDocument": { "uri": uri } }),
            )
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_files_changed(
    app: AppHandle,
    session: String,
    paths: Vec<String>,
) -> Result<(), String> {
    run_blocking(move || {
        with_session(&app, &session, |active| {
            let mut changes = Vec::new();
            for path in &paths {
                if let Ok(uri) = uri_for(path) {
                    changes.push(json!({ "uri": uri, "type": 2 }));
                }
            }
            if changes.is_empty() {
                return Ok(());
            }
            send_notification(
                active,
                "workspace/didChangeWatchedFiles",
                json!({ "changes": changes }),
            )
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_complete(
    app: AppHandle,
    session: String,
    path: String,
    line: u32,
    character: u32,
) -> Result<Value, String> {
    run_blocking(move || {
        with_session(&app, &session, |active| {
            let uri = uri_for(&path)?;
            send_request(
                active,
                "textDocument/completion",
                json!({
                    "textDocument": { "uri": uri },
                    "position": { "line": line, "character": character },
                    "context": { "triggerKind": 1 }
                }),
                REQUEST_TIMEOUT,
            )
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_hover(
    app: AppHandle,
    session: String,
    path: String,
    line: u32,
    character: u32,
) -> Result<Value, String> {
    run_blocking(move || {
        with_session(&app, &session, |active| {
            let uri = uri_for(&path)?;
            send_request(
                active,
                "textDocument/hover",
                json!({
                    "textDocument": { "uri": uri },
                    "position": { "line": line, "character": character }
                }),
                REQUEST_TIMEOUT,
            )
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_definition(
    app: AppHandle,
    session: String,
    path: String,
    line: u32,
    character: u32,
) -> Result<Value, String> {
    run_blocking(move || {
        with_session(&app, &session, |active| {
            let uri = uri_for(&path)?;
            send_request(
                active,
                "textDocument/definition",
                json!({
                    "textDocument": { "uri": uri },
                    "position": { "line": line, "character": character }
                }),
                REQUEST_TIMEOUT,
            )
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_references(
    app: AppHandle,
    session: String,
    path: String,
    line: u32,
    character: u32,
    include: bool,
) -> Result<Value, String> {
    run_blocking(move || {
        with_session(&app, &session, |active| {
            let uri = uri_for(&path)?;
            send_request(
                active,
                "textDocument/references",
                json!({
                    "textDocument": { "uri": uri },
                    "position": { "line": line, "character": character },
                    "context": { "includeDeclaration": include }
                }),
                REQUEST_TIMEOUT,
            )
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_rename(
    app: AppHandle,
    session: String,
    path: String,
    line: u32,
    character: u32,
    name: String,
) -> Result<Value, String> {
    run_blocking(move || {
        with_session(&app, &session, |active| {
            let uri = uri_for(&path)?;
            send_request(
                active,
                "textDocument/rename",
                json!({
                    "textDocument": { "uri": uri },
                    "position": { "line": line, "character": character },
                    "newName": name
                }),
                REQUEST_TIMEOUT,
            )
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_format(
    app: AppHandle,
    session: String,
    path: String,
    tab: u32,
    spaces: bool,
) -> Result<Value, String> {
    run_blocking(move || {
        with_session(&app, &session, |active| {
            let uri = uri_for(&path)?;
            send_request(
                active,
                "textDocument/formatting",
                json!({
                    "textDocument": { "uri": uri },
                    "options": { "tabSize": tab, "insertSpaces": spaces }
                }),
                REQUEST_TIMEOUT,
            )
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_shutdown(app: AppHandle, session: String) -> Result<(), String> {
    run_blocking(move || {
        let manager = app.state::<LspManager>();
        let found = {
            let mut map = manager.sessions.lock().unwrap();
            if let Some(active) = map.remove(&session) {
                Some(active)
            } else {
                let key = map
                    .iter()
                    .find(|(_, active)| active.id == session)
                    .map(|(key, _)| key.clone());
                key.and_then(|key| map.remove(&key))
            }
        };
        if let Some(active) = found {
            shutdown_session(&active);
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "nexus-lsp-{}-{}-{}",
            name,
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn frames_messages_with_content_length_and_reads_them_back() {
        let message = json!({"jsonrpc": "2.0", "id": 7, "method": "initialize", "params": {"x": "سلام"}});
        let mut buffer = Vec::new();
        write_message(&mut buffer, &message).unwrap();
        let text = String::from_utf8(buffer.clone()).unwrap();
        assert!(text.starts_with("Content-Length: "));
        let body_len = serde_json::to_string(&message).unwrap().len();
        assert!(text.starts_with(&format!("Content-Length: {body_len}\r\n\r\n")));
        let mut reader = Cursor::new(buffer);
        let parsed = read_message(&mut reader).unwrap().unwrap();
        assert_eq!(parsed, message);
        let mut extra = Cursor::new(b"Content-Type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: 2\r\n\r\n{}".to_vec());
        assert_eq!(read_message(&mut extra).unwrap().unwrap(), json!({}));
        let mut empty = Cursor::new(Vec::new());
        assert!(read_message(&mut empty).unwrap().is_none());
    }

    #[test]
    fn file_uris_handle_drives_spaces_and_unicode() {
        assert_eq!(path_to_uri("C:\\My Project\\a#b.rs"), "file:///C:/My%20Project/a%23b.rs");
        let persian = path_to_uri("C:\\کار\\main.rs");
        assert!(persian.starts_with("file:///C:/"));
        assert!(persian.contains("%D8%"));
        assert_eq!(path_to_uri("/home/user/app.js"), "file:///home/user/app.js");
        assert_eq!(path_to_uri("\\\\server\\share\\a.rs"), "file://server/share/a.rs");
    }

    #[test]
    fn workspace_root_follows_language_markers() {
        let root = temp_dir("workspace");
        std::fs::create_dir_all(root.join("crate-a").join("src")).unwrap();
        std::fs::write(root.join("crate-a").join("Cargo.toml"), "[package]\nname = \"a\"\n").unwrap();
        let file = root.join("crate-a").join("src").join("main.rs");
        std::fs::write(&file, "fn main() {}").unwrap();
        let found = resolve_workspace_root(
            &root,
            "rust",
            Some(file.to_str().unwrap()),
        );
        let found_canon = std::fs::canonicalize(&found).unwrap();
        let expected = std::fs::canonicalize(root.join("crate-a")).unwrap();
        assert_eq!(found_canon, expected);

        let loose = root.join("notes").join("x.js");
        std::fs::create_dir_all(loose.parent().unwrap()).unwrap();
        std::fs::write(&loose, "const x = 1;").unwrap();
        let fallback = resolve_workspace_root(&root, "typescript", Some(loose.to_str().unwrap()));
        assert_eq!(std::fs::canonicalize(fallback).unwrap(), std::fs::canonicalize(&root).unwrap());

        std::fs::write(root.join("package.json"), "{}").unwrap();
        let with_pkg = resolve_workspace_root(&root, "typescript", Some(loose.to_str().unwrap()));
        assert_eq!(std::fs::canonicalize(with_pkg).unwrap(), std::fs::canonicalize(&root).unwrap());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn capability_flags_drive_available_features() {
        let caps = json!({
            "completionProvider": {},
            "hoverProvider": true,
            "definitionProvider": true,
            "referencesProvider": false,
            "renameProvider": {"prepareProvider": true}
        });
        let features = features_from(&caps);
        assert!(features.completion);
        assert!(features.hover);
        assert!(features.definition);
        assert!(!features.references);
        assert!(features.rename);
        assert!(!features.formatting);
        assert!(!guide_for("rust").is_empty());
        assert!(!guide_for("typescript").is_empty());
    }

    #[test]
    fn language_ids_follow_extensions() {
        assert_eq!(language_id_for("rust", "C:\\a\\main.rs"), "rust");
        assert_eq!(language_id_for("typescript", "C:\\a\\app.ts"), "typescript");
        assert_eq!(language_id_for("typescript", "C:\\a\\view.tsx"), "typescriptreact");
        assert_eq!(language_id_for("typescript", "C:\\a\\app.jsx"), "javascriptreact");
        assert_eq!(language_id_for("typescript", "C:\\a\\util.js"), "javascript");
    }
}
