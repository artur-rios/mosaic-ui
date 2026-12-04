//! The vault folder on Android, which the user picks anywhere on the device (FR-VK-06). Android reaches such a
//! folder only through the Storage Access Framework, so every command (`plugin:mosaic-vault|read`, …) is answered
//! by the Kotlin plugin in android/: this crate only registers it. On Windows and Linux the plugin does nothing,
//! and the app reaches its vault folder through the fs plugin instead.

use tauri::Runtime;
use tauri::plugin::{Builder, TauriPlugin};

/// The Kotlin plugin's package (android/src/main/java/VaultPlugin.kt).
#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.arturrios.mosaic.vault";

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("mosaic-vault")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            _api.register_android_plugin(PLUGIN_IDENTIFIER, "VaultPlugin")?;
            Ok(())
        })
        .build()
}
