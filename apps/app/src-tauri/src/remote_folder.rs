//! `remote_folder`, `choose_remote_folder` and `forget_remote_folder`: the folder another program syncs the vault
//! through on Windows and Linux (UC-56 step 1), kept by crates/mosaic-vault-folder beside the vault folder's choice. The
//! folder is picked in the system's dialog, opened here, never named by the page; it is refused when it is the vault
//! folder, inside it or holding it, and once it can be read and written, kept and admitted to the fs plugin's scope.
//! At every start, `admit_kept` admits the folder kept again.

#[cfg(desktop)]
use mosaic_vault_folder::{Choice, KeptFolder, REMOTE_KEPT_FILE};
use tauri::{AppHandle, Runtime};

#[cfg(desktop)]
fn kept<R: Runtime>(app: &AppHandle<R>) -> Option<KeptFolder> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| KeptFolder::new(dir.join(REMOTE_KEPT_FILE)))
}

/// Admits the remote folder kept to the fs plugin's scope, with what is in it: at start, before the page syncs.
#[cfg(desktop)]
pub fn admit_kept<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_fs::FsExt;
    if let Some(folder) = kept(app).and_then(|kept| kept.load()) {
        // A folder that cannot be admitted any more syncs nothing: the page says the remote folder cannot be reached.
        let _ = app.fs_scope().allow_directory(&folder, true);
    }
}

#[cfg(desktop)]
#[tauri::command]
pub fn remote_folder<R: Runtime>(app: AppHandle<R>) -> Option<String> {
    kept(&app)
        .and_then(|kept| kept.load())
        .map(|folder| folder.to_string_lossy().into_owned())
}

/// Asks for a folder in the system's dialog; one apart from `vault` (the vault folder, as the page opened it) that can
/// be read and written is kept and admitted to the scope.
#[cfg(desktop)]
#[tauri::command]
pub async fn choose_remote_folder<R: Runtime>(app: AppHandle<R>, vault: String) -> Choice {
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
            .set_title("Choose the folder to sync through")
            .blocking_pick_folder()
            .and_then(|folder| folder.into_path().ok())
    })
    .await
    .ok()
    .flatten();
    let choice = mosaic_vault_folder::settle_remote(picked, std::path::Path::new(&vault), &kept);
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

/// Forgets the remote folder kept: the folder held something else, or the vault moved away from it.
#[cfg(desktop)]
#[tauri::command]
pub fn forget_remote_folder<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    match kept(&app) {
        Some(kept) => kept.forget().map_err(|_| "failed".to_string()),
        None => Ok(()),
    }
}

/// Android syncs through no folder (UC-56 is the Windows and Linux apps' and the CLI's).
#[cfg(mobile)]
#[tauri::command]
pub fn remote_folder<R: Runtime>(_app: AppHandle<R>) -> Option<String> {
    None
}

#[cfg(mobile)]
#[tauri::command]
pub async fn choose_remote_folder<R: Runtime>(_app: AppHandle<R>, _vault: String) -> serde_json::Value {
    serde_json::json!({ "kind": "cancelled" })
}

#[cfg(mobile)]
#[tauri::command]
pub fn forget_remote_folder<R: Runtime>(_app: AppHandle<R>) -> Result<(), String> {
    Ok(())
}
