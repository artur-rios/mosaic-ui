// The plugin's commands, all answered by its Kotlin side (android/): Tauri makes an `allow-…` permission for each.
const COMMANDS: &[&str] = &[
    "pick_folder",
    "read",
    "write",
    "list",
    "stat",
    "delete",
    "move",
    "open_file",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).android_path("android").build();
}
