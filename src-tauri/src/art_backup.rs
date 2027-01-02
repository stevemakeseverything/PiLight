//! A settings backup with imported art libraries is one ZIP: `settings.piconfig` and each library's file under
//! `art-libraries/`. The libraries go straight from disk to disk, as together they can be far too big for the window.
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;

use crate::{appdata_file, R};
use tauri::AppHandle;
use zip::write::SimpleFileOptions;

const SETTINGS: &str = "settings.piconfig";

/// A library's file name, from its id: never a path, whatever a backup says.
fn name_of(id: &str) -> R<String> {
    if id.starts_with("lb") && id.chars().all(|c| c.is_ascii_alphanumeric()) {
        Ok(format!("artlib-{id}.json"))
    } else {
        Err(format!("bad art library id {id}"))
    }
}

fn pack(out: &Path, settings: &str, files: &[(String, std::path::PathBuf)]) -> R<()> {
    let e = |e: &dyn std::fmt::Display| format!("Could not save {}: {e}", out.display());
    let mut zip = zip::ZipWriter::new(File::create(out).map_err(|x| e(&x))?);
    let opts = SimpleFileOptions::default().large_file(true);
    zip.start_file(SETTINGS, opts).map_err(|x| e(&x))?;
    zip.write_all(settings.as_bytes()).map_err(|x| e(&x))?;
    for (name, from) in files {
        let mut f = File::open(from).map_err(|x| e(&x))?;
        zip.start_file(format!("art-libraries/{name}"), opts).map_err(|x| e(&x))?;
        std::io::copy(&mut f, &mut zip).map_err(|x| e(&x))?;
    }
    zip.finish().map_err(|x| e(&x))?;
    Ok(())
}

fn archive(path: &str) -> R<zip::ZipArchive<File>> {
    let f = File::open(path).map_err(|e| format!("Could not open {path}: {e}"))?;
    zip::ZipArchive::new(f).map_err(|e| format!("Could not open {path}: {e}"))
}

fn entry(zip: &mut zip::ZipArchive<File>, name: &str) -> R<Vec<u8>> {
    let mut out = Vec::new();
    zip.by_name(name)
        .map_err(|e| format!("{name}: {e}"))?
        .read_to_end(&mut out)
        .map_err(|e| format!("{name}: {e}"))?;
    Ok(out)
}

/// Write the backup. A backup already there is only replaced once the new one is whole.
#[tauri::command]
pub async fn backup_write(app: AppHandle, path: String, settings: String, libraries: Vec<String>) -> R<()> {
    let mut files = Vec::new();
    for id in &libraries {
        let name = name_of(id)?;
        let from = appdata_file(&app, &name)?;
        files.push((name, from));
    }
    let tmp = std::path::PathBuf::from(format!("{path}.tmp"));
    let done = pack(&tmp, &settings, &files)
        .and_then(|_| std::fs::rename(&tmp, &path).map_err(|e| format!("Could not save {path}: {e}")));
    if done.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    done
}

/// The settings in a backup.
#[tauri::command]
pub async fn backup_settings(path: String) -> R<String> {
    String::from_utf8(entry(&mut archive(&path)?, SETTINGS)?).map_err(|e| format!("Could not open {path}: {e}"))
}

#[derive(serde::Deserialize)]
struct Library {
    #[allow(dead_code)]
    entries: Vec<serde::de::IgnoredAny>,
}

/// Copy libraries out of a backup, each under a new id, so that none here is written over. Every one is looked for
/// before any is copied.
#[tauri::command]
pub async fn backup_libraries(app: AppHandle, path: String, ids: Vec<(String, String)>) -> R<()> {
    let mut zip = archive(&path)?;
    for (old, _) in &ids {
        let name = format!("art-libraries/{}", name_of(old)?);
        zip.by_name(&name).map_err(|e| format!("{name}: {e}"))?;
    }
    for (old, new) in &ids {
        let name = format!("art-libraries/{}", name_of(old)?);
        let bytes = entry(&mut zip, &name)?;
        serde_json::from_slice::<Library>(&bytes).map_err(|e| format!("{name} is damaged: {e}"))?;
        let to = appdata_file(&app, &name_of(new)?)?;
        let tmp = to.with_extension("tmp");
        std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, &to)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_backup_holds_the_settings_and_libraries() {
        let dir = std::env::temp_dir().join(format!("pilight-art-backup-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let lib = dir.join("artlib-lbabc.json");
        std::fs::write(&lib, r#"{"version":1,"entries":[{}]}"#).unwrap();
        let out = dir.join("b.zip");
        pack(&out, "{\"pilightConfig\":1}", &[("artlib-lbabc.json".into(), lib)]).unwrap();
        let mut zip = archive(out.to_str().unwrap()).unwrap();
        assert_eq!(entry(&mut zip, SETTINGS).unwrap(), b"{\"pilightConfig\":1}");
        assert_eq!(entry(&mut zip, "art-libraries/artlib-lbabc.json").unwrap(), br#"{"version":1,"entries":[{}]}"#);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_library_id_is_never_a_path() {
        assert!(name_of("lb12ab").is_ok());
        assert!(name_of("lb../x").is_err());
        assert!(name_of("../../x").is_err());
    }
}
