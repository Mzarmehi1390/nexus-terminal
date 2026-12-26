//! Windows console host for terminal sessions.
//!
//! The in-box ConPTY of Windows 10 drops the mouse-tracking modes (`?1000h`,
//! `?1006h`) that a child program writes to its output, so TUI applications
//! never learn that the terminal can send mouse input. The OpenConsole build
//! from Windows Terminal fixes this. portable-pty sideloads `conpty.dll` when
//! it is next to the executable, so the two files are embedded here and
//! unpacked into the app's local data folder: that also makes the portable
//! single-file build work. Both files are from Microsoft Terminal (MIT); see
//! `third_party/conpty/README.md`.

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryW(name: *const u16) -> *mut std::ffi::c_void;
}

#[cfg(windows)]
pub fn install() {
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};

    const CONPTY_DLL: &[u8] = include_bytes!("../third_party/conpty/win10-x64/conpty.dll");
    const OPEN_CONSOLE: &[u8] = include_bytes!("../third_party/conpty/win10-x64/OpenConsole.exe");

    fn unpack(path: &Path, bytes: &[u8]) {
        if let Ok(meta) = std::fs::metadata(path) {
            if meta.len() == bytes.len() as u64 {
                return;
            }
        }
        let _ = std::fs::write(path, bytes);
    }

    // The folder matches the app identifier in tauri.conf.json, so the
    // uninstaller removes it together with the rest of the app's data.
    let root = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("app.nexus.terminal")
        .join("conpty");
    if std::fs::create_dir_all(&root).is_err() {
        return;
    }
    let dll = root.join("conpty.dll");
    unpack(&root.join("OpenConsole.exe"), OPEN_CONSOLE);
    unpack(&dll, CONPTY_DLL);

    // Loading the DLL by its full path makes portable-pty's later
    // LoadLibrary("conpty.dll") reuse this module instead of the in-box one.
    let wide: Vec<u16> = dll
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        LoadLibraryW(wide.as_ptr());
    }
}

#[cfg(not(windows))]
pub fn install() {}
