#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod browser;
mod conpty;
mod detect;
mod files;
mod git;
mod hooks;
mod lsp;
mod profiles;
mod project;
mod runner;
mod sessions;
mod system;
mod watch;

use profiles::Spec;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, Theme, WebviewWindow};

/// The effective system/app theme, shared with the browser toolbar.
pub struct ThemeState(pub Mutex<bool>);

#[tauri::command]
fn pty_create(
    app: AppHandle,
    sessions: State<'_, sessions::SessionManager>,
    id: String,
    spec: Spec,
    cols: u16,
    rows: u16,
    hooks: Option<bool>,
) -> Result<(), String> {
    sessions.create(&app, &id, &spec, cols, rows, hooks.unwrap_or(true))
}

#[tauri::command]
fn pty_write(
    sessions: State<'_, sessions::SessionManager>,
    id: String,
    data: String,
) -> Result<(), String> {
    sessions.write(&id, &data)
}

#[tauri::command]
fn pty_write_bytes(
    sessions: State<'_, sessions::SessionManager>,
    id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    sessions.write_bytes(&id, &data)
}

#[tauri::command]
fn pty_resize(
    sessions: State<'_, sessions::SessionManager>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    sessions.resize(&id, cols, rows)
}

#[tauri::command]
fn pty_kill(sessions: State<'_, sessions::SessionManager>, id: String) {
    sessions.kill(&id);
}

#[tauri::command]
async fn clis_detect() -> Vec<detect::CliInfo> {
    detect::list()
}

#[tauri::command]
fn sys_status(
    sessions: State<'_, sessions::SessionManager>,
    monitor: State<'_, system::Monitor>,
) -> system::Snapshot {
    monitor.snapshot(sessions.count())
}

#[tauri::command]
async fn git_worktree(repo: String, name: String) -> Result<String, String> {
    git::create_worktree(&repo, &name)
}

#[tauri::command]
async fn git_worktree_ensure(repo: String, name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git::ensure_worktree(&repo, &name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_changes(cwd: String) -> Result<String, String> {
    git::changes(&cwd)
}

#[tauri::command]
async fn git_diff(cwd: String) -> Result<String, String> {
    git::diff(&cwd)
}

#[tauri::command]
async fn git_review(
    repo: String,
    worktree: String,
    branch: Option<String>,
) -> Result<git::Review, String> {
    git::review(&repo, &worktree, branch.as_deref())
}

#[tauri::command]
async fn git_merge_selected(
    repo: String,
    worktree: String,
    target: String,
    files: Vec<String>,
    message: String,
    overwrite: Option<bool>,
    stash: Option<bool>,
) -> Result<git::MergeResult, String> {
    git::merge_selected(
        &repo,
        &worktree,
        &target,
        &files,
        &message,
        overwrite.unwrap_or(false),
        stash.unwrap_or(false),
    )
}

#[tauri::command]
async fn git_remove_worktree(
    repo: String,
    worktree: String,
    branch: String,
    delete: Option<bool>,
) -> Result<String, String> {
    git::remove_worktree(&repo, &worktree, &branch, delete.unwrap_or(false))
}

#[tauri::command]
fn file_read(path: String) -> Result<files::FileContent, String> {
    files::read(&path)
}

#[tauri::command]
fn file_write(path: String, text: String) -> Result<(), String> {
    files::write(&path, &text)
}

#[tauri::command]
fn clip_read() -> String {
    arboard::Clipboard::new()
        .ok()
        .and_then(|mut clipboard| clipboard.get_text().ok())
        .unwrap_or_default()
}

#[tauri::command]
fn clip_write(text: String) {
    if let Ok(mut clipboard) = arboard::Clipboard::new() {
        let _ = clipboard.set_text(text);
    }
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Only http and https links can be opened".into());
    }
    open::that(url).map_err(|e| e.to_string())
}

#[tauri::command]
fn win_minimize(window: WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
fn win_toggle_maximize(window: WebviewWindow) -> bool {
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
    !maximized
}

#[tauri::command]
fn win_close(window: WebviewWindow) {
    let _ = window.close();
}

#[tauri::command]
fn win_drag(window: WebviewWindow) {
    let _ = window.start_dragging();
}

#[tauri::command]
fn win_is_maximized(window: WebviewWindow) -> bool {
    window.is_maximized().unwrap_or(false)
}

#[tauri::command]
fn theme_get(theme: State<'_, ThemeState>) -> bool {
    *theme.0.lock().unwrap()
}

#[tauri::command]
fn set_theme(app: AppHandle, theme: State<'_, ThemeState>, dark: bool) {
    *theme.0.lock().unwrap() = dark;
    browser::apply_theme(&app, dark);
}

#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
}

#[tauri::command]
async fn browser_toggle(app: AppHandle) -> Result<String, String> {
    browser::toggle(app).await
}

#[tauri::command]
fn browser_open_url(app: AppHandle, url: String) -> Result<(), String> {
    browser::open_url(&app, &url)
}

#[tauri::command]
fn browser_action(app: AppHandle, action: String, arg: Option<String>) -> Result<(), String> {
    browser::action(&app, &action, arg)
}

#[tauri::command]
fn browser_state(app: AppHandle) -> Result<serde_json::Value, String> {
    browser::state(&app)
}

fn main() {
    conpty::install();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .manage(sessions::SessionManager::new())
        .manage(hooks::Hooks::new())
        .manage(system::Monitor::new())
        .manage(browser::BrowserState::default())
        .manage(lsp::LspManager::new())
        .manage(watch::Watcher::new())
        .manage(runner::Runner::new())
        .invoke_handler(tauri::generate_handler![
            pty_create,
            pty_write,
            pty_write_bytes,
            pty_resize,
            pty_kill,
            clis_detect,
            sys_status,
            system::sys_resources,
            git_worktree,
            git_worktree_ensure,
            project::project_inspect,
            project::project_pick_folder,
            project::project_files,
            project::planner_prepare_file,
            project::planner_cleanup_file,
            git_changes,
            git_diff,
            git_review,
            git_merge_selected,
            git_remove_worktree,
            file_read,
            file_write,
            files::editor_stat,
            files::editor_read_file,
            files::editor_write_file,
            files::editor_list_dir,
            files::editor_file_index,
            files::editor_search,
            files::editor_replace,
            lsp::lsp_ensure,
            lsp::lsp_open,
            lsp::lsp_change,
            lsp::lsp_save,
            lsp::lsp_close,
            lsp::lsp_files_changed,
            lsp::lsp_complete,
            lsp::lsp_hover,
            lsp::lsp_definition,
            lsp::lsp_references,
            lsp::lsp_rename,
            lsp::lsp_format,
            lsp::lsp_shutdown,
            clip_read,
            clip_write,
            open_external,
            win_minimize,
            win_toggle_maximize,
            win_close,
            win_drag,
            win_is_maximized,
            theme_get,
            set_theme,
            notify,
            watch::watch_set,
            runner::run_start,
            runner::run_stop,
            runner::node_detect,
            runner::debug_port,
            browser_open_url,
            browser_toggle,
            browser_action,
            browser_state
        ])
        .setup(|app| {
            let dark = app
                .get_window("main")
                .and_then(|w| w.theme().ok())
                .map(|t| matches!(t, Theme::Dark))
                .unwrap_or(true);
            app.manage(ThemeState(Mutex::new(dark)));

            if let Some(window) = app.get_window("main") {
                let handle = app.handle().clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::ThemeChanged(theme) = event {
                        let dark = matches!(theme, &Theme::Dark);
                        if let Some(state) = handle.try_state::<ThemeState>() {
                            *state.0.lock().unwrap() = dark;
                        }
                        let _ = handle.emit("theme:native", dark);
                    }
                });
            }

            hooks::spawn_watcher(app.handle().clone());
            watch::spawn_watcher(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Nexus Terminal")
        .run(|app, event| match event {
            tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. } => {
                if let Some(sessions) = app.try_state::<sessions::SessionManager>() {
                    sessions.kill_all();
                }
                if let Some(lsp) = app.try_state::<lsp::LspManager>() {
                    lsp.shutdown_all();
                }
                if let Some(runner) = app.try_state::<runner::Runner>() {
                    runner.stop_all();
                }
            }
            _ => {}
        });
}
