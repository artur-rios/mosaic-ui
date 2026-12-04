//! Google Sign-In on Android (UC-03), through Credential Manager: the system's own Google account sheet, with no
//! browser and none of Google's code in the page (NFR-19). `plugin:mosaic-google|sign_in` is answered by the Kotlin
//! plugin in android/: this crate only registers it. On Windows and Linux the plugin does nothing, and the app signs
//! in through the system browser and a loopback redirect instead (src/google.rs).

use tauri::Runtime;
use tauri::plugin::{Builder, TauriPlugin};

/// The Kotlin plugin's package (android/src/main/java/GoogleSignInPlugin.kt).
#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.arturrios.mosaic.google";

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("mosaic-google")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            _api.register_android_plugin(PLUGIN_IDENTIFIER, "GoogleSignInPlugin")?;
            Ok(())
        })
        .build()
}
