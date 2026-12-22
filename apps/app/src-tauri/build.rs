fn main() {
    // The updater's public key is a build-time value (bundled into the app): a change to it rebuilds the app.
    println!("cargo:rerun-if-env-changed=MOSAIC_UPDATER_PUBLIC_KEY");
    tauri_build::build();
}
