fn main() {
    key_piece();
    tauri_build::build()
}

/// Official builds carry a small piece that isn't in this repository: the keys that open plugins PiLight has checked and
/// signed (src/plugin_key.rs). Without one, as in any copy built from the public code, PiLight runs only unsigned
/// plugins. `PILIGHT_PLUGIN_KEYS` names the file to put in.
fn key_piece() {
    use std::hash::{BuildHasher, Hasher};
    println!("cargo:rerun-if-env-changed=PILIGHT_PLUGIN_KEYS");
    let out = std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("key_piece.bin");
    let piece = match std::env::var("PILIGHT_PLUGIN_KEYS") {
        Ok(p) if !p.is_empty() => {
            println!("cargo:rerun-if-changed={p}");
            std::fs::read(&p).unwrap_or_else(|e| panic!("PILIGHT_PLUGIN_KEYS: {p}: {e}"))
        }
        _ => Vec::new(),
    };
    // each byte beside what hides it, so the keys aren't lying in the app as they are
    let mut hidden = Vec::with_capacity(piece.len() * 2);
    for b in piece {
        let hide = std::collections::hash_map::RandomState::new().build_hasher().finish() as u8;
        hidden.extend([hide, b ^ hide]);
    }
    std::fs::write(out, hidden).unwrap();
}
