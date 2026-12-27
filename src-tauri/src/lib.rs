mod storage;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(storage::StorageLock::default())
        .invoke_handler(tauri::generate_handler![
            storage::storage_read,
            storage::storage_write
        ])
        .run(tauri::generate_context!())
        .expect("error while running Surf Slide");
}
