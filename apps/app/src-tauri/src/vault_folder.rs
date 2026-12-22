//! `vault_folder`, `choose_vault_folder` and `forget_vault_folder`: the vault folder the User chose on Windows and Linux
//! (UC-54 step 2, AF-02), kept by crates/mosaic-vault-folder. The folder is picked in the system's dialog, opened here,
//! never named by the page; once it can be read and written, it is kept and admitted to the fs plugin's scope, which
//! otherwise stays as the capabilities set it (capabilities/desktop.json). At every start, `admit_kept` admits the folder
//! kept again. Android picks its folder through the Storage Access Framework plugin instead (plugins/mosaic-vault).

#[cfg(desktop)]
use mosaic_vault_folder::{Choice, KEPT_FILE, KeptFolder};
use tauri::{AppHandle, Runtime};

#[cfg(desktop)]
fn kept<R: Runtime>(app: &AppHandle<R>) -> Option<KeptFolder> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| KeptFolder::new(dir.join(KEPT_FILE)))
}

/// The folder the User chose, if any: the Windows and Linux apps' vault folder in place of Documents/Mosaic.
#[cfg(desktop)]
pub fn chosen<R: Runtime>(app: &AppHandle<R>) -> Option<std::path::PathBuf> {
    kept(app).and_then(|kept| kept.load())
}

/// Admits the folder kept to the fs plugin's scope, with what is in it: at start, before the page opens the vault.
#[cfg(desktop)]
pub fn admit_kept<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_fs::FsExt;
    if let Some(folder) = chosen(app) {
        // A folder that cannot be admitted any more opens nothing: the page says the vault folder cannot be opened.
        let _ = app.fs_scope().allow_directory(&folder, true);
    }
}

#[cfg(desktop)]
#[tauri::command]
pub fn vault_folder<R: Runtime>(app: AppHandle<R>) -> Option<String> {
    chosen(&app).map(|folder| folder.to_string_lossy().into_owned())
}

/// Asks for a folder in the system's dialog; a usable one is kept and admitted to the scope (AF-02 otherwise).
#[cfg(desktop)]
#[tauri::command]
pub async fn choose_vault_folder<R: Runtime>(app: AppHandle<R>) -> Choice {
    use tauri_plugin_dialog::DialogExt;
    use tauri_plugin_fs::FsExt;
    let Some(kept) = kept(&app) else {
        return Choice::Unusable { folder: None };
    };
    let dialog = app.clone();
    // The dialog blocks until the User answers: off the main thread.
    let picked = tauri::async_runtime::spawn_blocking(move || {
        dialog
            .dialog()
            .file()
            .set_title("Choose the vault folder")
            .blocking_pick_folder()
            .and_then(|folder| folder.into_path().ok())
    })
    .await
    .ok()
    .flatten();
    let choice = mosaic_vault_folder::settle(picked, &kept);
    if let Choice::Chosen { folder } = &choice
        && app.fs_scope().allow_directory(folder, true).is_err()
    {
        let _ = kept.forget();
        return Choice::Unusable {
            folder: Some(folder.clone()),
        };
    }
    choice
}

/// Forgets the folder kept: Documents/Mosaic is the vault folder again.
#[cfg(desktop)]
#[tauri::command]
pub fn forget_vault_folder<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    match kept(&app) {
        Some(kept) => kept.forget().map_err(|_| "failed".to_string()),
        None => Ok(()),
    }
}

/// Android's vault folder is the Storage Access Framework plugin's: the shell keeps none.
#[cfg(mobile)]
#[tauri::command]
pub fn vault_folder<R: Runtime>(_app: AppHandle<R>) -> Option<String> {
    None
}

#[cfg(mobile)]
#[tauri::command]
pub async fn choose_vault_folder<R: Runtime>(_app: AppHandle<R>) -> serde_json::Value {
    serde_json::json!({ "kind": "cancelled" })
}

#[cfg(mobile)]
#[tauri::command]
pub fn forget_vault_folder<R: Runtime>(_app: AppHandle<R>) -> Result<(), String> {
    Ok(())
}
