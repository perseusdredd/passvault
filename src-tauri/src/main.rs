#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{fs, path::PathBuf};
use tauri::Manager;

fn store_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("vault-store.json"))
}

/// The whole chrome.storage.local emulation as one JSON string ("{}" when absent). Contents are
/// already encrypted by the vault layer; this only persists them.
#[tauri::command]
fn load_store(app: tauri::AppHandle) -> Result<String, String> {
    match fs::read_to_string(store_path(&app)?) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok("{}".into()),
        Err(e) => Err(e.to_string()),
    }
}

/// Atomic write (temp file + rename) so a crash never leaves a half-written vault.
#[tauri::command(async)] // off the main thread: the write waits for the disk
fn save_store(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let path = store_path(&app)?;
    replace_file(&path, data.as_bytes()).map_err(|e| e.to_string())
}

/// Write next to `path`, flush to the disk, then swap in. Antivirus or a backup tool may hold the old file
/// for a moment, so the swap is retried for about a second.
fn replace_file(path: &std::path::Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = path.with_extension("json.tmp");
    let mut f = fs::File::create(&tmp)?;
    f.write_all(data)?;
    f.sync_all()?;
    drop(f);
    let mut last = fs::rename(&tmp, path);
    for _ in 0..10 {
        if last.is_ok() { break; }
        std::thread::sleep(std::time::Duration::from_millis(100));
        last = fs::rename(&tmp, path);
    }
    last
}

/// Backup file names are only ever `PassVault-YYYY-MM-DD.json`; anything else is refused (no paths).
fn is_backup_name(n: &str) -> bool {
    let b = n.as_bytes();
    n.len() == 25 && n.starts_with("PassVault-") && n.ends_with(".json")
        && b[10..20].iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })
}

/// Backups to delete so only the newest `keep` remain (ISO dates sort by name).
fn backups_to_prune(mut names: Vec<String>, keep: usize) -> Vec<String> {
    names.retain(|n| is_backup_name(n));
    names.sort();
    let n = names.len().saturating_sub(keep);
    names.truncate(n);
    names
}

/// Daily encrypted backup (already encrypted by the shim) into Documents\PassVault Backups, keep last 7.
#[tauri::command]
fn write_backup(app: tauri::AppHandle, name: String, data: String) -> Result<(), String> {
    if !is_backup_name(&name) { return Err("bad backup name".into()); }
    let dir = app.path().document_dir().map_err(|e| e.to_string())?.join("PassVault Backups");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{name}.tmp"));
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    fs::rename(&tmp, dir.join(&name)).map_err(|e| e.to_string())?;
    let names = fs::read_dir(&dir).map_err(|e| e.to_string())?
        .filter_map(|e| e.ok()?.file_name().into_string().ok()).collect();
    for old in backups_to_prune(names, 7) { let _ = fs::remove_file(dir.join(old)); }
    Ok(())
}

/// Windows Hello via KeyCredentialManager. WebAuthn's PRF extension is NOT supported by the Windows
/// platform authenticator, so we sign a challenge with a Hello-gated key instead (RSA PKCS#1 v1.5 is
/// deterministic, so the same challenge always yields the same signature -> same derived key).
#[cfg(windows)]
mod hello {
    use sha2::{Digest, Sha256};
    use windows::{
        core::{Array, HSTRING},
        Security::Credentials::{KeyCredentialCreationOption, KeyCredentialManager, KeyCredentialStatus},
        Security::Cryptography::CryptographicBuffer,
    };

    const NAME: &str = "PassVault";
    fn e(x: windows::core::Error) -> String { x.message() }
    fn status(s: KeyCredentialStatus) -> Result<(), String> {
        match s {
            KeyCredentialStatus::Success => Ok(()),
            KeyCredentialStatus::UserCanceled => Err("cancelled".into()),
            KeyCredentialStatus::NotFound | KeyCredentialStatus::UserPrefersPassword => Err("unsupported".into()),
            other => Err(format!("hello status {}", other.0)),
        }
    }

    pub fn available() -> bool {
        KeyCredentialManager::IsSupportedAsync().and_then(|o| o.join()).unwrap_or(false)
    }
    pub fn enroll() -> Result<(), String> {
        let r = KeyCredentialManager::RequestCreateAsync(&HSTRING::from(NAME), KeyCredentialCreationOption::ReplaceExisting)
            .map_err(e)?.join().map_err(e)?;
        status(r.Status().map_err(e)?)
    }
    pub fn sign(challenge: &[u8]) -> Result<Vec<u8>, String> {
        let open = KeyCredentialManager::OpenAsync(&HSTRING::from(NAME)).map_err(e)?.join().map_err(e)?;
        status(open.Status().map_err(e)?)?;
        let cred = open.Credential().map_err(e)?;
        let buf = CryptographicBuffer::CreateFromByteArray(challenge).map_err(e)?;
        let signed = cred.RequestSignAsync(&buf).map_err(e)?.join().map_err(e)?;
        status(signed.Status().map_err(e)?)?;
        let mut bytes = Array::<u8>::new();
        CryptographicBuffer::CopyToByteArray(&signed.Result().map_err(e)?, &mut bytes).map_err(e)?;
        Ok(Sha256::digest(bytes.as_slice()).to_vec())
    }
    pub fn remove() { let _ = KeyCredentialManager::DeleteAsync(&HSTRING::from(NAME)).and_then(|o| o.join()); }
}

// Async commands run off the UI thread; Hello prompts need a thread that may block.
#[tauri::command]
async fn hello_available() -> bool {
    #[cfg(windows)] { tauri::async_runtime::spawn_blocking(hello::available).await.unwrap_or(false) }
    #[cfg(not(windows))] { false }
}
#[tauri::command]
async fn hello_enroll() -> Result<(), String> {
    #[cfg(windows)] { tauri::async_runtime::spawn_blocking(hello::enroll).await.map_err(|e| e.to_string())? }
    #[cfg(not(windows))] { Err("unsupported".into()) }
}
#[tauri::command]
async fn hello_sign(challenge: Vec<u8>) -> Result<Vec<u8>, String> {
    #[cfg(windows)] { tauri::async_runtime::spawn_blocking(move || hello::sign(&challenge)).await.map_err(|e| e.to_string())? }
    #[cfg(not(windows))] { let _ = challenge; Err("unsupported".into()) }
}
#[tauri::command]
async fn hello_remove() {
    #[cfg(windows)] { let _ = tauri::async_runtime::spawn_blocking(hello::remove).await; }
}

/// Inputs for the desktop shim's chrome.idle emulation and clipboard clearing (the extension uses
/// chrome.idle and an offscreen document; neither exists in a webview).
#[cfg(windows)]
mod system {
    use windows::core::PWSTR;
    use windows::Win32::{
        Foundation::{GlobalFree, HANDLE, HWND},
        System::DataExchange::{CloseClipboard, EmptyClipboard, GetClipboardSequenceNumber, OpenClipboard, RegisterClipboardFormatW, SetClipboardData},
        System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE},
        System::RemoteDesktop::{
            WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW, WTS_CURRENT_SERVER_HANDLE,
            WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK,
        },
        System::SystemInformation::{GetTickCount, GetTickCount64},
        System::WindowsProgramming::QueryUnbiasedInterruptTime,
        UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
    };

    /// Seconds since the last keyboard/mouse input anywhere in the session.
    pub fn idle_secs() -> u64 {
        let mut lii = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
        if !unsafe { GetLastInputInfo(&mut lii) }.as_bool() { return 0; }
        (unsafe { GetTickCount() }.wrapping_sub(lii.dwTime) / 1000) as u64
    }

    /// Whether the Windows session is locked (Win+L, lock screen after sleep).
    pub fn locked() -> bool {
        let (mut buf, mut len) = (PWSTR::null(), 0u32);
        unsafe {
            if WTSQuerySessionInformationW(Some(WTS_CURRENT_SERVER_HANDLE), WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut buf, &mut len).is_err()
                || buf.is_null()
            {
                return false;
            }
            let info = &*(buf.0 as *const WTSINFOEXW);
            let locked = info.Level == 1 && info.Data.WTSInfoExLevel1.SessionFlags as u32 == WTS_SESSIONSTATE_LOCK;
            WTSFreeMemory(buf.0 as _);
            locked
        }
    }

    /// Total ms spent in sleep/hibernation since boot: tick count includes it, unbiased interrupt time doesn't.
    pub fn asleep_ms() -> u64 {
        let mut unbiased = 0u64;
        unsafe {
            let _ = QueryUnbiasedInterruptTime(&mut unbiased);
            GetTickCount64().saturating_sub(unbiased / 10_000)
        }
    }

    /// Empty the system clipboard. Retries briefly: clipboard managers hold it open for a moment.
    pub fn clear_clipboard() -> Result<(), String> {
        for _ in 0..10 {
            if unsafe { OpenClipboard(None) }.is_ok() {
                let r = unsafe { EmptyClipboard() }.map_err(|e| e.message());
                let _ = unsafe { CloseClipboard() };
                return r;
            }
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        Err("clipboard busy".into())
    }

    /// Clipboard state right after our last copy; 0 = nothing of ours to clear.
    static COPIED: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

    /// The timed clear (or the one on lock): what the user copied since then, here or in another program, is not ours.
    /// 0 = our copy went through the WebView fallback, so nobody can tell: clear.
    pub fn clear_secret() -> Result<(), String> {
        let ours = COPIED.load(std::sync::atomic::Ordering::SeqCst);
        if ours != 0 && ours != unsafe { GetClipboardSequenceNumber() } { return Ok(()); }
        clear_clipboard()
    }

    /// On quit the timed clear never runs: empty the clipboard now if it still holds what we put there.
    pub fn clear_own_copy() {
        let ours = COPIED.load(std::sync::atomic::Ordering::SeqCst);
        if ours != 0 && ours == unsafe { GetClipboardSequenceNumber() } { let _ = clear_clipboard(); }
    }

    /// Hand `bytes` to the open clipboard under `format`; the system owns the memory on success.
    unsafe fn set_data(format: u32, bytes: &[u8]) -> Result<(), String> {
        let h = unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1)) }.map_err(|e| e.message())?;
        let p = unsafe { GlobalLock(h) } as *mut u8;
        if p.is_null() { let _ = unsafe { GlobalFree(Some(h)) }; return Err("GlobalLock failed".into()); }
        unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), p, bytes.len()) };
        let _ = unsafe { GlobalUnlock(h) };
        if let Err(e) = unsafe { SetClipboardData(format, Some(HANDLE(h.0))) } {
            let _ = unsafe { GlobalFree(Some(h)) };
            return Err(e.message());
        }
        Ok(())
    }

    /// Put text on the clipboard marked so Windows keeps it out of clipboard history (Win+V),
    /// cloud clipboard and clipboard monitors. Empty text just empties the clipboard.
    /// `owner` is our window handle: with a NULL owner, EmptyClipboard leaves no owner and SetClipboardData may fail.
    pub fn write_secret(owner: isize, text: &str) -> Result<(), String> {
        const CF_UNICODETEXT: u32 = 13;
        for _ in 0..10 {
            if unsafe { OpenClipboard(Some(HWND(owner as _))) }.is_ok() {
                let r = (|| unsafe {
                    EmptyClipboard().map_err(|e| e.message())?;
                    if text.is_empty() { return Ok(()); }
                    let utf16: Vec<u8> = text.encode_utf16().chain(std::iter::once(0)).flat_map(u16::to_le_bytes).collect();
                    set_data(CF_UNICODETEXT, &utf16)?;
                    let zero = 0u32.to_le_bytes();
                    set_data(RegisterClipboardFormatW(windows::core::w!("ExcludeClipboardContentFromMonitorProcessing")), &zero)?;
                    set_data(RegisterClipboardFormatW(windows::core::w!("CanIncludeInClipboardHistory")), &zero)?;
                    set_data(RegisterClipboardFormatW(windows::core::w!("CanUploadToCloudClipboard")), &zero)
                })();
                let _ = unsafe { CloseClipboard() };
                let now = if text.is_empty() || r.is_err() { 0 } else { unsafe { GetClipboardSequenceNumber() } };
                COPIED.store(now, std::sync::atomic::Ordering::SeqCst);
                return r;
            }
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        COPIED.store(0, std::sync::atomic::Ordering::SeqCst); // the WebView writes this one
        Err("clipboard busy".into())
    }
}

/// "Start with Windows": a per-user Run value that launches the exe hidden in the tray.
#[cfg(windows)]
mod autostart {
    use windows::core::{w, PCWSTR};
    use windows::Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS},
        System::Registry::{
            RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
            KEY_QUERY_VALUE, KEY_SET_VALUE, REG_SZ,
        },
    };
    const RUN: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    const NAME: PCWSTR = w!("PassVault");

    fn with_run_key<T>(f: impl FnOnce(HKEY) -> Result<T, String>) -> Result<T, String> {
        let mut key = HKEY::default();
        let rc = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, RUN, None, KEY_QUERY_VALUE | KEY_SET_VALUE, &mut key) };
        if rc != ERROR_SUCCESS { return Err(format!("open Run key: {}", rc.0)); }
        let r = f(key);
        let _ = unsafe { RegCloseKey(key) };
        r
    }

    pub fn enabled() -> Result<bool, String> {
        with_run_key(|key| {
            let rc = unsafe { RegQueryValueExW(key, NAME, None, None, None, None) };
            if rc == ERROR_SUCCESS { Ok(true) } else if rc == ERROR_FILE_NOT_FOUND { Ok(false) } else { Err(format!("query: {}", rc.0)) }
        })
    }

    pub fn set(on: bool) -> Result<(), String> {
        with_run_key(|key| {
            if !on {
                let rc = unsafe { RegDeleteValueW(key, NAME) };
                return if rc == ERROR_SUCCESS || rc == ERROR_FILE_NOT_FOUND { Ok(()) } else { Err(format!("delete: {}", rc.0)) };
            }
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let cmd = super::autostart_command(&exe.to_string_lossy());
            let data: Vec<u8> = cmd.encode_utf16().chain(std::iter::once(0)).flat_map(u16::to_le_bytes).collect();
            let rc = unsafe { RegSetValueExW(key, NAME, None, REG_SZ, Some(&data)) };
            if rc == ERROR_SUCCESS { Ok(()) } else { Err(format!("set: {}", rc.0)) }
        })
    }
}

/// Run-key command line: quoted exe path (spaces) plus the flag that keeps the window in the tray.
fn autostart_command(exe: &str) -> String { format!("\"{exe}\" {HIDDEN_FLAG}") }
const HIDDEN_FLAG: &str = "--hidden";

/// Only plain web links leave the app (no file:, shell: or other handlers, no quotes or spaces).
fn is_web_url(u: &str) -> bool {
    let l = u.to_ascii_lowercase();
    (l.starts_with("https://") || l.starts_with("http://")) && u.len() <= 2048
        && !u.chars().any(|c| c.is_control() || c.is_whitespace() || c == '"')
}

/// Open a website in the default browser: WebView2 refuses target=_blank windows when no handler is set.
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !is_web_url(&url) { return Err("only http(s) links open".into()); }
    #[cfg(windows)]
    {
        use windows::core::{w, HSTRING, PCWSTR};
        use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let r = unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(url.as_str()), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
        if (r.0 as isize) > 32 { Ok(()) } else { Err(format!("ShellExecute failed: {}", r.0 as isize)) }
    }
    #[cfg(not(windows))] { Err("unsupported".into()) }
}

/// Replace the show/hide hotkey ("ctrl+shift+space" style); empty turns it off. Errors when the
/// accelerator is invalid or another app already owns it.
#[tauri::command]
async fn set_hotkey(app: tauri::AppHandle, accel: String) -> Result<(), String> {
    let Some(gs) = app.try_state::<tauri_plugin_global_shortcut::GlobalShortcut<tauri::Wry>>() else {
        return Err("hotkey plugin unavailable".into());
    };
    gs.unregister_all().map_err(|e| e.to_string())?;
    if accel.trim().is_empty() { return Ok(()); }
    gs.register(accel.trim()).map_err(|e| e.to_string())
}

#[tauri::command]
fn autostart_get() -> Result<bool, String> {
    #[cfg(windows)] { autostart::enabled() }
    #[cfg(not(windows))] { Ok(false) }
}
#[tauri::command]
fn autostart_set(on: bool) -> Result<(), String> {
    #[cfg(windows)] { autostart::set(on) }
    #[cfg(not(windows))] { let _ = on; Err("unsupported".into()) }
}

/// [idle seconds, session locked, ms asleep since boot]; the shim turns these into chrome.idle states.
#[tauri::command]
fn idle_state() -> (u64, bool, u64) {
    #[cfg(windows)] { (system::idle_secs(), system::locked(), system::asleep_ms()) }
    #[cfg(not(windows))] { (0, false, 0) }
}
#[tauri::command]
async fn write_clipboard(window: tauri::WebviewWindow, text: String) -> Result<(), String> {
    #[cfg(windows)] {
        let owner = window.hwnd().map(|h| h.0 as isize).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || system::write_secret(owner, &text)).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))] { let _ = (window, text); Err("unsupported".into()) }
}
#[tauri::command]
async fn clear_clipboard() -> Result<(), String> {
    #[cfg(windows)] { tauri::async_runtime::spawn_blocking(system::clear_secret).await.map_err(|e| e.to_string())? }
    #[cfg(not(windows))] { Err("unsupported".into()) }
}

/// Hotkey / tray click: hide only when the window is already in front, otherwise bring it up.
fn should_hide(visible: bool, focused: bool, minimized: bool) -> bool {
    visible && focused && !minimized
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn toggle_main(app: &tauri::AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let hide = should_hide(
        w.is_visible().unwrap_or(false),
        w.is_focused().unwrap_or(false),
        w.is_minimized().unwrap_or(false),
    );
    if hide { let _ = w.hide(); } else { show_main(app); }
}

/// Tray menu labels (show/hide, lock, quit). Rust cannot see the app's locale setting, so it follows the Windows UI language.
fn tray_labels(turkish: bool) -> (&'static str, &'static str, &'static str) {
    if turkish { ("Göster / Gizle  (Ctrl+Shift+Space)", "Kilitle", "PassVault'tan çık") }
    else { ("Show / Hide  (Ctrl+Shift+Space)", "Lock", "Quit PassVault") }
}

/// The vault lives in the webview: ask it to lock (desktop/main.ts defines the hook).
fn lock_vault(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.eval("window.__pvLock && window.__pvLock()");
    }
}

#[cfg(windows)]
fn ui_is_turkish() -> bool {
    // Primary language id 0x1F = Turkish.
    (unsafe { windows::Win32::Globalization::GetUserDefaultUILanguage() } & 0x3ff) == 0x1f
}
#[cfg(not(windows))]
fn ui_is_turkish() -> bool { false }

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let (show, lock, exit) = tray_labels(ui_is_turkish());
    let toggle = MenuItem::with_id(app, "toggle", show, true, None::<&str>)?;
    let lock = MenuItem::with_id(app, "lock", lock, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", exit, true, None::<&str>)?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("PassVault")
        .menu(&Menu::with_items(app, &[&toggle, &lock, &quit])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "toggle" => toggle_main(app),
            "lock" => lock_vault(app),
            "quit" => {
                save_window(app);
                #[cfg(windows)] system::clear_own_copy();
                app.exit(0)
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                toggle_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
    tray.build(app)?;
    Ok(())
}

/// Size, position and maximized state only: never restore "hidden" (the app may have quit from the tray).
const WINDOW_STATE: tauri_plugin_window_state::StateFlags = tauri_plugin_window_state::StateFlags::SIZE
    .union(tauri_plugin_window_state::StateFlags::POSITION)
    .union(tauri_plugin_window_state::StateFlags::MAXIMIZED);

fn save_window(app: &tauri::AppHandle) {
    use tauri_plugin_window_state::AppHandleExt;
    if let Err(e) = app.save_window_state(WINDOW_STATE) { eprintln!("window state not saved: {e}"); }
}

fn main() {
    tauri::Builder::default()
        // Must be the first plugin: a second launch just surfaces the running window and exits.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        // restores size/position on start (the plugin skips positions no monitor shows)
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(WINDOW_STATE).build())
        .setup(|app| {
            setup_tray(app)?;
            // started by Windows at sign-in: stay in the tray (the window is created hidden in tauri.conf.json)
            if !std::env::args().any(|a| a == HIDDEN_FLAG) {
                if let Some(w) = app.get_webview_window("main") { let _ = w.show(); }
            }
            use tauri_plugin_global_shortcut::ShortcutState;
            // No shortcut here: the page registers the user's choice (set_hotkey) at start, so a hotkey
            // another app owns cannot keep the plugin from loading.
            let hotkey = tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, e| if e.state == ShortcutState::Pressed { toggle_main(app) })
                .build();
            if let Err(e) = app.handle().plugin(hotkey) { eprintln!("global hotkey unavailable: {e}"); }
            Ok(())
        })
        // Close button hides to tray; "Quit" in the tray menu really exits.
        .on_window_event(|w, e| if let tauri::WindowEvent::CloseRequested { api, .. } = e {
            api.prevent_close();
            save_window(w.app_handle()); // closing hides to tray: the moment to remember where the window was
            let _ = w.hide();
        })
        .invoke_handler(tauri::generate_handler![load_store, save_store, hello_available, hello_enroll, hello_sign, hello_remove, idle_state, clear_clipboard, write_clipboard, write_backup, autostart_get, autostart_set, set_hotkey, open_url])
        .run(tauri::generate_context!())
        .expect("error while running PassVault");
}

#[cfg(test)]
mod tests {
    use super::{backups_to_prune, is_backup_name, should_hide};

    #[test]
    fn backup_names_and_pruning() {
        assert!(is_backup_name("PassVault-2026-12-16.json"));
        for bad in ["../PassVault-2026-12-16.json", "PassVault-2026-12-1x.json", "PassVault-2026-12-16.json.tmp", "x.json", "PassVault-2026/12/16.json"] {
            assert!(!is_backup_name(bad), "{bad}");
        }
        let names: Vec<String> = (1..=9).map(|d| format!("PassVault-2026-12-0{d}.json"))
            .chain(["notes.txt".to_string(), "PassVault-2026-12-05.json.tmp".to_string()]).rev().collect();
        assert_eq!(backups_to_prune(names, 7), vec!["PassVault-2026-12-01.json", "PassVault-2026-12-02.json"]);
        assert!(backups_to_prune(vec!["PassVault-2026-12-01.json".into()], 7).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn system_probes_return_sane_values() {
        let (idle, locked, asleep) = super::idle_state();
        eprintln!("idle={idle}s locked={locked} asleep={asleep}ms");
        assert!(idle < 60 * 60 * 24 * 365);
        assert!(asleep < 1000 * 60 * 60 * 24 * 365);
    }

    #[test]
    fn tray_labels_tr_and_en() {
        let (tr, en) = (super::tray_labels(true), super::tray_labels(false));
        assert_ne!(tr.0, en.0);
        assert_ne!(tr.1, en.1);
        assert_ne!(tr.2, en.2);
        eprintln!("ui turkish = {}", super::ui_is_turkish());
    }

    #[test]
    fn hides_only_when_in_front() {
        assert!(should_hide(true, true, false));
        assert!(!should_hide(false, false, false)); // hidden in tray -> show
        assert!(!should_hide(true, false, false)); // behind other windows -> bring up
        assert!(!should_hide(true, true, true)); // minimized -> restore
    }
}
