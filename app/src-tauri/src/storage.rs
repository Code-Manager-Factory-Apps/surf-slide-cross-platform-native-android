use std::io::Write;
use std::sync::Mutex;
use tauri::Manager;

const MAX_STORE_BYTES: usize = 512 * 1024;
const STORE_FILE: &str = "surf-slide-store.json";

#[derive(Default)]
pub struct StorageLock(Mutex<()>);

fn validate_store(value: &serde_json::Value) -> Result<(), String> {
    let object = value
        .as_object()
        .ok_or_else(|| "storage document must be a JSON object".to_owned())?;

    // The store is a versioned object so clients can evolve its contents without
    // introducing user-controlled paths or accepting arbitrary top-level JSON.
    if let Some(version) = object.get("version") {
        if !version.is_u64() || version.as_u64() != Some(1) {
            return Err("storage version must be the integer 1".to_owned());
        }
    }
    if let Some(stats) = object.get("stats") {
        if !stats.is_object() {
            return Err("stats must be a JSON object".to_owned());
        }
    }
    if let Some(muted) = object.get("muted") {
        if !muted.is_boolean() {
            return Err("muted must be a boolean".to_owned());
        }
    }
    if let Some(ghost_runs) = object.get("ghostRuns") {
        if !ghost_runs.is_array() {
            return Err("ghostRuns must be a JSON array".to_owned());
        }
        if ghost_runs.as_array().is_some_and(|runs| runs.len() > 2) {
            return Err("ghostRuns may contain at most two runs".to_owned());
        }
    }
    Ok(())
}

fn store_path<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<std::path::PathBuf, String> {
    let directory = app.path().app_data_dir().map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory.join(STORE_FILE))
}

#[tauri::command]
pub fn storage_read(
    app: tauri::AppHandle,
    lock: tauri::State<'_, StorageLock>,
) -> Result<serde_json::Value, String> {
    let _guard = lock.0.lock().map_err(|_| "storage lock poisoned".to_owned())?;
    let path = store_path(&app)?;
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(serde_json::json!({"version": 1}));
        }
        Err(error) => return Err(error.to_string()),
    };
    if bytes.len() > MAX_STORE_BYTES {
        return Err("stored document exceeds the 512 KB limit".to_owned());
    }
    let value: serde_json::Value = serde_json::from_slice(&bytes)
        .map_err(|error| format!("stored document is malformed JSON: {error}"))?;
    validate_store(&value)?;
    Ok(value)
}

#[tauri::command]
pub fn storage_write(
    app: tauri::AppHandle,
    lock: tauri::State<'_, StorageLock>,
    data: serde_json::Value,
) -> Result<(), String> {
    let _guard = lock.0.lock().map_err(|_| "storage lock poisoned".to_owned())?;
    validate_store(&data)?;
    let encoded = serde_json::to_vec(&data).map_err(|error| error.to_string())?;
    if encoded.len() > MAX_STORE_BYTES {
        return Err("storage document exceeds the 512 KB limit".to_owned());
    }
    let path = store_path(&app)?;
    let parent = path.parent().ok_or_else(|| "invalid storage directory".to_owned())?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
    temporary.write_all(&encoded).map_err(|error| error.to_string())?;
    temporary.as_file().sync_all().map_err(|error| error.to_string())?;
    temporary.persist(&path).map_err(|error| error.error.to_string())?;
    if let Ok(directory) = std::fs::File::open(parent) {
        let _ = directory.sync_all();
    }
    Ok(())
}
