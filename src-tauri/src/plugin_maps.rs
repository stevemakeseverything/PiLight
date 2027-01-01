//! Maps for plugins (the permission `maps`): PiLight finds places and downloads heights and map tiles itself, only from the
//! services named here, so a plugin never chooses an address or sees more of the internet than the map it asked for.
//!
//! - Places and facts about them: Wikidata (public domain).
//! - Heights: Mapterhorn, or Terrain Tiles on AWS, which has the sea floor too. Both are pictures with heights in their colors.
//! - Roads, water, buildings: OpenStreetMap, as OpenFreeMap's tiles. Its terms let an app download up to 3,000 tiles and 50 MB
//!   at a time, four at once, with a User-Agent of its own.
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::io::Read;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const AGENT: &str = concat!("PiLight/", env!("CARGO_PKG_VERSION"), " (https://pilight.app)");
/// The most one download may be, and tiles in one request
const MAX: usize = 12 << 20;
const MOST_TILES: usize = 64;
/// The most kept in memory, so that moving the map about doesn't download it again
const KEPT: usize = 96 << 20;
/// The longest side of a height grid
const MOST_SIDE: u32 = 1024;

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().user_agent(AGENT).timeout_connect(Duration::from_secs(10)).timeout(Duration::from_secs(30)).https_only(true).build()
}

/// None: there's nothing at that address (a tile of open sea, or beyond what the service has)
fn get(a: &ureq::Agent, url: &str) -> Result<Option<Vec<u8>>, String> {
    let host = url.split('/').nth(2).unwrap_or("The server").to_string();
    let r = match a.get(url).call() {
        Ok(r) if r.status() == 204 => return Ok(None),
        Ok(r) => r,
        Err(ureq::Error::Status(403 | 404 | 410, _)) => return Ok(None),
        Err(ureq::Error::Status(429, _)) => return Err(format!("{host} is busy. Try again in a minute.")),
        Err(ureq::Error::Status(s, _)) => return Err(format!("{host} answered with error {s}.")),
        Err(ureq::Error::Transport(_)) => return Err(format!("{host} can't be reached. Check your internet connection.")),
    };
    let mut b = Vec::new();
    r.into_reader().take(MAX as u64 + 1).read_to_end(&mut b).map_err(|_| format!("{host} stopped answering."))?;
    if b.len() > MAX {
        return Err(format!("{host} sent too much."));
    }
    Ok(Some(b))
}

// -------- what was downloaded before

type Bytes = Arc<Option<Vec<u8>>>;
#[derive(Default)]
struct Kept {
    by: HashMap<String, Bytes>,
    order: VecDeque<String>,
    size: usize,
}
static TILES: Mutex<Option<Kept>> = Mutex::new(None);

fn keep(url: &str, b: Bytes) {
    let mut g = TILES.lock().unwrap();
    let k = g.get_or_insert_with(Kept::default);
    if k.by.insert(url.into(), b.clone()).is_some() {
        return;
    }
    k.order.push_back(url.into());
    k.size += b.as_ref().as_ref().map_or(0, Vec::len);
    while k.size > KEPT {
        let Some(old) = k.order.pop_front() else { break };
        k.size -= k.by.remove(&old).and_then(|b| b.as_ref().as_ref().map(Vec::len)).unwrap_or(0);
    }
}

/// Several addresses, four at a time; the first thing that goes wrong ends it
fn get_all(urls: &[String]) -> Result<Vec<Bytes>, String> {
    let known = |u: &String| TILES.lock().unwrap().as_ref().and_then(|k| k.by.get(u).cloned());
    let found: Mutex<Vec<Option<Bytes>>> = Mutex::new(urls.iter().map(known).collect());
    let left: Mutex<Vec<usize>> = Mutex::new((0..urls.len()).rev().filter(|i| found.lock().unwrap()[*i].is_none()).collect());
    let wrong: Mutex<Option<String>> = Mutex::new(None);
    let a = agent();
    std::thread::scope(|s| {
        for _ in 0..left.lock().unwrap().len().min(4) {
            s.spawn(|| loop {
                if wrong.lock().unwrap().is_some() {
                    return;
                }
                let Some(i) = left.lock().unwrap().pop() else { return };
                match get(&a, &urls[i]) {
                    Ok(b) => {
                        let b = Arc::new(b);
                        keep(&urls[i], b.clone());
                        found.lock().unwrap()[i] = Some(b);
                    }
                    Err(e) => *wrong.lock().unwrap() = Some(e),
                }
            });
        }
    });
    if let Some(e) = wrong.into_inner().unwrap() {
        return Err(e);
    }
    Ok(found.into_inner().unwrap().into_iter().flatten().collect())
}

// -------- where it is on the map (Web Mercator: the whole world is 0 to 1, x to the right and y down)

/// The part of the world a plugin asked for, in degrees
#[derive(Deserialize, Clone, Copy)]
pub struct Area {
    west: f64,
    south: f64,
    east: f64,
    north: f64,
}
/// As far as Web Mercator goes
const TOP: f64 = 85.0511;
fn across(lon: f64) -> f64 {
    lon / 360.0 + 0.5
}
fn down(lat: f64) -> f64 {
    let s = lat.to_radians().sin();
    0.5 - ((1.0 + s) / (1.0 - s)).ln() / (4.0 * std::f64::consts::PI)
}
/// Left, top, right, bottom. An area over the date line goes past 1.
fn place(a: Area) -> Result<[f64; 4], String> {
    let fine = [a.west, a.south, a.east, a.north].iter().all(|v| v.is_finite()) && a.south < a.north && a.south >= -TOP && a.north <= TOP && a.west >= -180.0 && a.west <= 180.0 && a.east > a.west && a.east - a.west <= 360.0;
    if !fine {
        return Err("The area must have west, south, east and north in degrees, between 85° south and 85° north.".into());
    }
    Ok([across(a.west), down(a.north), across(a.east), down(a.south)])
}
/// The tiles of a zoom that an area touches: first and last column, first and last row
fn tiles([l, t, r, b]: [f64; 4], z: u32) -> [i64; 4] {
    let n = (1u64 << z) as f64;
    let last = |v: f64| ((v * n).ceil() as i64 - 1).max(0);
    [(l * n).floor() as i64, last(r).max((l * n).floor() as i64), ((t * n).floor() as i64).max(0), last(b).clamp(0, n as i64 - 1)]
}
fn count([x0, x1, y0, y1]: [i64; 4]) -> usize {
    ((x1 - x0 + 1) * (y1 - y0 + 1)).max(0) as usize
}

// -------- heights

/// A service with heights: its address, how wide its tiles are, how far it goes in everywhere, and how far in some countries
struct Source {
    id: &'static str,
    url: &'static str,
    side: u32,
    zoom: u32,
    deep: u32,
}
const SOURCES: [Source; 2] = [
    Source { id: "mapterhorn", url: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp", side: 512, zoom: 12, deep: 16 },
    Source { id: "terrain-tiles", url: "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", side: 256, zoom: 14, deep: 14 },
];

#[derive(Deserialize)]
pub struct HeightsAsked {
    #[serde(flatten)]
    area: Area,
    source: String,
    width: u32,
    height: u32,
}
#[derive(Serialize)]
pub struct Heights {
    width: u32,
    height: u32,
    lowest: f32,
    highest: f32,
    /// meters, four bytes each (little-endian), row by row from the north
    data: String,
}

/// A tile's heights in meters ("Terrarium": red × 256 + green + blue / 256 − 32768)
fn decode(b: &[u8], side: u32) -> Result<Vec<f32>, String> {
    let bad = || "A height tile can't be read.".to_string();
    if pilight_core::raster::picture_size(b).ok_or_else(bad)? != (side, side) {
        return Err(bad());
    }
    let p = pilight_core::raster::decode_rgb(b).ok_or_else(bad)?;
    Ok(p.chunks_exact(3).map(|c| c[0] as f32 * 256.0 + c[1] as f32 + c[2] as f32 / 256.0 - 32768.0).collect())
}

fn heights(q: HeightsAsked) -> Result<Heights, String> {
    let s = SOURCES.iter().find(|s| s.id == q.source).ok_or("There's no such source of heights.")?;
    let at = place(q.area)?;
    let (w, h) = (q.width, q.height);
    if !(2..=MOST_SIDE).contains(&w) || !(2..=MOST_SIDE).contains(&h) {
        return Err(format!("width and height must be from 2 to {MOST_SIDE}."));
    }
    // fine enough for the grid, and no more tiles than allowed
    let want = (w as f64 / (at[2] - at[0])).max(h as f64 / (at[3] - at[1])) / s.side as f64;
    let mut z = (want.log2().ceil().max(0.0) as u32).min(s.deep);
    while z > 0 && count(tiles(at, z)) > MOST_TILES {
        z -= 1;
    }
    loop {
        let [x0, x1, y0, y1] = tiles(at, z);
        let n = 1i64 << z;
        let urls: Vec<String> = (y0..=y1).flat_map(|y| (x0..=x1).map(move |x| s.url.replace("{z}", &z.to_string()).replace("{x}", &(x.rem_euclid(n)).to_string()).replace("{y}", &y.to_string()))).collect();
        let got = get_all(&urls)?;
        // a place this service doesn't have in such detail (or at all: open sea, which is then 0)
        if (z > s.zoom && got.iter().any(|b| b.is_none())) || (z > 5 && got.iter().all(|b| b.is_none())) {
            z -= 1;
            continue;
        }
        let side = s.side as usize;
        let grid: Vec<Option<Vec<f32>>> = got.iter().map(|b| b.as_ref().as_ref().map(|b| decode(b, s.side)).transpose()).collect::<Result<_, _>>()?;
        let cols = (x1 - x0 + 1) as usize;
        let (full_w, full_h) = (cols * side, (y1 - y0 + 1) as usize * side);
        let read = |x: usize, y: usize| grid[(y / side) * cols + x / side].as_ref().map_or(0.0, |g| g[(y % side) * side + x % side]);
        let scale = n as f64 * side as f64;
        let mut out = Vec::with_capacity((w * h) as usize);
        for j in 0..h {
            let fy = ((at[1] + (at[3] - at[1]) * (j as f64 + 0.5) / h as f64) * scale - y0 as f64 * side as f64 - 0.5).clamp(0.0, (full_h - 1) as f64);
            for i in 0..w {
                let fx = ((at[0] + (at[2] - at[0]) * (i as f64 + 0.5) / w as f64) * scale - x0 as f64 * side as f64 - 0.5).clamp(0.0, (full_w - 1) as f64);
                let (x, y) = (fx as usize, fy as usize);
                let (kx, ky) = ((fx - x as f64) as f32, (fy - y as f64) as f32);
                let (x2, y2) = ((x + 1).min(full_w - 1), (y + 1).min(full_h - 1));
                out.push((read(x, y) * (1.0 - kx) + read(x2, y) * kx) * (1.0 - ky) + (read(x, y2) * (1.0 - kx) + read(x2, y2) * kx) * ky);
            }
        }
        let (lowest, highest) = out.iter().fold((f32::MAX, f32::MIN), |(a, b), v| (a.min(*v), b.max(*v)));
        let bytes: Vec<u8> = out.iter().flat_map(|v| v.to_le_bytes()).collect();
        return Ok(Heights { width: w, height: h, lowest, highest, data: base64::engine::general_purpose::STANDARD.encode(bytes) });
    }
}

/// The heights of an area, as a grid over the map
#[tauri::command]
pub async fn plugin_heights(asked: HeightsAsked) -> Result<Heights, String> {
    tauri::async_runtime::spawn_blocking(move || heights(asked)).await.map_err(|e| e.to_string())?
}

// -------- roads, water, buildings

const STREETS: &str = "https://tiles.openfreemap.org/planet";
/// Its most detailed tiles
const STREETS_ZOOM: u32 = 14;

#[derive(Deserialize)]
pub struct TilesAsked {
    #[serde(flatten)]
    area: Area,
    /// the zoom it would like; less when that's too many tiles
    zoom: u32,
}
#[derive(Serialize)]
pub struct Tile {
    /// `x` may be past the last column, over the date line
    x: i64,
    y: i64,
    start: usize,
    length: usize,
}
#[derive(Serialize)]
pub struct Tiles {
    zoom: u32,
    tiles: Vec<Tile>,
    /// the tiles one after another (Mapbox Vector Tiles, not compressed)
    data: String,
}

/// Where today's tiles are: the address has a date in it. Asked once an hour at most.
fn streets() -> Result<String, String> {
    static AT: Mutex<Option<(std::time::Instant, String)>> = Mutex::new(None);
    if let Some((t, u)) = AT.lock().unwrap().as_ref() {
        if t.elapsed() < Duration::from_secs(3600) {
            return Ok(u.clone());
        }
    }
    let b = get(&agent(), STREETS)?.ok_or("The map service has no maps right now.")?;
    let u = template(&b).ok_or("The map service's answer can't be read.")?;
    *AT.lock().unwrap() = Some((std::time::Instant::now(), u.clone()));
    Ok(u)
}
/// Only an address of its own is used, whatever the answer says
fn template(b: &[u8]) -> Option<String> {
    let v: Value = serde_json::from_slice(b).ok()?;
    let u = v["tiles"][0].as_str()?;
    (u.starts_with("https://tiles.openfreemap.org/") && ["{z}", "{x}", "{y}"].iter().all(|k| u.contains(k))).then(|| u.to_string())
}

fn map_tiles(q: TilesAsked) -> Result<Tiles, String> {
    let at = place(q.area)?;
    let mut z = q.zoom.min(STREETS_ZOOM);
    while z > 0 && count(tiles(at, z)) > MOST_TILES {
        z -= 1;
    }
    let base = streets()?;
    let [x0, x1, y0, y1] = tiles(at, z);
    let n = 1i64 << z;
    let which: Vec<(i64, i64)> = (y0..=y1).flat_map(|y| (x0..=x1).map(move |x| (x, y))).collect();
    let urls: Vec<String> = which.iter().map(|(x, y)| base.replace("{z}", &z.to_string()).replace("{x}", &x.rem_euclid(n).to_string()).replace("{y}", &y.to_string())).collect();
    let (mut all, mut list) = (Vec::new(), Vec::new());
    for ((x, y), b) in which.into_iter().zip(get_all(&urls)?) {
        if let Some(b) = b.as_ref() {
            list.push(Tile { x, y, start: all.len(), length: b.len() });
            all.extend_from_slice(b);
        }
    }
    if all.len() > 40 << 20 {
        return Err("That part of the map has too much detail. Show a smaller area.".into());
    }
    Ok(Tiles { zoom: z, tiles: list, data: base64::engine::general_purpose::STANDARD.encode(all) })
}

/// The map of an area: roads, water, buildings and so on
#[tauri::command]
pub async fn plugin_map_tiles(asked: TilesAsked) -> Result<Tiles, String> {
    tauri::async_runtime::spawn_blocking(move || map_tiles(asked)).await.map_err(|e| e.to_string())?
}

// -------- places

/// A place, and what's known of it
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    id: String,
    name: String,
    about: String,
    latitude: f64,
    longitude: f64,
    country: Option<String>,
    region: Option<String>,
    population: Option<f64>,
    population_year: Option<i32>,
    /// meters above the sea
    elevation: Option<f64>,
    /// km²
    area: Option<f64>,
    /// the year; negative: BC
    founded: Option<i32>,
}

// (without `maxlag`: that's for bots, and turned every search away whenever Wikidata's copies were a few seconds behind, PiLight#316)
const WIKI: &str = "https://www.wikidata.org/w/api.php?format=json";

fn enc(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}
fn wiki(a: &ureq::Agent, rest: &str) -> Result<Value, String> {
    // its search is often too busy for just a moment: asked again after one second, then two
    for wait in [1, 2, 0] {
        let b = get(a, &format!("{WIKI}&{rest}"))?.ok_or("Wikidata has nothing there.")?;
        let v: Value = serde_json::from_slice(&b).map_err(|_| "Wikidata's answer can't be read.")?;
        if v.get("error").is_none() {
            return Ok(v);
        }
        std::thread::sleep(Duration::from_secs(wait));
    }
    Err("Wikidata is busy. Try again in a minute.".into())
}
/// The year of one of Wikidata's times ("+1749-06-21T00:00:00Z")
fn year(v: &Value) -> Option<i32> {
    let t = v["time"].as_str()?;
    let (sign, rest) = t.split_at_checked(1)?;
    let y: i32 = rest.split('-').next()?.parse().ok()?;
    Some(if sign == "-" { -y } else { y })
}
/// The best of a property's statements: the preferred ones if there are any, and of those the latest
fn best<'a>(e: &'a Value, p: &str) -> Option<&'a Value> {
    let l: Vec<&Value> = e["claims"][p].as_array()?.iter().filter(|s| s["rank"] != "deprecated" && s["mainsnak"]["snaktype"] == "value").collect();
    let top: Vec<&Value> = l.iter().copied().filter(|s| s["rank"] == "preferred").collect();
    let l = if top.is_empty() { l } else { top };
    // the last of equals is the first listed
    l.into_iter().rev().max_by_key(|s| when(s).unwrap_or(i32::MIN))
}
fn when(s: &Value) -> Option<i32> {
    year(&s["qualifiers"]["P585"][0]["datavalue"]["value"])
}
fn value(s: &Value) -> &Value {
    &s["mainsnak"]["datavalue"]["value"]
}
/// A number with its unit in `per`: how many of what's wanted one of it is
fn amount(e: &Value, p: &str, per: &[(&str, f64)]) -> Option<f64> {
    let v = value(best(e, p)?);
    let unit = v["unit"].as_str()?.rsplit('/').next()?;
    let k = per.iter().find(|(u, _)| *u == unit)?.1;
    v["amount"].as_str()?.parse::<f64>().ok().map(|n| n * k).filter(|n| n.is_finite())
}
fn label<'a>(e: &'a Value, what: &str, language: &str) -> Option<&'a str> {
    [language, "en", "mul"].iter().find_map(|l| e[what][l]["value"].as_str())
}
fn other(e: &Value, p: &str) -> Option<String> {
    value(best(e, p)?)["id"].as_str().map(Into::into)
}

/// A place from its Wikidata entry, on Earth and with a position; its country and region are still ids
fn read_place(id: &str, e: &Value, language: &str) -> Option<Place> {
    let at = value(best(e, "P625")?);
    if at["globe"].as_str().is_some_and(|g| !g.ends_with("/Q2")) {
        return None;
    }
    let people = best(e, "P1082");
    Some(Place {
        id: id.into(),
        name: label(e, "labels", language)?.into(),
        about: label(e, "descriptions", language).unwrap_or("").into(),
        latitude: at["latitude"].as_f64()?,
        longitude: at["longitude"].as_f64()?,
        country: other(e, "P17"),
        region: other(e, "P131"),
        population: people.and_then(|s| value(s)["amount"].as_str()?.parse().ok()),
        population_year: people.and_then(when),
        elevation: amount(e, "P2044", &[("Q11573", 1.0), ("Q3710", 0.3048), ("Q828224", 1000.0)]),
        area: amount(e, "P2046", &[("Q712226", 1.0), ("Q35852", 0.01), ("Q25343", 1e-6), ("Q232291", 2.589988), ("Q81292", 0.004046856)]),
        founded: best(e, "P571").and_then(|s| year(value(s))),
    })
}

/// Of the places called just what was asked for, those with the most articles about them first (a village rather than
/// the ponds named after it); the others stay after them
fn best_known_first(ids: Vec<String>, all: &Value, text: &str, language: &str) -> Vec<String> {
    let text = text.trim().to_lowercase();
    let (mut same, rest): (Vec<String>, Vec<String>) = ids.into_iter().partition(|i| label(&all[i], "labels", language).is_some_and(|l| l.to_lowercase() == text));
    same.sort_by_key(|i| std::cmp::Reverse(all[i]["sitelinks"].as_object().map_or(0, |l| l.len())));
    same.extend(rest);
    same
}

fn places(text: &str, language: &str) -> Result<Vec<Place>, String> {
    let language = if !language.is_empty() && language.len() <= 12 && language.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') { language.to_lowercase() } else { "en".into() };
    let a = agent();
    // names that begin like that first, then anything about it ("Halifax Nova Scotia")
    let named = wiki(&a, &format!("action=wbsearchentities&type=item&limit=20&search={}&language={language}&uselang={language}", enc(text)))?;
    let mut ids: Vec<String> = named["search"].as_array().into_iter().flatten().filter_map(|x| x["id"].as_str().map(Into::into)).collect();
    if ids.len() < 5 {
        let about = wiki(&a, &format!("action=query&list=search&srlimit=20&srsearch={}", enc(&format!("{text} haswbstatement:P625"))))?;
        ids.extend(about["query"]["search"].as_array().into_iter().flatten().filter_map(|x| x["title"].as_str().map(Into::into)));
    }
    let mut seen = BTreeSet::new();
    ids.retain(|i| i.starts_with('Q') && i[1..].bytes().all(|b| b.is_ascii_digit()) && seen.insert(i.clone()));
    if ids.is_empty() {
        return Ok(vec![]);
    }
    ids.truncate(40);
    let all = wiki(&a, &format!("action=wbgetentities&props=labels%7Cdescriptions%7Cclaims%7Csitelinks&languages={language}%7Cen%7Cmul&ids={}", ids.join("%7C")))?;
    ids = best_known_first(ids, &all["entities"], text, &language);
    let mut found: Vec<Place> = ids.iter().filter_map(|i| read_place(i, &all["entities"][i], &language)).take(12).collect();
    // the names of their countries and regions
    let names: BTreeSet<String> = found.iter().flat_map(|p| [p.country.clone(), p.region.clone()]).flatten().filter(|i| i.starts_with('Q') && i[1..].bytes().all(|b| b.is_ascii_digit())).collect();
    let named = if names.is_empty() { Value::Null } else { wiki(&a, &format!("action=wbgetentities&props=labels&languages={language}%7Cen%7Cmul&ids={}", names.into_iter().take(50).collect::<Vec<_>>().join("%7C")))? };
    for p in &mut found {
        for x in [&mut p.country, &mut p.region] {
            *x = x.take().and_then(|i| label(&named["entities"][&i], "labels", &language).map(Into::into));
        }
    }
    Ok(found)
}

/// Places by name, with what's known of them
#[tauri::command]
pub async fn plugin_places(text: String, language: String) -> Result<Vec<Place>, String> {
    let text: String = text.trim().chars().take(100).collect();
    if text.is_empty() {
        return Ok(vec![]);
    }
    tauri::async_runtime::spawn_blocking(move || places(&text, &language)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn where_tiles_are() {
        assert_eq!((across(-180.0), across(0.0), across(180.0)), (0.0, 0.5, 1.0));
        assert!((down(0.0) - 0.5).abs() < 1e-12 && down(TOP).abs() < 1e-5 && (down(-TOP) - 1.0).abs() < 1e-5);
        // Halifax in zoom 14, as OpenStreetMap numbers its tiles
        let a = Area { west: -63.58, south: 44.64, east: -63.57, north: 44.65 };
        let n = 16384.0f64;
        let [x0, x1, y0, y1] = tiles(place(a).unwrap(), 14);
        assert_eq!(x0, (across(-63.58) * n) as i64);
        assert!(x1 >= x0 && y1 >= y0 && count([x0, x1, y0, y1]) <= 4);
        // over the date line, and the whole world
        let [x0, x1, ..] = tiles(place(Area { west: 179.0, south: -10.0, east: 181.0, north: 10.0 }).unwrap(), 4);
        assert_eq!((x0, x1), (15, 16));
        assert_eq!(count(tiles(place(Area { west: -180.0, south: -85.0, east: 180.0, north: 85.0 }).unwrap(), 2)), 16);
        for (w, s, e, n) in [(0.0, 10.0, 1.0, 5.0), (0.0, 0.0, 0.0, 1.0), (0.0, 0.0, 1.0, 89.0), (f64::NAN, 0.0, 1.0, 1.0), (-200.0, 0.0, 1.0, 1.0), (0.0, 0.0, 361.0, 1.0)] {
            assert!(place(Area { west: w, south: s, east: e, north: n }).is_err());
        }
    }

    /// A PNG file of red, green and blue (each row begins with 0), stored without compressing it
    fn png(w: u32, h: u32, rows: &[u8]) -> Vec<u8> {
        let crc = |b: &[u8]| !b.iter().fold(!0u32, |c, b| (0..8).fold(c ^ *b as u32, |c, _| if c & 1 == 1 { c >> 1 ^ 0xedb8_8320 } else { c >> 1 }));
        let part = |kind: &[u8], b: &[u8]| { let x = [kind, b].concat(); [&(b.len() as u32).to_be_bytes() as &[u8], &x, &crc(&x).to_be_bytes()].concat() };
        let (a, b) = rows.iter().fold((1u32, 0u32), |(a, b), v| { let a = (a + *v as u32) % 65521; (a, (b + a) % 65521) });
        let n = rows.len() as u16;
        let z = [&[0x78u8, 1, 1] as &[u8], &n.to_le_bytes(), &(!n).to_le_bytes(), rows, &(b << 16 | a).to_be_bytes()].concat();
        [b"\x89PNG\r\n\x1a\n" as &[u8], &part(b"IHDR", &[&w.to_be_bytes() as &[u8], &h.to_be_bytes(), &[8, 2, 0, 0, 0]].concat()), &part(b"IDAT", &z), &part(b"IEND", b"")].concat()
    }

    #[test]
    fn heights_from_colors() {
        // 0 m, 100.5 m and -10 m
        let px = [[128u8, 0, 0], [128, 100, 128], [127, 246, 0], [128, 0, 0]];
        let line = |a: &[u8], b: &[u8]| [&[0u8] as &[u8], a, b].concat();
        let b = png(2, 2, &[line(&px[0], &px[1]), line(&px[2], &px[3])].concat());
        assert_eq!(decode(&b, 2).unwrap(), [0.0, 100.5, -10.0, 0.0]);
        assert!(decode(&b, 256).is_err() && decode(b"<html>", 256).is_err());
    }

    #[test]
    fn only_its_own_address() {
        let t = |u: &str| template(json!({ "tiles": [u] }).to_string().as_bytes());
        assert!(t("https://tiles.openfreemap.org/planet/1/{z}/{x}/{y}.pbf").is_some());
        for u in ["https://evil.com/{z}/{x}/{y}", "http://tiles.openfreemap.org/{z}/{x}/{y}", "https://tiles.openfreemap.org.evil.com/{z}/{x}/{y}", "https://tiles.openfreemap.org/planet"] {
            assert!(t(u).is_none(), "{u}");
        }
        assert!(template(b"nothing").is_none());
        assert_eq!(enc("São Paulo&x=1"), "S%C3%A3o%20Paulo%26x%3D1");
    }

    #[test]
    fn a_place_from_wikidata() {
        let q = |amount: &str, unit: &str| json!({ "amount": amount, "unit": format!("http://www.wikidata.org/entity/{unit}") });
        let s = |rank: &str, v: Value, y: Option<&str>| json!({ "rank": rank, "mainsnak": { "snaktype": "value", "datavalue": { "value": v } }, "qualifiers": { "P585": y.map(|y| json!([{ "datavalue": { "value": { "time": y } } }])) } });
        let at = |globe: &str| json!([s("normal", json!({ "latitude": 44.65, "longitude": -63.57, "globe": format!("http://www.wikidata.org/entity/{globe}") }), None)]);
        let mut e = json!({
            "labels": { "en": { "value": "Halifax" } }, "descriptions": { "en": { "value": "city" }, "de": { "value": "Stadt" } },
            "claims": {
                "P625": at("Q2"),
                "P1082": [s("normal", q("+403131", "1"), Some("+2016-01-01T00:00:00Z")), s("normal", q("+439819", "1"), Some("+2021-00-00T00:00:00Z")), s("deprecated", q("+9", "1"), Some("+2025-01-01T00:00:00Z"))],
                "P2044": [s("normal", q("+100", "Q3710"), None)],
                "P571": [s("normal", json!({ "time": "+1749-06-21T00:00:00Z" }), None)],
                "P17": [s("normal", json!({ "id": "Q16" }), None)],
            }
        });
        let p = read_place("Q2141", &e, "de").unwrap();
        assert_eq!((p.name.as_str(), p.about.as_str(), p.population, p.population_year, p.founded, p.country.as_deref(), p.area), ("Halifax", "Stadt", Some(439819.0), Some(2021), Some(1749), Some("Q16"), None));
        assert!((p.elevation.unwrap() - 30.48).abs() < 1e-9);
        // one that isn't on Earth, and something that isn't a place
        e["claims"]["P625"] = at("Q405");
        assert!(read_place("Q1", &e, "en").is_none());
        e["claims"]["P625"] = Value::Null;
        assert!(read_place("Q1", &e, "en").is_none());
        assert_eq!(year(&json!({ "time": "-0753-04-21T00:00:00Z" })), Some(-753));
    }

    #[test]
    fn the_best_known_of_a_name_first() {
        let e = |name: &str, n: usize| json!({ "labels": { "en": { "value": name } }, "sitelinks": (0..n).map(|i| (format!("w{i}"), json!({}))).collect::<serde_json::Map<_, _>>() });
        let all = json!({ "Q1": e("Clear Lake", 1), "Q2": e("Clear Lake Airport", 9), "Q3": e("Clear Lake", 1), "Q4": e("Clear Lake", 4) });
        let l = best_known_first(["Q1", "Q2", "Q3", "Q4", "Q5"].map(String::from).to_vec(), &all, " clear lake", "en");
        assert_eq!(l, ["Q4", "Q1", "Q3", "Q2", "Q5"]);
    }

    /// What a search gives: `PLACE="Halifax" cargo test -p pilight places_by_name -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn places_by_name() {
        for p in places(&std::env::var("PLACE").unwrap(), "en").unwrap() {
            println!("{} | {} | {:?} | {:.3}, {:.3}", p.name, p.about, p.region, p.latitude, p.longitude);
        }
    }
    /// The services themselves: `cargo test -p pilight maps_come -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn maps_come() {
        let l = places("Halifax", "en").unwrap();
        println!("{l:#?}");
        assert!(l.iter().any(|p| p.population.is_some() && p.country.as_deref() == Some("Canada")));
        let area = Area { west: -63.63, south: 44.62, east: -63.53, north: 44.68 };
        for s in SOURCES {
            let h = heights(HeightsAsked { area, source: s.id.into(), width: 300, height: 260 }).unwrap();
            println!("{}: {} to {} m", s.id, h.lowest, h.highest);
            assert!(h.highest > 40.0 && h.highest < 200.0);
        }
        let t = map_tiles(TilesAsked { area, zoom: 14 }).unwrap();
        println!("{} tiles, {} characters", t.tiles.len(), t.data.len());
        assert!(t.zoom == 14 && t.tiles.len() >= 9);
    }
}
