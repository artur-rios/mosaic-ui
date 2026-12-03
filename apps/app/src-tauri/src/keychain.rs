//! `secure_get`, `secure_set` and `secure_delete`: the device's secrets in the OS keychain (crates/mosaic-keychain),
//! which picks the keychain of the platform it was built for. A failure is answered as its code only.

use std::sync::OnceLock;

use mosaic_keychain::{Keychain, KeychainError, SERVICE};

/// Opened on first use, not at start: on Linux, finding the Secret Service can take a moment.
static KEYCHAIN: OnceLock<Result<Keychain, KeychainError>> = OnceLock::new();

/// Runs `task` on the keychain off the main thread: the keychain's calls block.
async fn with_keychain<T: Send + 'static>(
    task: impl FnOnce(&Keychain) -> Result<T, KeychainError> + Send + 'static,
) -> Result<T, KeychainError> {
    tauri::async_runtime::spawn_blocking(move || {
        let keychain = KEYCHAIN
            .get_or_init(|| mosaic_keychain::platform_store().map(|store| Keychain::new(store, SERVICE)))
            .as_ref()
            .map_err(|error| *error)?;
        task(keychain)
    })
    .await
    .map_err(|_| KeychainError::Failed)?
}

#[tauri::command]
pub async fn secure_get(name: String) -> Result<Option<String>, KeychainError> {
    with_keychain(move |keychain| keychain.get(&name)).await
}

#[tauri::command]
pub async fn secure_set(name: String, secret: String) -> Result<(), KeychainError> {
    with_keychain(move |keychain| keychain.set(&name, &secret)).await
}

#[tauri::command]
pub async fn secure_delete(name: String) -> Result<bool, KeychainError> {
    with_keychain(move |keychain| keychain.delete(&name)).await
}
