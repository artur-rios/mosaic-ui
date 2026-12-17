//! `open_vault_file`: opens a file of the vault with the system's app for it (UC-23 AF-03), on Windows and Linux. The
//! page names the file by its vault path; the shell finds the vault folder itself, as the page does: the folder the
//! User chose (vault_folder.rs), or Documents/Mosaic (apps/app/src/platform/tauri/tauri-platform.ts, desktopVaultFolder);
//! and crates/mosaic-open refuses anything that is not a file of it, and programs. A failure is answered as its code
//! only.

use mosaic_open::OpenError;
use tauri::{AppHandle, Runtime};

/// The Windows and Linux apps' vault folder: the one the User chose (UC-54), or Mosaic in the Documents folder, or in
/// the home folder's Documents where the system names none.
#[cfg(desktop)]
fn vault_folder<R: Runtime>(app: &AppHandle<R>) -> Result<std::path::PathBuf, OpenError> {
    use tauri::Manager;
    if let Some(chosen) = crate::vault_folder::chosen(app) {
        return Ok(chosen);
    }
    let documents = app
        .path()
        .document_dir()
        .or_else(|_| app.path().home_dir().map(|home| home.join("Documents")))
        .map_err(|_| OpenError::Failed)?;
    Ok(documents.join("Mosaic"))
}

#[cfg(desktop)]
#[tauri::command]
pub fn open_vault_file<R: Runtime>(app: AppHandle<R>, path: String) -> Result<(), OpenError> {
    use tauri_plugin_opener::OpenerExt;
    let file = mosaic_open::vault_file(&vault_folder(&app)?, &path)?;
    app.opener()
        .open_path(file.to_string_lossy(), None::<&str>)
        .map_err(|_| OpenError::Failed)
}

/// Android hands a file to another app through the vault plugin (`plugin:mosaic-vault|open_file`), with its bytes.
#[cfg(mobile)]
#[tauri::command]
pub fn open_vault_file<R: Runtime>(_app: AppHandle<R>, _path: String) -> Result<(), OpenError> {
    Err(OpenError::Failed)
}

/// `open_billing_page`: opens the payment provider's checkout (UC-72 step 3) or customer area (UC-74 step 1) in the
/// system's browser, on every platform. The page passes the address the server answered; crates/mosaic-open opens only
/// an https address on a host name, and refuses any other (`invalid-url`). The address is never logged. A failure is
/// answered as its code only.
#[tauri::command]
pub fn open_billing_page<R: Runtime>(app: AppHandle<R>, url: String) -> Result<(), OpenError> {
    use tauri_plugin_opener::OpenerExt;
    let page = mosaic_open::billing::billing_url(&url)?;
    app.opener()
        .open_url(page, None::<&str>)
        .map_err(|_| OpenError::Failed)
}
