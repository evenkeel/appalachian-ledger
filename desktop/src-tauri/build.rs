fn main() {
    // Declaring the app's own commands turns on permission checks for them. The ledger page is
    // served by the engine (http://127.0.0.1), which Tauri treats as remote, so it can call only
    // what capabilities/updates.json grants it.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["check_update", "install_update"])),
    )
    .expect("tauri-build failed");
}
