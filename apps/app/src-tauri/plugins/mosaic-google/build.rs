// The plugin's one command, answered by its Kotlin side (android/): Tauri makes an `allow-…` permission for it.
const COMMANDS: &[&str] = &["sign_in"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).android_path("android").build();
}
