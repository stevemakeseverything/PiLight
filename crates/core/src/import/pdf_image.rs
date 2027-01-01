//! The images in a PDF, as files the rest of PiLight reads: a JPEG as it is in the file wherever that's possible, the
//! rest as a PNG. JPEG 2000, JBIG2 and two-way fax images aren't read.

use std::borrow::Cow;

use image::{imageops, DynamicImage, GrayAlphaImage, GrayImage, ImageFormat, RgbImage, RgbaImage};
use lopdf::{Dictionary, Document, Object, Stream};
use zune_jpeg::zune_core::{bytestream::ZCursor, colorspace::ColorSpace, options::DecoderOptions};

use super::pdf::{deref, dict, num, Space};
use super::Rgb;

/// An image file.
pub struct Picture {
    pub mime: &'static str,
    pub bytes: Vec<u8>,
}

/// The most an image unpacks to, and its most pixels: past any real scan.
const MOST_BYTES: usize = 1 << 30;
const MOST_PIXELS: usize = 250_000_000;

/// A dictionary's entry, by its name or the short one images inside a page's own text use.
fn get<'a>(doc: &'a Document, d: &'a Dictionary, key: &[u8], short: &[u8]) -> Option<&'a Object> {
    d.get(key).or_else(|_| d.get(short)).ok().map(|o| deref(doc, o)).filter(|o| !matches!(o, Object::Null))
}

fn list(doc: &Document, o: &Object) -> Option<Vec<f64>> {
    match o {
        Object::Array(a) => Some(a.iter().map(|o| num(deref(doc, o))).collect()),
        _ => None,
    }
}

/// What an image's data is once its general packing is off.
enum Packed {
    Plain,
    Jpeg,
    /// how it's coded (the K of its settings), the lines' width, and whether a 1 is black
    Fax { k: f64, columns: usize, black_is_1: bool },
}

fn unpack(doc: &Document, s: &Stream) -> Option<(Vec<u8>, Packed)> {
    let as_list = |o: Option<&Object>| -> Vec<Object> {
        match o {
            Some(Object::Array(a)) => a.iter().map(|o| deref(doc, o).clone()).collect(),
            Some(o) => vec![o.clone()],
            None => vec![],
        }
    };
    let mut filters = as_list(get(doc, &s.dict, b"Filter", b"F"));
    let mut settings = as_list(get(doc, &s.dict, b"DecodeParms", b"DP"));
    settings.resize(filters.len(), Object::Null);
    for p in &mut settings {
        if let Object::Dictionary(d) = p {
            let plain = d.iter().map(|(k, v)| (k.clone(), deref(doc, v).clone())).collect::<Vec<_>>();
            plain.into_iter().for_each(|(k, v)| d.set(k, v));
        }
    }
    let how = match filters.last() {
        Some(Object::Name(n)) => match n.as_slice() {
            b"DCTDecode" | b"DCT" => Packed::Jpeg,
            b"CCITTFaxDecode" | b"CCF" => {
                let p = settings.last().and_then(|o| o.as_dict().ok());
                let n = |k: &[u8], usual: f64| p.and_then(|d| d.get(k).ok()).map_or(usual, num);
                let yes = |k: &[u8]| p.and_then(|d| d.get(k).ok()).is_some_and(|o| matches!(o, Object::Boolean(true)));
                if yes(b"EncodedByteAlign") {
                    return None;
                }
                Packed::Fax { k: n(b"K", 0.0), columns: n(b"Columns", 1728.0) as usize, black_is_1: yes(b"BlackIs1") }
            }
            _ => Packed::Plain,
        },
        _ => Packed::Plain,
    };
    if !matches!(how, Packed::Plain) {
        filters.pop();
        settings.pop();
    }
    if filters.is_empty() {
        return Some((s.content.clone(), how));
    }
    let mut d = Dictionary::new();
    d.set("Filter", Object::Array(filters));
    d.set("DecodeParms", Object::Array(settings));
    Some((Stream::new(d, s.content.clone()).decompressed_content_with_limit(MOST_BYTES).ok()?, how))
}

/// A fax's lines as rows of bits, the way the PDF counts them.
fn fax_rows(data: &[u8], k: f64, columns: usize, h: usize, black_is_1: bool) -> Option<Vec<u8>> {
    let (width, row) = (u16::try_from(columns).ok()?, columns.div_ceil(8));
    let mut out: Vec<u8> = vec![];
    let mut line = |t: &[u16]| {
        if out.len() >= row * h {
            return;
        }
        let at = out.len();
        out.resize(at + row, 0);
        for (x, c) in fax::decoder::pels(t, width).enumerate() {
            if (c == fax::Color::Black) == black_is_1 {
                out[at + x / 8] |= 0x80 >> (x % 8);
            }
        }
    };
    if k < 0.0 {
        let _ = fax::decoder::decode_g4(data.iter().copied(), width, u16::try_from(h).ok(), &mut line);
    } else if k == 0.0 {
        let _ = fax::decoder::decode_g3(data.iter().copied(), &mut line);
    } else {
        return None;
    }
    Some(out)
}

/// A JPEG's numbers as they are in the file (red, green and blue if they're kept as lightness and color), how many each
/// pixel has, and its size. Cyan, magenta, yellow and black stay that.
fn jpeg(data: &[u8]) -> Option<(Vec<u8>, usize, usize, usize)> {
    let mut head = zune_jpeg::JpegDecoder::new(ZCursor::new(data));
    head.decode_headers().ok()?;
    let from = head.input_colorspace()?;
    let (w, h) = head.dimensions()?;
    if w.checked_mul(h)? > MOST_PIXELS {
        return None;
    }
    let (to, n) = match from {
        ColorSpace::Luma => (ColorSpace::Luma, 1),
        ColorSpace::CMYK | ColorSpace::YCCK => (from, 4),
        _ => (ColorSpace::RGB, 3),
    };
    let mut px = zune_jpeg::JpegDecoder::new_with_options(ZCursor::new(data), DecoderOptions::default().jpeg_set_out_colorspace(to)).decode().ok()?;
    if from == ColorSpace::YCCK {
        for p in px.chunks_exact_mut(4) {
            let (y, cb, cr) = (p[0] as f32, p[1] as f32 - 128.0, p[2] as f32 - 128.0);
            for (v, lit) in p.iter_mut().zip([y + 1.402 * cr, y - 0.344136 * cb - 0.714136 * cr, y + 1.772 * cb]) {
                *v = 255 - lit.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    Some((px, n, w, h))
}

/// How an image's numbers turn into colors.
enum Colors {
    /// one number: the color for each
    Table(Vec<Rgb>),
    /// several, and the range each of them stands for
    Mix(Space, Vec<[f64; 2]>),
}

/// A color of an image. Cyan, magenta and yellow come out the way printing inks look rather than as pure ones, or a photo made
/// for print would be far too light; black stays black.
fn shade(s: &Space, v: &[f64]) -> Rgb {
    let (Space::Cmyk, [c, m, y, k, ..]) = (s, v) else { return s.color(v).unwrap_or([0; 3]) };
    // the paper, each ink alone, and the inks over each other
    const INKS: [([u8; 3], Rgb); 8] = [
        ([0, 0, 0], [255, 255, 255]),
        ([1, 0, 0], [0, 174, 239]),
        ([0, 1, 0], [236, 0, 140]),
        ([0, 0, 1], [255, 242, 0]),
        ([1, 1, 0], [46, 49, 146]),
        ([1, 0, 1], [0, 166, 81]),
        ([0, 1, 1], [237, 28, 36]),
        ([1, 1, 1], [54, 54, 57]),
    ];
    let mut out = [0.0; 3];
    for (on, color) in INKS {
        let much: f64 = on.iter().zip([c, m, y]).map(|(on, v)| if *on == 1 { v.clamp(0.0, 1.0) } else { 1.0 - v.clamp(0.0, 1.0) }).product();
        out.iter_mut().zip(color).for_each(|(o, c)| *o += much * c as f64);
    }
    out.map(|v| (v * (1.0 - k.clamp(0.0, 1.0))).round() as u8)
}

/// How many numbers a color has in this space.
fn parts(doc: &Document, o: &Object, s: &Space) -> usize {
    match s {
        Space::Rgb | Space::Lab => 3,
        Space::Cmyk => 4,
        Space::Ink => match o {
            Object::Array(a) if matches!(a.first().map(|o| deref(doc, o)), Some(Object::Name(n)) if n == b"DeviceN") => {
                a.get(1).and_then(|o| deref(doc, o).as_array().ok()).map_or(1, |names| names.len().max(1))
            }
            _ => 1,
        },
        _ => 1,
    }
}

/// The ranges a space's numbers have unless the image says otherwise.
fn ranges(doc: &Document, o: &Object, s: &Space, n: usize) -> Vec<[f64; 2]> {
    if !matches!(s, Space::Lab) {
        return vec![[0.0, 1.0]; n];
    }
    let given = match o {
        Object::Array(a) => a.get(1).and_then(|o| dict(doc, o)).and_then(|d| get(doc, d, b"Range", b"Range")).and_then(|o| list(doc, o)),
        _ => None,
    };
    let r = given.filter(|r| r.len() == 4).unwrap_or(vec![-100.0, 100.0, -100.0, 100.0]);
    vec![[0.0, 100.0], [r[0], r[1]], [r[2], r[3]]]
}

fn colors(doc: &Document, cs: Option<&Object>, res: Option<&Dictionary>, bits: usize, decode: Option<&[f64]>, usual: usize) -> Option<(Colors, usize)> {
    let most = (1usize << bits) - 1;
    // a name of the page's own stands for what its list says
    let cs = cs.map(|o| match o {
        Object::Name(n) => res.and_then(|r| r.get(b"ColorSpace").ok()).and_then(|o| dict(doc, o)).and_then(|d| d.get(n).ok()).map_or(o, |o| deref(doc, o)),
        o => o,
    });
    if let Some(Object::Array(a)) = cs {
        if a.len() >= 4 && matches!(deref(doc, &a[0]), Object::Name(n) if n == b"Indexed" || n == b"I") {
            let base = deref(doc, &a[1]);
            let space = Space::read(doc, base, res, 0);
            let n = parts(doc, base, &space);
            let span = ranges(doc, base, &space, n);
            let table: Cow<[u8]> = match deref(doc, &a[3]) {
                Object::String(s, _) => Cow::Borrowed(s.as_slice()),
                Object::Stream(s) => Cow::Owned(s.get_plain_content_with_limit(1 << 20).ok()?),
                _ => return None,
            };
            let entry = |i: usize| -> Rgb {
                let c = table.get(i * n..(i + 1) * n).unwrap_or(&[]);
                let v: Vec<f64> = c.iter().zip(&span).map(|(b, r)| r[0] + (r[1] - r[0]) * *b as f64 / 255.0).collect();
                if v.len() < n { [0; 3] } else { shade(&space, &v) }
            };
            let d = decode.filter(|d| d.len() >= 2).map_or([0.0, most as f64], |d| [d[0], d[1]]);
            let last = num(deref(doc, &a[2])).clamp(0.0, 255.0);
            return Some((Colors::Table((0..=most).map(|v| entry((d[0] + (d[1] - d[0]) * v as f64 / most as f64).round().clamp(0.0, last) as usize)).collect()), 1));
        }
    }
    let (space, n, mut span) = match cs {
        Some(o) => {
            let s = Space::read(doc, o, res, 0);
            let n = parts(doc, o, &s);
            let r = ranges(doc, o, &s, n);
            (s, n, r)
        }
        None => (match usual { 4 => Space::Cmyk, 3 => Space::Rgb, _ => Space::Gray }, usual, vec![[0.0, 1.0]; usual]),
    };
    if let Some(d) = decode.filter(|d| d.len() >= 2 * n) {
        span = d.chunks_exact(2).take(n).map(|c| [c[0], c[1]]).collect();
    }
    Some(if n == 1 {
        let r = span[0];
        (Colors::Table((0..=most).map(|v| space.color(&[r[0] + (r[1] - r[0]) * v as f64 / most as f64]).unwrap_or([0; 3])).collect()), 1)
    } else {
        (Colors::Mix(space, span), n)
    })
}

/// A row of numbers, `bits` each, as bytes (16-bit ones lose their lower half).
fn row_of(data: &[u8], bits: usize, out: &mut [u8]) {
    for (i, v) in out.iter_mut().enumerate() {
        *v = match bits {
            8 => data[i],
            16 => data[2 * i],
            _ => (data[i * bits / 8] >> (8 - bits - i * bits % 8)) & ((1 << bits) - 1) as u8,
        };
    }
}

/// An image's pixels: their colors, and how solid each is (none: all of them wholly).
struct Pixels {
    w: usize,
    h: usize,
    rgb: Vec<u8>,
    alpha: Option<Vec<u8>>,
}

/// `fill`: what a stencil is painted with.
fn pixels(doc: &Document, s: &Stream, res: Option<&Dictionary>, fill: Rgb, with_masks: bool) -> Option<Pixels> {
    let d = &s.dict;
    let (mut w, mut h) = (num(get(doc, d, b"Width", b"W")?) as usize, num(get(doc, d, b"Height", b"H")?) as usize);
    let stencil = matches!(get(doc, d, b"ImageMask", b"IM"), Some(Object::Boolean(true)));
    let mut bits = if stencil { 1 } else { get(doc, d, b"BitsPerComponent", b"BPC").map_or(8.0, num) as usize };
    let decode = get(doc, d, b"Decode", b"D").and_then(|o| list(doc, o));
    let (mut data, how) = unpack(doc, s)?;
    let (mut given, mut wide) = (None, None);
    match how {
        Packed::Plain => {}
        Packed::Jpeg => {
            let (px, n, jw, jh) = jpeg(&data)?;
            (data, w, h, bits, given) = (px, jw, jh, 8, Some(n));
        }
        Packed::Fax { k, columns, black_is_1 } => {
            data = fax_rows(&data, k, columns, h, black_is_1)?;
            (bits, wide) = (1, Some(columns));
        }
    }
    if w == 0 || h == 0 || w.checked_mul(h)? > MOST_PIXELS || !matches!(bits, 1 | 2 | 4 | 8 | 16) {
        return None;
    }
    let seen = bits.min(8); // what's left of 16 bits
    let (colors, n) = if stencil { (Colors::Table(vec![fill; 2]), 1) } else { colors(doc, get(doc, d, b"ColorSpace", b"CS"), res, seen, decode.as_deref(), given.unwrap_or(1))? };
    // a JPEG that isn't in the colors the PDF says it is
    let (colors, n) = match given {
        Some(g) if g != n => self::colors(doc, None, res, 8, None, g)?,
        _ => (colors, n),
    };
    let row = (wide.unwrap_or(w).max(w) * n * bits).div_ceil(8);
    // cut short: the rest stays white, if there's something of it
    if data.len() < row * h {
        if data.len() * 4 < row * h {
            return None;
        }
        data.resize(row * h, 0xff);
    }
    let key = match get(doc, d, b"Mask", b"Mask") {
        Some(o @ Object::Array(_)) if with_masks => list(doc, o).filter(|k| k.len() >= 2 * n),
        _ => None,
    };
    let paints_1 = decode.as_ref().is_some_and(|d| d.first() == Some(&1.0));
    let most = ((1usize << seen) - 1) as f64;
    let mut rgb = vec![0u8; w * h * 3];
    let mut alpha = (stencil || key.is_some()).then(|| vec![255u8; w * h]);
    let mut vals = vec![0u8; w * n];
    let (mut last, mut last_color) = (vec![], [0u8; 3]);
    for y in 0..h {
        row_of(&data[y * row..], bits, &mut vals);
        for (x, v) in vals.chunks_exact(n).enumerate() {
            let c = match &colors {
                Colors::Table(t) => t[v[0] as usize],
                Colors::Mix(space, span) => {
                    if last != v {
                        let f: Vec<f64> = v.iter().zip(span).map(|(v, r)| r[0] + (r[1] - r[0]) * *v as f64 / most).collect();
                        last_color = shade(space, &f);
                        last = v.to_vec();
                    }
                    last_color
                }
            };
            let i = y * w + x;
            rgb[i * 3..i * 3 + 3].copy_from_slice(&c);
            if let Some(a) = &mut alpha {
                let hidden = if stencil { (v[0] == 1) != paints_1 } else { key.as_ref().is_some_and(|k| v.iter().zip(k.chunks_exact(2)).all(|(v, r)| (r[0]..=r[1]).contains(&(*v as f64)))) };
                if hidden {
                    a[i] = 0;
                }
            }
        }
    }
    let mut out = Pixels { w, h, rgb, alpha };
    if with_masks {
        // another image that says how solid this one is, or a stencil that says where it is at all
        let soft = match get(doc, d, b"SMask", b"SMask") {
            Some(Object::Stream(m)) => pixels(doc, m, res, [0; 3], false).map(|p| (p.w, p.h, p.rgb.chunks_exact(3).map(|c| c[0]).collect::<Vec<u8>>())),
            _ => match get(doc, d, b"Mask", b"Mask") {
                Some(Object::Stream(m)) => pixels(doc, m, res, [0; 3], false).and_then(|p| p.alpha.map(|a| (p.w, p.h, a))),
                _ => None,
            },
        };
        if let Some((mw, mh, a)) = soft {
            let mut a = GrayImage::from_raw(mw as u32, mh as u32, a)?;
            // the finer of the two sets the size
            if mw * mh > w * h {
                let big = RgbImage::from_raw(w as u32, h as u32, out.rgb)?;
                out = Pixels { w: mw, h: mh, rgb: imageops::resize(&big, mw as u32, mh as u32, imageops::FilterType::Triangle).into_raw(), alpha: None };
            } else if (mw, mh) != (w, h) {
                a = imageops::resize(&a, w as u32, h as u32, imageops::FilterType::Triangle);
            }
            out.alpha = Some(a.into_raw());
        }
    }
    Some(out)
}

/// An image as a file; `small`: no more than that many pixels along its longer side, for a page's preview. None: not one
/// PiLight can read.
pub fn read(doc: &Document, s: &Stream, res: Option<&Dictionary>, fill: Rgb, small: Option<u32>) -> Option<Picture> {
    let has = |k: &[u8], short: &[u8]| get(doc, &s.dict, k, short).is_some();
    // a JPEG with nothing done to it stays as it is, if it's gray or red, green and blue
    if small.is_none() && !has(b"SMask", b"SMask") && !has(b"Mask", b"Mask") && !has(b"Decode", b"D") && !has(b"ImageMask", b"IM") {
        if let Some((data, Packed::Jpeg)) = unpack(doc, s) {
            let plain = get(doc, &s.dict, b"ColorSpace", b"CS").map_or(Some(0), |o| match Space::read(doc, o, res, 0) {
                Space::Gray => Some(1),
                Space::Rgb => Some(3),
                _ => None,
            });
            let n = image::ImageReader::with_format(std::io::Cursor::new(&data), ImageFormat::Jpeg).into_dimensions().ok().and_then(|_| {
                let mut j = zune_jpeg::JpegDecoder::new(ZCursor::new(&data));
                j.decode_headers().ok()?;
                Some(match j.input_colorspace()? { ColorSpace::Luma => 1, ColorSpace::CMYK | ColorSpace::YCCK => 4, _ => 3 })
            });
            if n.is_some_and(|n| n != 4 && (plain == Some(n) || plain == Some(0))) {
                return Some(Picture { mime: "image/jpeg", bytes: data });
            }
        }
    }
    let p = pixels(doc, s, res, fill, true)?;
    let (w, h) = (p.w as u32, p.h as u32);
    let alpha = p.alpha.filter(|a| a.iter().any(|v| *v < 255));
    let gray = p.rgb.chunks_exact(3).all(|c| c[0] == c[1] && c[1] == c[2]);
    let lit = || p.rgb.chunks_exact(3).map(|c| c[0]);
    let mut im = match (gray, alpha) {
        (true, None) => DynamicImage::ImageLuma8(GrayImage::from_raw(w, h, lit().collect())?),
        (true, Some(a)) => DynamicImage::ImageLumaA8(GrayAlphaImage::from_raw(w, h, lit().zip(a).flat_map(|(v, a)| [v, a]).collect())?),
        (false, None) => DynamicImage::ImageRgb8(RgbImage::from_raw(w, h, p.rgb)?),
        (false, Some(a)) => DynamicImage::ImageRgba8(RgbaImage::from_raw(w, h, p.rgb.chunks_exact(3).zip(a).flat_map(|(c, a)| [c[0], c[1], c[2], a]).collect())?),
    };
    if let Some(s) = small.filter(|s| w.max(h) > *s) {
        im = im.thumbnail(s, s);
    }
    let mut bytes = std::io::Cursor::new(vec![]);
    im.write_to(&mut bytes, ImageFormat::Png).ok()?;
    Some(Picture { mime: "image/png", bytes: bytes.into_inner() })
}
