//! Signed plugins: files PiLight has checked, signed and sealed (encrypted) with a private tool. Only a build with the
//! key piece (build.rs) can open them, or answer the question each asks before it runs (is this really PiLight?).
//!
//! The file: `MAGIC`, the header's length (u32, little-endian), the header (JSON: key, id, name, version), 32 random
//! bytes, the sealed package (ChaCha20-Poly1305, its key made from the seal key and those bytes), and an Ed25519
//! signature over all of that.
//!
//! The list of plugins (Browse): `index.json` and `index.json.sig` (the same key's signature, base64), at the address the
//! key piece names. It has each plugin's SHA-256, and the plugins PiLight has turned off.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ring::{aead, hkdf, signature};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Mutex;

use crate::device_index::{get, sha256};

type R<T> = Result<T, String>;

const MAGIC: &[u8] = b"PIPLUG1\n";
const SIGNED: &[u8] = b"PiLight plugin 1\0";
const LISTED: &[u8] = b"PiLight plugin list 1\0";
const SEALED: &[u8] = b"PiLight plugin seal 1";
const HANDSHAKE: &[u8] = b"PiLight plugin handshake 1\0";

static HIDDEN: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/key_piece.bin"));

#[derive(Deserialize)]
struct Piece {
    keys: Vec<Key>,
    /** where the list of plugins is (none yet: no Browse) */
    list: Option<String>,
}
/// One set of keys; a new one can be added while plugins signed with the last still run
#[derive(Deserialize, Clone)]
struct Key {
    id: String,
    /** the public half of the signing key */
    sign: String,
    seal: String,
    /** the private key that answers a plugin's question */
    hand: String,
}

fn piece() -> Piece {
    let piece: Vec<u8> = std::hint::black_box(HIDDEN).chunks_exact(2).map(|b| b[0] ^ b[1]).collect();
    serde_json::from_slice(&piece).unwrap_or(Piece { keys: Vec::new(), list: None })
}
fn keys() -> Vec<Key> {
    piece().keys
}
/// The list's address; a folder only in debug builds, for trying things out
fn list_at() -> Option<String> {
    let l = piece().list.filter(|l| l.starts_with("https://") || (cfg!(debug_assertions) && l.starts_with('/')))?;
    Some(if l.ends_with('/') { l } else { l + "/" })
}

#[derive(Deserialize)]
struct Header {
    key: String,
    id: String,
    name: String,
    version: String,
}

/// A signed plugin, opened
#[derive(Serialize, Debug)]
pub struct Opened {
    key: String,
    id: String,
    version: String,
    /** the package, a zip */
    b64: String,
}

fn open(file: &[u8], keys: &[Key]) -> R<Opened> {
    const DAMAGED: &str = "The plugin's file is damaged.";
    let rest = file.strip_prefix(MAGIC).ok_or(DAMAGED)?;
    let len = u32::from_le_bytes(rest.get(..4).ok_or(DAMAGED)?.try_into().unwrap()) as usize;
    if len > 4096 {
        return Err(DAMAGED.into());
    }
    let h: Header = serde_json::from_slice(rest.get(4..4 + len).ok_or(DAMAGED)?).map_err(|_| DAMAGED)?;
    let start = MAGIC.len() + 4 + len;
    // the salt, at least the seal's own 16 bytes, and the signature
    if file.len() < start + 32 + 16 + 64 {
        return Err(DAMAGED.into());
    }
    let name: String = h.name.chars().filter(|c| !c.is_control()).take(40).collect();
    if keys.is_empty() {
        return Err(format!("{name} only runs in the official PiLight."));
    }
    let key = keys.iter().find(|k| k.id == h.key).ok_or(format!("{name} needs a newer PiLight."))?;
    let raw = |b: &str| B64.decode(b).map_err(|_| "PiLight's plugin keys are damaged.".to_string());

    let (body, sig) = file.split_at(file.len() - 64);
    signature::UnparsedPublicKey::new(&signature::ED25519, raw(&key.sign)?)
        .verify(&[SIGNED, body].concat(), sig)
        .map_err(|_| "This plugin was changed after PiLight checked it, or it isn't from PiLight.")?;
    let (about, sealed) = body.split_at(start + 32);
    let mut sealed = sealed.to_vec();
    let secret = hkdf::Salt::new(hkdf::HKDF_SHA256, &about[start..]).extract(&raw(&key.seal)?);
    let made = secret.expand(&[SEALED], &aead::CHACHA20_POLY1305).map_err(|_| DAMAGED)?;
    // a key of its own for each file, so the nonce can be the same
    let plain = aead::LessSafeKey::new(made.into())
        .open_in_place(aead::Nonce::assume_unique_for_key([0; 12]), aead::Aad::from(about), &mut sealed)
        .map_err(|_| DAMAGED)?;
    Ok(Opened { key: h.key, id: h.id, version: h.version, b64: B64.encode(plain) })
}

fn answer(key: &str, id: &str, question: &str, keys: &[Key]) -> R<String> {
    let q = B64.decode(question).ok().filter(|q| q.len() == 32).ok_or("The plugin's question can't be read.")?;
    let k = keys.iter().find(|k| k.id == key).ok_or("This PiLight can't run signed plugins.")?;
    let seed = B64.decode(&k.hand).map_err(|e| e.to_string())?;
    let pair = signature::Ed25519KeyPair::from_seed_unchecked(&seed).map_err(|e| e.to_string())?;
    Ok(B64.encode(pair.sign(&[HANDSHAKE, id.as_bytes(), b"\0", &q].concat())))
}

fn check_list(index: &[u8], sig: &[u8], keys: &[Key]) -> R<Value> {
    let sig = B64.decode(String::from_utf8_lossy(sig).trim()).map_err(|_| "The plugin list's signature can't be read.")?;
    let said = [LISTED, index].concat();
    let right = |k: &Key| B64.decode(&k.sign).is_ok_and(|k| signature::UnparsedPublicKey::new(&signature::ED25519, k).verify(&said, &sig).is_ok());
    if !keys.iter().any(right) {
        return Err("The plugin list isn't signed by PiLight, so it wasn't used.".into());
    }
    let v: Value = serde_json::from_slice(index).map_err(|e| format!("The plugin list can't be read: {e}"))?;
    if v["format"] != 1 || !v["plugins"].is_array() || !v["blocked"].is_array() || !v["number"].is_u64() {
        return Err("The plugin list is in a format this PiLight doesn't know. A newer PiLight may read it.".into());
    }
    Ok(v)
}
/// Plugin `id`'s file in the list, and its size
fn listed(list: &Value, id: &str) -> R<(String, u64, String)> {
    let e = list["plugins"].as_array().and_then(|p| p.iter().find(|e| e["id"] == id)).ok_or("That plugin isn't in the list any more.")?;
    let (file, sha) = (e["file"].as_str().unwrap_or(""), e["sha256"].as_str().unwrap_or(""));
    let name = file.strip_prefix("packages/").unwrap_or("");
    if !name.ends_with(".piplugin") || name.contains("..") || !name.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)) {
        return Err(format!("\"{file}\" isn't a file name PiLight accepts"));
    }
    Ok((file.into(), e["size"].as_u64().unwrap_or(0).min(MAX_PLUGIN), sha.into()))
}
const WHAT: &str = "plugin list";
const MAX_LIST: u64 = 4 << 20;
const MAX_PLUGIN: u64 = 6 << 20;
/// The last list that passed its check: plugins are fetched only from it
static LAST: Mutex<Option<Value>> = Mutex::new(None);

/// Whether this build has a list of plugins to look in
#[tauri::command]
pub fn plugin_has_list() -> bool {
    list_at().is_some()
}
#[tauri::command]
pub async fn plugin_list() -> R<Value> {
    tauri::async_runtime::spawn_blocking(|| {
        let at = list_at().ok_or("This PiLight has no plugin list.")?;
        let v = check_list(&get(&at, WHAT, "index.json", MAX_LIST)?, &get(&at, WHAT, "index.json.sig", 4096)?, &keys())?;
        *LAST.lock().unwrap() = Some(v.clone());
        Ok(v)
    })
    .await
    .map_err(|e| e.to_string())?
}
/// The file of plugin `id`, as base64, if it's the one the list names.
#[tauri::command]
pub async fn plugin_fetch(id: String) -> R<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let at = list_at().ok_or("This PiLight has no plugin list.")?;
        let (file, size, sha) = listed(LAST.lock().unwrap().as_ref().ok_or("Read the plugin list first.")?, &id)?;
        let bytes = get(&at, WHAT, &file, size)?;
        if !sha.eq_ignore_ascii_case(&sha256(&bytes)) {
            return Err(format!("{file} isn't the file the plugin list names, so it wasn't used."));
        }
        Ok(B64.encode(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Check and open a signed plugin's file.
#[tauri::command]
pub fn plugin_open(b64: String) -> R<Opened> {
    open(&B64.decode(b64).map_err(|e| e.to_string())?, &keys())
}
/// Answer a signed plugin that asks whether this is PiLight.
#[tauri::command]
pub fn plugin_answer(key: String, id: String, question: String) -> R<String> {
    answer(&key, &id, &question, &keys())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    fn key(id: &str, seed: u8) -> (Key, Ed25519KeyPair) {
        let pair = Ed25519KeyPair::from_seed_unchecked(&[seed; 32]).unwrap();
        (Key { id: id.into(), sign: B64.encode(pair.public_key().as_ref()), seal: B64.encode([seed + 1; 32]), hand: B64.encode([seed + 2; 32]) }, pair)
    }
    fn seal(package: &[u8], key: &Key, pair: &Ed25519KeyPair) -> Vec<u8> {
        let h = format!(r#"{{"key":"{}","id":"com.example.a","name":"Example","version":"1.0.0"}}"#, key.id);
        let mut f = [MAGIC, &(h.len() as u32).to_le_bytes(), h.as_bytes(), &[9; 32]].concat();
        let secret = hkdf::Salt::new(hkdf::HKDF_SHA256, &[9; 32]).extract(&B64.decode(&key.seal).unwrap());
        let made = secret.expand(&[SEALED], &aead::CHACHA20_POLY1305).unwrap();
        let mut data = package.to_vec();
        aead::LessSafeKey::new(made.into()).seal_in_place_append_tag(aead::Nonce::assume_unique_for_key([0; 12]), aead::Aad::from(&f), &mut data).unwrap();
        f.extend(data);
        let sig = pair.sign(&[SIGNED, &f].concat());
        f.extend(sig.as_ref());
        f
    }

    #[test]
    fn opens_only_what_was_signed() {
        let (k, pair) = key("a", 1);
        let (other, forger) = key("a", 50);
        let f = seal(b"the package", &k, &pair);
        let o = open(&f, std::slice::from_ref(&k)).unwrap();
        assert_eq!((o.id.as_str(), o.version.as_str(), B64.decode(o.b64).unwrap().as_slice()), ("com.example.a", "1.0.0", &b"the package"[..]));
        // a copy without the key piece, and one with older keys
        assert_eq!(open(&f, &[]).unwrap_err(), "Example only runs in the official PiLight.");
        assert_eq!(open(&f, &[key("b", 1).0]).unwrap_err(), "Example needs a newer PiLight.");
        // any byte changed, anything left off, or signed by someone else
        for i in 0..f.len() {
            let mut g = f.clone();
            g[i] ^= 1;
            assert!(open(&g, std::slice::from_ref(&k)).is_err(), "byte {i}");
            assert!(open(&f[..i], std::slice::from_ref(&k)).is_err(), "cut at {i}");
        }
        assert!(open(&seal(b"mine", &Key { seal: k.seal.clone(), ..other }, &forger), &[k]).unwrap_err().contains("isn't from PiLight"));
        // it can't be read without opening it
        assert!(!f.windows(11).any(|w| w == b"the package"));
    }

    #[test]
    fn answers_a_plugins_question() {
        let (k, _) = key("a", 1);
        let q = B64.encode([7; 32]);
        let a = B64.decode(answer("a", "com.example.a", &q, std::slice::from_ref(&k)).unwrap()).unwrap();
        let public = Ed25519KeyPair::from_seed_unchecked(&[3; 32]).unwrap();
        let said = |id: &str| [HANDSHAKE, id.as_bytes(), b"\0", &[7; 32]].concat();
        let right = signature::UnparsedPublicKey::new(&signature::ED25519, public.public_key().as_ref());
        assert!(right.verify(&said("com.example.a"), &a).is_ok());
        assert!(right.verify(&said("com.example.b"), &a).is_err());
        assert!(answer("a", "x", "AAAA", std::slice::from_ref(&k)).is_err());
        assert!(answer("a", "x", &q, &[]).is_err());
    }

    #[test]
    fn list_needs_its_own_signature() {
        let (k, pair) = key("a", 1);
        let list = br#"{"format":1,"number":5,"blocked":[],"plugins":[{"id":"com.example.a","file":"packages/a-1.0.0.piplugin","size":9,"sha256":"ab"},{"id":"up","file":"packages/../x.piplugin"},{"id":"no","file":"/etc/x.piplugin"}]}"#;
        let sig = |b: &[u8]| B64.encode(pair.sign(b));
        let keys = std::slice::from_ref(&k);
        let v = check_list(list, sig(&[LISTED, list].concat()).as_bytes(), keys).unwrap();
        // the same key's signature on something else won't do, nor another key's, nor any without a key
        assert!(check_list(list, sig(list).as_bytes(), keys).is_err());
        assert!(check_list(list, sig(&[SIGNED, list].concat()).as_bytes(), keys).is_err());
        assert!(check_list(list, sig(&[LISTED, list].concat()).as_bytes(), &[key("a", 50).0]).is_err());
        assert!(check_list(list, sig(&[LISTED, list].concat()).as_bytes(), &[]).is_err());
        let other = br#"{"format":2,"number":5,"blocked":[],"plugins":[]}"#;
        assert!(check_list(other, sig(&[LISTED, other].concat()).as_bytes(), keys).unwrap_err().contains("newer PiLight"));
        assert_eq!(listed(&v, "com.example.a").unwrap(), ("packages/a-1.0.0.piplugin".into(), 9, "ab".into()));
        for id in ["up", "no", "missing"] {
            assert!(listed(&v, id).is_err(), "{id}");
        }
    }

    /// What the private signing tool makes: PILIGHT_SIGNED_PLUGIN names a file, and this build has its keys.
    #[test]
    #[ignore]
    fn opens_what_the_tool_signs() {
        let f = std::fs::read(std::env::var("PILIGHT_SIGNED_PLUGIN").unwrap()).unwrap();
        let o = open(&f, &keys()).unwrap();
        println!("{} {} {} bytes", o.id, o.version, o.b64.len() * 3 / 4);
        assert!(B64.decode(o.b64).unwrap().starts_with(b"PK"));
        let list = tauri::async_runtime::block_on(plugin_list()).unwrap();
        for e in list["plugins"].as_array().unwrap() {
            let b = tauri::async_runtime::block_on(plugin_fetch(e["id"].as_str().unwrap().into())).unwrap();
            assert_eq!(open(&B64.decode(b).unwrap(), &keys()).unwrap().version, e["version"]);
        }
    }
}
