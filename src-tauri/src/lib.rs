mod storage;

#[cfg(mobile)]
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(storage::StorageLock::default())
        .setup(|_app| {
            #[cfg(mobile)]
            if let Some(window) = _app.get_webview_window("main") {
                window.set_fullscreen(true)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            storage::storage_read,
            storage::storage_write
        ])
        .run(tauri::generate_context!())
        .expect("error while running Surf Slide");
}
