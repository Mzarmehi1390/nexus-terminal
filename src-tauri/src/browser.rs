//! The built-in browser: its own window with a toolbar webview on top and the
//! page webview below, both driven from Rust.
//!
//! Navigation history is kept here (the toolbar buttons navigate through it), so
//! back and forward work on every platform without relying on platform-specific
//! webview history APIs. The page webview is not part of any Tauri capability:
//! pages loaded in it never get the IPC bridge.

use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Webview, WebviewBuilder, WebviewUrl,
    Window, WindowEvent,
};

const TOOLBAR_H: f64 = 46.0;
const HOME_PAGE: &str = "home.html";
const MAX_HISTORY: usize = 200;

#[derive(Default)]
pub struct BrowserState {
    inner: Mutex<Option<Browser>>,
}

struct Browser {
    window: Window,
    toolbar: Webview,
    page: Webview,
    history: Arc<Mutex<History>>,
}

struct History {
    entries: Vec<String>,
    index: usize,
    home: Option<String>,
    skip_push: bool,
}

impl History {
    fn new() -> Self {
        Self {
            entries: Vec::new(),
            index: 0,
            home: None,
            skip_push: false,
        }
    }

    fn record(&mut self, url: String) {
        if self.home.is_none() && is_home_url(&url) {
            self.home = Some(url.clone());
        }
        if self.entries.get(self.index) == Some(&url) {
            return;
        }
        if self.entries.len() > self.index + 1 {
            self.entries.truncate(self.index + 1);
        }
        self.entries.push(url);
        self.index = self.entries.len() - 1;
        if self.entries.len() > MAX_HISTORY {
            let drop = self.entries.len() - MAX_HISTORY;
            self.entries.drain(..drop);
            self.index = self.entries.len().saturating_sub(1);
        }
    }
}

fn is_home_url(url: &str) -> bool {
    url.ends_with("/home.html")
}

fn allowed_url(url: &tauri::Url) -> bool {
    matches!(
        url.scheme(),
        "http" | "https" | "tauri" | "about" | "data" | "blob"
    )
}

fn state_json(history: &Arc<Mutex<History>>) -> Value {
    let h = history.lock().unwrap();
    let current = h.entries.get(h.index).cloned().unwrap_or_default();
    let shown = if current.is_empty() || is_home_url(&current) {
        String::new()
    } else {
        current
    };
    serde_json::json!({
        "url": shown,
        "canBack": h.index > 0,
        "canFwd": h.index + 1 < h.entries.len(),
    })
}

fn push_state(toolbar: &Webview, history: &Arc<Mutex<History>>) {
    let state = state_json(history);
    let script = format!("window.__browserState && window.__browserState({state})");
    let _ = toolbar.eval(script);
}

/// Applies the app's forced theme to the browser toolbar when it is open.
pub fn apply_theme(app: &AppHandle, dark: bool) {
    let toolbar = {
        let state = app.state::<BrowserState>();
        let guard = state.inner.lock().unwrap();
        guard.as_ref().map(|b| b.toolbar.clone())
    };
    if let Some(toolbar) = toolbar {
        let mode = if dark { "dark" } else { "light" };
        let _ = toolbar.eval(format!(
            "window.__browserTheme && window.__browserTheme('{mode}')"
        ));
    }
}

pub async fn toggle(app: AppHandle) -> Result<String, String> {
    let existing = {
        let state = app.state::<BrowserState>();
        let mut guard = state.inner.lock().unwrap();
        guard.take()
    };
    if let Some(browser) = existing {
        let _ = browser.window.close();
        return Ok("closed".into());
    }
    create(&app)?;
    Ok("open".into())
}

/// Opens a local or web address in the built-in browser, creating its window
/// when it is not open yet.
pub fn open_url(app: &AppHandle, raw: &str) -> Result<(), String> {
    let url = validate_url(raw)?;
    let is_open = {
        let state = app.state::<BrowserState>();
        let guard = state.inner.lock().unwrap();
        guard.is_some()
    };
    if !is_open {
        create(app)?;
    }
    action(app, "navigate", Some(url))
}

fn create(app: &AppHandle) -> Result<(), String> {
    let window = Window::builder(app, "browser")
        .title("Nexus Browser")
        .inner_size(1080.0, 760.0)
        .min_inner_size(620.0, 420.0)
        .visible(false)
        .build()
        .map_err(|e| format!("Cannot open the browser window: {e}"))?;

    let size = window.inner_size().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let width = (size.width as f64 / scale).max(320.0);
    let height = (size.height as f64 / scale).max(240.0);

    let history = Arc::new(Mutex::new(History::new()));

    let toolbar = window
        .add_child(
            WebviewBuilder::new("browser-toolbar", WebviewUrl::App("browser.html".into())),
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(width, TOOLBAR_H),
        )
        .map_err(|e| format!("Cannot create the browser toolbar: {e}"))?;

    let hist_for_nav = Arc::clone(&history);
    let toolbar_for_nav = toolbar.clone();
    let page = window
        .add_child(
            WebviewBuilder::new(
                "browser-page",
                WebviewUrl::App(HOME_PAGE.into()),
            )
            .on_navigation(move |url| {
                if !allowed_url(url) {
                    return false;
                }
                let target = url.as_str().to_string();
                {
                    let mut h = hist_for_nav.lock().unwrap();
                    if h.skip_push {
                        h.skip_push = false;
                    } else {
                        h.record(target);
                    }
                }
                push_state(&toolbar_for_nav, &hist_for_nav);
                true
            })
            .on_new_window(|url, _features| {
                if matches!(url.scheme(), "http" | "https") {
                    let _ = open::that(url.as_str());
                }
                tauri::webview::NewWindowResponse::Deny
            }),
            LogicalPosition::new(0.0, TOOLBAR_H),
            LogicalSize::new(width, (height - TOOLBAR_H).max(1.0)),
        )
        .map_err(|e| format!("Cannot create the browser page: {e}"))?;

    // Keep the two webviews laid out as the window resizes, and clear the state
    // when the user closes the browser window.
    let win_for_events = window.clone();
    let toolbar_for_events = toolbar.clone();
    let page_for_events = page.clone();
    let app_for_events = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Resized(new_size) => {
            let scale = win_for_events.scale_factor().unwrap_or(1.0);
            let w = (new_size.width as f64 / scale).max(1.0);
            let h = (new_size.height as f64 / scale).max(1.0);
            let _ = toolbar_for_events.set_position(LogicalPosition::new(0.0, 0.0));
            let _ = toolbar_for_events.set_size(LogicalSize::new(w, TOOLBAR_H));
            let _ = page_for_events.set_position(LogicalPosition::new(0.0, TOOLBAR_H));
            let _ = page_for_events.set_size(LogicalSize::new(w, (h - TOOLBAR_H).max(1.0)));
        }
        WindowEvent::Destroyed => {
            {
                let state = app_for_events.state::<BrowserState>();
                let mut guard = state.inner.lock().unwrap();
                *guard = None;
            }
            let _ = app_for_events.emit("browser:closed", ());
        }
        _ => {}
    });

    {
        let state = app.state::<BrowserState>();
        let mut guard = state.inner.lock().unwrap();
        *guard = Some(Browser {
            window: window.clone(),
            toolbar: toolbar.clone(),
            page: page.clone(),
            history,
        });
    }

    let _ = window.show();
    let _ = page.set_focus();
    let current_history = {
        let state = app.state::<BrowserState>();
        let guard = state.inner.lock().unwrap();
        (*guard)
            .as_ref()
            .map(|b| Arc::clone(&b.history))
            .unwrap_or_else(|| Arc::new(Mutex::new(History::new())))
    };
    push_state(&toolbar, &current_history);
    Ok(())
}

fn navigate(page: &Webview, url: &str) -> Result<(), String> {
    let parsed: tauri::Url = url.parse().map_err(|_| "Invalid address".to_string())?;
    page.navigate(parsed).map_err(|e| e.to_string())
}

fn validate_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > 2048 {
        return Err("Invalid address".into());
    }
    let parsed: tauri::Url = raw.parse().map_err(|_| "Invalid address".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("Only http and https addresses can be opened".into());
    }
    Ok(parsed.to_string())
}

pub fn action(app: &AppHandle, action: &str, arg: Option<String>) -> Result<(), String> {
    if action == "close" {
        let window = {
            let state = app.state::<BrowserState>();
            let guard = state.inner.lock().unwrap();
            (*guard).as_ref().map(|b| b.window.clone())
        };
        if let Some(window) = window {
            let _ = window.close();
        }
        return Ok(());
    }

    let state = app.state::<BrowserState>();
    let guard = state.inner.lock().unwrap();
    let Some(browser) = (*guard).as_ref() else {
        return Err("Browser is not open".into());
    };

    match action {
        "back" => {
            let target = {
                let mut h = browser.history.lock().unwrap();
                if h.index > 0 {
                    h.index -= 1;
                    h.skip_push = true;
                    h.entries.get(h.index).cloned()
                } else {
                    None
                }
            };
            if let Some(url) = target {
                navigate(&browser.page, &url)?;
            }
        }
        "forward" => {
            let target = {
                let mut h = browser.history.lock().unwrap();
                if h.index + 1 < h.entries.len() {
                    h.index += 1;
                    h.skip_push = true;
                    h.entries.get(h.index).cloned()
                } else {
                    None
                }
            };
            if let Some(url) = target {
                navigate(&browser.page, &url)?;
            }
        }
        "reload" => {
            let _ = browser.page.reload();
        }
        "home" => {
            let target = {
                let h = browser.history.lock().unwrap();
                h.home.clone().or_else(|| h.entries.first().cloned())
            };
            if let Some(url) = target {
                browser.history.lock().unwrap().skip_push = false;
                navigate(&browser.page, &url)?;
            }
        }
        "navigate" => {
            let url = validate_url(&arg.unwrap_or_default())?;
            browser.history.lock().unwrap().skip_push = false;
            navigate(&browser.page, &url)?;
        }
        _ => return Err("Unknown browser action".into()),
    }

    push_state(&browser.toolbar, &browser.history);
    Ok(())
}

pub fn state(app: &AppHandle) -> Result<Value, String> {
    let state = app.state::<BrowserState>();
    let guard = state.inner.lock().unwrap();
    match (*guard).as_ref() {
        Some(browser) => Ok(state_json(&browser.history)),
        None => Err("Browser is not open".into()),
    }
}
