//! Mosaic's Tauri shell: the plugins the app uses (IR-12) and Mosaic's own commands, whose logic is in crates/.

mod dropbox;
mod google;
mod keychain;
mod open;
mod remote_folder;
mod sql;
mod vault_folder;

/// The updater's public key (minisign, base64), set by the release build from a Jenkins credential
/// (`MOSAIC_UPDATER_PUBLIC_KEY`). Builds without it, as on pull requests and on a developer's machine, have no
/// updater: they cannot check for updates they could not verify.
#[cfg(desktop)]
const UPDATER_PUBLIC_KEY: Option<&str> = option_env!("MOSAIC_UPDATER_PUBLIC_KEY");

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_mosaic_vault::init())
        .plugin(tauri_plugin_mosaic_google::init());

    #[cfg(desktop)]
    let builder = match UPDATER_PUBLIC_KEY.filter(|key| !key.is_empty()) {
        Some(key) => builder.plugin(tauri_plugin_updater::Builder::new().pubkey(key).build()),
        None => builder,
    };

    builder
        .setup(|_app| {
            // The vault folder the User chose (UC-54), admitted to the file system scope before the page opens it.
            #[cfg(desktop)]
            vault_folder::admit_kept(_app.handle());
            // The folder the vault syncs through (UC-56), admitted again so the page reaches it.
            #[cfg(desktop)]
            remote_folder::admit_kept(_app.handle());
            // An AppImage is not installed, so nothing registered the mosaic:// links for it: it does so itself.
            #[cfg(target_os = "linux")]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                _app.deep_link().register_all()?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            sql::sql_execute,
            sql::sql_batch,
            keychain::secure_get,
            keychain::secure_set,
            keychain::secure_delete,
            google::google_authorize,
            dropbox::dropbox_authorize,
            open::open_vault_file,
            open::open_checkout,
            open::open_portal,
            open::open_buyer_support,
            vault_folder::vault_folder,
            vault_folder::choose_vault_folder,
            vault_folder::forget_vault_folder,
            remote_folder::remote_folder,
            remote_folder::choose_remote_folder,
            remote_folder::forget_remote_folder,
        ])
        .run(tauri::generate_context!())
        .expect("Mosaic could not start");
}
