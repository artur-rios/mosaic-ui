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

/// `open_checkout`: opens Paddle's checkout in the system's browser (UC-72 step 3), on every platform. The page passes
/// the address the server answered; crates/mosaic-open opens only an https address of a Paddle transaction, and
/// refuses any other (`invalid-url`). A failure is answered as its code only.
#[tauri::command]
pub fn open_checkout<R: Runtime>(app: AppHandle<R>, url: String) -> Result<(), OpenError> {
    use tauri_plugin_opener::OpenerExt;
    let checkout = mosaic_open::checkout::checkout_url(&url)?;
    app.opener()
        .open_url(checkout, None::<&str>)
        .map_err(|_| OpenError::Failed)
}

/// `open_portal`: opens Paddle's customer portal in the system's browser (UC-74 step 1), on every platform. The page
/// passes a link the server answered; crates/mosaic-open opens only an https link on Paddle's portal hosts, and refuses
/// any other (`invalid-url`). The link is never logged. A failure is answered as its code only.
#[tauri::command]
pub fn open_portal<R: Runtime>(app: AppHandle<R>, url: String) -> Result<(), OpenError> {
    use tauri_plugin_opener::OpenerExt;
    let portal = mosaic_open::paddle::portal_url(&url)?;
    app.opener()
        .open_url(portal, None::<&str>)
        .map_err(|_| OpenError::Failed)
}

/// `open_buyer_support`: opens Paddle's buyer support site in the system's browser (UC-74 AF-02), where a refund is asked
/// of Paddle, on every platform. crates/mosaic-open opens only https://paddle.net, and refuses any other address
/// (`invalid-url`).
#[tauri::command]
pub fn open_buyer_support<R: Runtime>(app: AppHandle<R>, url: String) -> Result<(), OpenError> {
    use tauri_plugin_opener::OpenerExt;
    let support = mosaic_open::paddle::buyer_support_url(&url)?;
    app.opener()
        .open_url(support, None::<&str>)
        .map_err(|_| OpenError::Failed)
}
