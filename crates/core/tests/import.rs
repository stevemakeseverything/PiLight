//! DXF and PDF import, using files generated on the fly.

use dxf::entities::{Arc, Circle, Entity, EntityType, Insert, Line, LwPolyline, Text};
use dxf::enums::{AcadVersion, Units};
use dxf::{Block, Drawing, LwPolylineVertex, Point};
use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Document, Object, Stream};
use pilight_core::geom::{path_bbox, polygon_area};
use pilight_core::import;
use pilight_core::model::Path;

fn ent(e: EntityType) -> Entity {
    Entity { common: Default::default(), specific: e }
}
fn line(x1: f64, y1: f64, x2: f64, y2: f64) -> Entity {
    ent(EntityType::Line(Line { p1: Point::new(x1, y1, 0.0), p2: Point::new(x2, y2, 0.0), ..Default::default() }))
}
fn dxf_bytes(d: &mut Drawing) -> Vec<u8> {
    // R12 (the library default) has no $INSUNITS and no LWPOLYLINE; real CAD exports are newer
    d.header.version = AcadVersion::R2000;
    let mut buf = Vec::new();
    d.save(&mut buf).unwrap();
    buf
}
fn area(p: &Path) -> f64 {
    polygon_area(&p.pts).abs()
}
fn size(p: &Path) -> (f64, f64) {
    let b = path_bbox(p);
    (b.max_x - b.min_x, b.max_y - b.min_y)
}
fn near(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() <= tol
}

#[test]
fn dxf_entities_blocks_and_chaining() {
    let mut d = Drawing::new();
    d.header.default_drawing_units = Units::Millimeters;
    // rectangle 50×30 drawn as four loose LINEs, one of them backwards
    for e in [line(0.0, 0.0, 50.0, 0.0), line(50.0, 30.0, 50.0, 0.0), line(50.0, 30.0, 0.0, 30.0), line(0.0, 30.0, 0.0, 0.0)] {
        d.add_entity(e);
    }
    // circle r=10
    d.add_entity(ent(EntityType::Circle(Circle::new(Point::new(100.0, 15.0, 0.0), 10.0))));
    // a slot: two lines + two half-circle ARCs (loose)
    d.add_entity(line(130.0, 0.0, 170.0, 0.0));
    d.add_entity(ent(EntityType::Arc(Arc::new(Point::new(170.0, 10.0, 0.0), 10.0, 270.0, 90.0))));
    d.add_entity(line(170.0, 20.0, 130.0, 20.0));
    d.add_entity(ent(EntityType::Arc(Arc::new(Point::new(130.0, 10.0, 0.0), 10.0, 90.0, 270.0))));
    // closed LWPOLYLINE with one bulge = 1 (half circle) on a 20 mm chord
    let mut pl = LwPolyline::default();
    pl.set_is_closed(true);
    for (x, y, b) in [(200.0, 0.0, 0.0), (220.0, 0.0, 1.0), (220.0, 20.0, 0.0), (200.0, 20.0, 0.0)] {
        pl.vertices.push(LwPolylineVertex { x, y, bulge: b, ..Default::default() });
    }
    d.add_entity(ent(EntityType::LwPolyline(pl)));
    // block: 10×10 square, inserted rotated 90° and scaled ×2
    let mut b = Block { name: "SQ".into(), ..Default::default() };
    b.entities = vec![line(0.0, 0.0, 10.0, 0.0), line(10.0, 0.0, 10.0, 10.0), line(10.0, 10.0, 0.0, 10.0), line(0.0, 10.0, 0.0, 0.0)];
    d.add_block(b);
    d.add_entity(ent(EntityType::Insert(Insert {
        name: "SQ".into(),
        location: Point::new(300.0, 0.0, 0.0),
        rotation: 90.0,
        x_scale_factor: 2.0,
        y_scale_factor: 2.0,
        ..Default::default()
    })));
    d.add_entity(ent(EntityType::Text(Text { value: "hello".into(), ..Default::default() })));

    let r = import::dxf::import(&dxf_bytes(&mut d)).unwrap();
    let paths: Vec<&Path> = r.groups.iter().flat_map(|g| g.1.iter()).collect();
    assert_eq!(paths.len(), 5, "rect, circle, slot, polyline, block square: {:?}", paths.iter().map(|p| size(p)).collect::<Vec<_>>());
    assert!(paths.iter().all(|p| p.closed), "loose segments must be chained into closed shapes");
    let find = |w: f64, h: f64| paths.iter().find(|p| { let (a, b) = size(p); near(a, w, 0.05) && near(b, h, 0.05) }).copied();
    let rect = find(50.0, 30.0).expect("rectangle");
    assert!(near(area(rect), 1500.0, 0.01), "rect area {}", area(rect));
    let circle = find(20.0, 20.0).expect("circle");
    assert!(circle.nodes.is_some(), "circle should stay a Bézier curve");
    assert!(near(area(circle), std::f64::consts::PI * 100.0, 0.5), "circle area {}", area(circle));
    let slot = find(60.0, 20.0).expect("slot");
    assert!(near(area(slot), 40.0 * 20.0 + std::f64::consts::PI * 100.0, 1.0), "slot area {}", area(slot));
    let bulge = find(30.0, 20.0).expect("bulge polyline: 20 wide + 10 mm half-circle");
    assert!(near(area(bulge), 400.0 + std::f64::consts::PI * 50.0, 1.0), "bulge area {}", area(bulge));
    let sq = find(20.0, 20.0).filter(|p| p.nodes.is_none()).or_else(|| paths.iter().find(|p| p.nodes.is_none() && near(area(p), 400.0, 0.1)).copied()).expect("inserted square");
    assert!(near(area(sq), 400.0, 0.1));
    // the 10 mm block square, ×2 and rotated 90° CCW about its insert point (300, 0),
    // spans x 280 → 300: so the drawing is 300 mm wide, and the square sits at its right edge
    assert!(near(r.width_mm, 300.0, 0.01), "width {}", r.width_mm);
    let b = path_bbox(sq);
    assert!(near(b.min_x, 280.0, 0.01) && near(b.max_x, 300.0, 0.01), "rotated insert at x {}..{}", b.min_x, b.max_x);
    assert!(r.warnings.iter().any(|w| w.contains("Text")), "{:?}", r.warnings);
}

#[test]
fn dxf_inch_units() {
    let mut d = Drawing::new();
    d.header.default_drawing_units = Units::Inches;
    d.add_entity(ent(EntityType::Circle(Circle::new(Point::new(0.0, 0.0, 0.0), 1.0))));
    let r = import::dxf::import(&dxf_bytes(&mut d)).unwrap();
    assert!(near(r.width_mm, 50.8, 0.01), "1 in radius → 50.8 mm across, got {}", r.width_mm);
    let mut d = Drawing::new();
    d.header.default_drawing_units = Units::Unitless;
    d.add_entity(line(0.0, 0.0, 10.0, 0.0));
    let r = import::dxf::import(&dxf_bytes(&mut d)).unwrap();
    assert!(r.warnings.iter().any(|w| w.contains("assumed millimeters")));
}

fn i(v: i64) -> Object {
    Object::Integer(v)
}

#[test]
fn pdf_paths_forms_and_skips() {
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let k = 0.5523 * 36.0;
    let ops = vec![
        // white page background — should be skipped
        Operation::new("q", vec![]),
        Operation::new("g", vec![i(1)]),
        Operation::new("re", vec![i(0), i(0), i(612), i(792)]),
        Operation::new("f", vec![]),
        Operation::new("Q", vec![]),
        // 72 pt (1 in) stroked square at (72, 72)
        Operation::new("re", vec![i(72), i(72), i(72), i(72)]),
        Operation::new("S", vec![]),
        // a circle r = 36 pt at (300, 108), as four curves, filled black
        Operation::new("g", vec![i(0)]),
        Operation::new("m", vec![i(336), i(108)]),
        Operation::new("c", vec![i(336), Object::Real((108.0 + k) as f32), Object::Real((300.0 + k) as f32), i(144), i(300), i(144)]),
        Operation::new("c", vec![Object::Real((300.0 - k) as f32), i(144), i(264), Object::Real((108.0 + k) as f32), i(264), i(108)]),
        Operation::new("c", vec![i(264), Object::Real((108.0 - k) as f32), Object::Real((300.0 - k) as f32), i(72), i(300), i(72)]),
        Operation::new("c", vec![Object::Real((300.0 + k) as f32), i(72), i(336), Object::Real((108.0 - k) as f32), i(336), i(108)]),
        Operation::new("h", vec![]),
        Operation::new("f", vec![]),
        // a form XObject drawn under a scaling transform
        Operation::new("q", vec![]),
        Operation::new("cm", vec![i(2), i(0), i(0), i(2), i(0), i(0)]),
        Operation::new("Do", vec![Object::Name(b"F1".to_vec())]),
        Operation::new("Q", vec![]),
        // text — skipped
        Operation::new("BT", vec![]),
        Operation::new("ET", vec![]),
    ];
    let content_id = doc.add_object(Stream::new(dictionary! {}, Content { operations: ops }.encode().unwrap()));
    // form: a 36 pt triangle, translated by its Matrix to (36, 200) → drawn ×2 by the cm above
    let form_ops = vec![
        Operation::new("m", vec![i(0), i(0)]),
        Operation::new("l", vec![i(36), i(0)]),
        Operation::new("l", vec![i(18), i(36)]),
        Operation::new("h", vec![]),
        Operation::new("S", vec![]),
    ];
    let form_id = doc.add_object(Stream::new(
        dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![i(0), i(0), i(36), i(36)], "Matrix" => vec![i(1), i(0), i(0), i(1), i(36), i(200)] },
        Content { operations: form_ops }.encode().unwrap(),
    ));
    let res_id = doc.add_object(dictionary! { "XObject" => dictionary! { "F1" => form_id } });
    let page_id = doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages_id, "Contents" => content_id });
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page_id.into()], "Count" => 1, "Resources" => res_id, "MediaBox" => vec![i(0), i(0), i(612), i(792)] }),
    );
    let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", cat);
    doc.compress();
    let mut buf = Vec::new();
    doc.save_to(&mut buf).unwrap();

    assert_eq!(import::pdf::page_count(&buf).unwrap(), 1);
    let r = import::pdf::import(&buf, 1).unwrap();
    let paths: Vec<&Path> = r.groups.iter().flat_map(|g| g.1.iter()).collect();
    assert_eq!(paths.len(), 3, "square, circle, triangle — no page background: {:?}", paths.iter().map(|p| size(p)).collect::<Vec<_>>());
    let mm = 25.4;
    let sq = paths.iter().find(|p| near(size(p).0, mm, 0.01) && near(size(p).1, mm, 0.01)).expect("1 in square");
    assert!(sq.closed && near(area(sq), mm * mm, 0.01));
    let circle = paths.iter().find(|p| near(size(p).0, mm, 0.05) && p.nodes.is_some()).expect("1 in circle as curves");
    assert!(near(area(circle), std::f64::consts::PI * (mm / 2.0).powi(2), 1.0), "circle area {}", area(circle));
    let tri = paths.iter().find(|p| near(size(p).0, mm, 0.01) && near(size(p).1, mm, 0.01) && near(area(p), mm * mm / 2.0, 0.05)).expect("form triangle scaled ×2 = 72 pt");
    assert!(tri.closed);
    assert!(r.warnings.iter().any(|w| w.contains("white background")), "{:?}", r.warnings);
    assert!(r.warnings.iter().any(|w| w.contains("text")), "{:?}", r.warnings);
}

#[test]
fn pdf_multi_page_selection() {
    // page 1: 1 in square · page 2: text only · page 3: 2 in square
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let page = |doc: &mut Document, ops: Vec<Operation>| {
        let c = doc.add_object(Stream::new(dictionary! {}, Content { operations: ops }.encode().unwrap()));
        doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages_id, "Contents" => c })
    };
    let p1 = page(&mut doc, vec![Operation::new("re", vec![i(72), i(72), i(72), i(72)]), Operation::new("S", vec![])]);
    let p2 = page(&mut doc, vec![Operation::new("BT", vec![]), Operation::new("ET", vec![])]);
    let p3 = page(&mut doc, vec![Operation::new("re", vec![i(72), i(72), i(144), i(144)]), Operation::new("S", vec![])]);
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![p1.into(), p2.into(), p3.into()], "Count" => 3, "MediaBox" => vec![i(0), i(0), i(612), i(792)] }),
    );
    let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", cat);
    let mut buf = Vec::new();
    doc.save_to(&mut buf).unwrap();

    assert_eq!(import::pdf::page_count(&buf).unwrap(), 3);
    let a = import::pdf::import(&buf, 1).unwrap();
    assert!(near(a.width_mm, 25.4, 0.01), "page 1 {}", a.width_mm);
    assert!(a.warnings.iter().any(|w| w.contains("page 1 of 3")), "{:?}", a.warnings);
    let e = import::pdf::import(&buf, 2).unwrap_err();
    assert!(e.contains("No shapes or images"), "{e}");
    let c = import::pdf::import(&buf, 3).unwrap();
    assert!(near(c.width_mm, 50.8, 0.01), "page 3 {}", c.width_mm);
    assert!(import::pdf::import(&buf, 4).unwrap_err().contains("no page 4"));
}

/// Each color comes in as a group of its own, with the color it has in the file (the user, 2026-12-22).
#[test]
fn pdf_colors_are_kept_apart() {
    let r = |v: f64| Object::Real(v as f32);
    let name = |n: &str| Object::Name(n.as_bytes().to_vec());
    let sq = |x: i64| Operation::new("re", vec![i(x), i(0), i(10), i(10)]);
    let op = |o: &str, v: Vec<Object>| Operation::new(o, v);
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let icc = doc.add_object(Stream::new(dictionary! { "N" => 3 }, vec![]));
    // a spot color, as Illustrator writes one: magenta at full tint
    let tint = doc.add_object(dictionary! { "FunctionType" => 2, "Domain" => vec![i(0), i(1)], "N" => 1,
        "C0" => vec![i(0), i(0), i(0), i(0)], "C1" => vec![i(0), i(1), i(0), i(0)] });
    let spaces = dictionary! {
        "CS0" => vec![name("ICCBased"), icc.into()],
        "CS1" => vec![name("Separation"), name("CutContour"), name("DeviceCMYK"), tint.into()],
    };
    let ops = vec![
        op("RG", vec![i(1), i(0), i(0)]), sq(0), op("S", vec![]),
        op("rg", vec![i(0), i(0), i(1)]), sq(20), op("f", vec![]),
        // red again, by another way
        op("cs", vec![name("CS0")]), op("scn", vec![i(1), i(0), i(0)]), sq(40), op("f", vec![]),
        op("CS", vec![name("CS1")]), op("SCN", vec![i(1)]), sq(60), op("S", vec![]),
        // filled and outlined: the fill's color
        op("k", vec![i(1), i(0), i(1), i(0)]), sq(80), op("B", vec![]),
        // a white fill doesn't count
        op("q", vec![]), op("g", vec![i(1)]), sq(100), op("B", vec![]), op("Q", vec![]),
        // back to what was before q
        op("q", vec![]), op("g", vec![r(0.5)]), op("Q", vec![]), sq(120), op("f", vec![]),
    ];
    let c = doc.add_object(Stream::new(dictionary! {}, Content { operations: ops }.encode().unwrap()));
    let page = doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages_id, "Contents" => c, "Resources" => dictionary! { "ColorSpace" => spaces } });
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1, "MediaBox" => vec![i(0), i(0), i(612), i(792)] }));
    let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", cat);
    let mut buf = Vec::new();
    doc.save_to(&mut buf).unwrap();
    let got: Vec<(String, usize)> = import::pdf::import(&buf, 1).unwrap().groups.into_iter().map(|(_, p, c)| (c.unwrap(), p.len())).collect();
    let want = [("#ff0000", 2), ("#0000ff", 1), ("#ff00ff", 2), ("#00ff00", 2)].map(|(c, n)| (c.to_string(), n));
    assert_eq!(got, want);
}

#[test]
fn dxf_colors_are_kept_apart() {
    let mut d = Drawing::new();
    d.header.default_drawing_units = Units::Millimeters;
    d.add_layer(dxf::tables::Layer { name: "ENGRAVE".into(), color: dxf::Color::from_index(5), ..Default::default() });
    let mut add = |x: f64, layer: &str, color: Option<u8>| {
        let mut e = ent(EntityType::Circle(Circle::new(Point::new(x, 0.0, 0.0), 5.0)));
        e.common.layer = layer.into();
        if let Some(c) = color {
            e.common.color = dxf::Color::from_index(c);
        }
        d.add_entity(e);
    };
    add(0.0, "ENGRAVE", None); // its layer's color
    add(20.0, "ENGRAVE", Some(1)); // its own
    add(40.0, "0", None); // the usual black / white
    add(60.0, "0", Some(30)); // orange
    add(80.0, "0", Some(90)); // green
    let mut got: Vec<(String, String)> = import::dxf::import(&dxf_bytes(&mut d)).unwrap().groups.into_iter().map(|(l, _, c)| (l, c.unwrap())).collect();
    got.sort();
    let want = [("0", "#000000"), ("0", "#00ff00"), ("0", "#ff8000"), ("ENGRAVE", "#0000ff"), ("ENGRAVE", "#ff0000")].map(|(a, b)| (a.to_string(), b.to_string()));
    assert_eq!(got, want);
}

// ---- images in a PDF (PiLight#300) ----

/// A one-page PDF of 612 × 792 pt with these objects by name, drawn by `content`.
fn pdf_with(xobjects: Vec<(&str, Stream)>, content: &str, page: lopdf::Dictionary) -> Vec<u8> {
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let mut names = dictionary! {};
    for (n, s) in xobjects {
        let id = doc.add_object(s);
        names.set(n, id);
    }
    let c = doc.add_object(Stream::new(dictionary! {}, content.as_bytes().to_vec()));
    let mut p = dictionary! { "Type" => "Page", "Parent" => pages_id, "Contents" => c, "Resources" => dictionary! { "XObject" => names }, "MediaBox" => vec![i(0), i(0), i(612), i(792)] };
    page.iter().for_each(|(k, v)| p.set(k.clone(), v.clone()));
    let p = doc.add_object(p);
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![p.into()], "Count" => 1 }));
    let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", cat);
    let mut buf = Vec::new();
    doc.save_to(&mut buf).unwrap();
    buf
}
fn pdf_picture(w: i64, h: i64, bits: i64, cs: impl Into<Object>, data: Vec<u8>) -> Stream {
    Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => w, "Height" => h, "BitsPerComponent" => bits, "ColorSpace" => cs.into() }, data)
}
fn with(mut s: Stream, key: &str, v: impl Into<Object>) -> Stream {
    s.dict.set(key, v.into());
    s
}
fn seen(r: &import::Imported, n: usize) -> image::RgbaImage {
    use base64::Engine;
    image::load_from_memory(&base64::engine::general_purpose::STANDARD.decode(&r.pictures[r.images[n].picture].b64).unwrap()).unwrap().to_rgba8()
}
fn px(im: &image::RgbaImage) -> Vec<[u8; 4]> {
    im.pixels().map(|p| p.0).collect()
}
/// the one image of a PDF drawn 72 pt square
fn one(s: Stream) -> image::RgbaImage {
    let r = import::pdf::import(&pdf_with(vec![("A", s)], "q 72 0 0 72 72 72 cm /A Do Q", dictionary! {}), 1).unwrap();
    assert_eq!(r.images.len(), 1, "{:?}", r.warnings);
    seen(&r, 0)
}
const R: [u8; 4] = [255, 0, 0, 255];
const G: [u8; 4] = [0, 255, 0, 255];
const B: [u8; 4] = [0, 0, 255, 255];
const W: [u8; 4] = [255; 4];
const K: [u8; 4] = [0, 0, 0, 255];
/// red, green / blue, white
const FOUR: [u8; 12] = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255];

#[test]
fn pdf_images_land_where_the_page_has_them() {
    // a 1 in square at (72, 72), and an image 2 × 1 in with its lower left corner at (144, 144)
    let pic = || pdf_picture(2, 2, 8, "DeviceRGB", FOUR.to_vec());
    let r = import::pdf::import(&pdf_with(vec![("A", pic())], "72 72 72 72 re S q 144 0 0 72 144 144 cm /A Do Q", dictionary! {}), 1).unwrap();
    assert!(near(r.width_mm, 76.2, 0.01) && near(r.height_mm, 50.8, 0.01), "{} × {}", r.width_mm, r.height_mm);
    assert_eq!((r.groups.len(), r.images.len(), r.pictures.len()), (1, 1, 1));
    assert!(r.warnings.is_empty(), "{:?}", r.warnings);
    let m = r.images[0].m;
    for (v, want) in [(m.a, 50.8), (m.b, 0.0), (m.c, 0.0), (m.d, 25.4), (m.e, 25.4), (m.f, 0.0)] {
        assert!(near(v, want, 0.01), "{m:?}");
    }
    assert!(r.images[0].clip.is_empty());
    assert_eq!(px(&seen(&r, 0)), [R, G, B, W], "top row first");

    // alone on a page, turned a quarter to the left, and the same one again
    let r = import::pdf::import(&pdf_with(vec![("A", pic())], "q 0 72 -72 0 172 100 cm /A Do Q q 72 0 0 72 172 100 cm /A Do Q", dictionary! {}), 1).unwrap();
    assert_eq!((r.groups.len(), r.images.len(), r.pictures.len()), (0, 2, 1));
    let m = r.images[0].m;
    // its top edge runs up the left side
    assert!(near(m.a, 0.0, 0.01) && near(m.b, -25.4, 0.01) && near(m.c, 25.4, 0.01) && near(m.e, 0.0, 0.01) && near(m.f, 25.4, 0.01), "{m:?}");

    // a page that's shown turned to the right: the image's top edge runs down the right side
    let r = import::pdf::import(&pdf_with(vec![("A", pic())], "q 72 0 0 144 100 100 cm /A Do Q", dictionary! { "Rotate" => 90 }), 1).unwrap();
    assert!(near(r.width_mm, 50.8, 0.01) && near(r.height_mm, 25.4, 0.01));
    let m = r.images[0].m;
    assert!(near(m.b, 25.4, 0.01) && near(m.c, -50.8, 0.01) && near(m.e, 50.8, 0.01) && near(m.f, 0.0, 0.01), "{m:?}");

    // small for a preview
    let big = pdf_picture(900, 300, 8, "DeviceGray", vec![128; 900 * 300]);
    let r = import::pdf::import_sized(&pdf_with(vec![("A", big)], "q 72 0 0 72 0 0 cm /A Do Q", dictionary! {}), 1, Some(90)).unwrap();
    assert_eq!(seen(&r, 0).dimensions(), (90, 30));
}

#[test]
fn pdf_images_are_cropped_as_on_the_page() {
    let pic = || pdf_picture(2, 2, 8, "DeviceRGB", FOUR.to_vec());
    let go = |c: &str| import::pdf::import(&pdf_with(vec![("A", pic())], c, dictionary! {}), 1);
    // the left half shows
    let r = go("q 72 72 36 72 re W n 72 0 0 72 72 72 cm /A Do Q").unwrap();
    assert!(near(r.width_mm, 12.7, 0.01) && near(r.height_mm, 25.4, 0.01), "{} × {}", r.width_mm, r.height_mm);
    assert_eq!(r.images[0].clip.len(), 1);
    assert!(near(area(&r.images[0].clip[0]), 12.7 * 25.4, 0.1));
    assert!(near(r.images[0].m.a, 25.4, 0.01) && near(r.images[0].m.e, 0.0, 0.01));
    // a clip wholly round it is none, and one that's over after Q doesn't count
    let r = go("q 0 0 10 10 re W n Q q 50 50 200 200 re W n 72 0 0 72 72 72 cm /A Do Q").unwrap();
    assert!(r.images[0].clip.is_empty());
    // outside its clip, or off the page: nothing there
    assert!(go("q 0 0 10 10 re W n 72 0 0 72 72 72 cm /A Do Q").is_err());
    assert!(go("q 72 0 0 72 900 72 cm /A Do Q").is_err());
    // half over the page's edge
    let r = go("q 72 0 0 72 -36 72 cm /A Do Q").unwrap();
    assert!(near(r.width_mm, 12.7, 0.01));
}

#[test]
fn pdf_images_in_every_usual_kind() {
    assert_eq!(px(&one(pdf_picture(4, 1, 2, "DeviceGray", vec![0b00_01_10_11]))), [K, [85, 85, 85, 255], [170, 170, 170, 255], W]);
    // rows start on a byte of their own
    assert_eq!(px(&one(pdf_picture(3, 2, 1, "DeviceGray", vec![0b101_00000, 0b010_00000]))), [W, K, W, K, W, K]);
    assert_eq!(px(&one(with(pdf_picture(2, 1, 1, "DeviceGray", vec![0b10_000000]), "Decode", vec![i(1), i(0)]))), [K, W], "back to front");
    assert_eq!(px(&one(pdf_picture(2, 1, 16, "DeviceGray", vec![255, 255, 0, 9]))), [W, K]);
    let cmyk = px(&one(pdf_picture(2, 1, 8, "DeviceCMYK", vec![0, 0, 0, 0, 0, 0, 0, 255])));
    assert_eq!(cmyk, [W, K]);
    assert_eq!(px(&one(pdf_picture(1, 1, 8, "DeviceCMYK", vec![0, 255, 255, 0]))), [[237, 28, 36, 255]], "the red of a press");
    let table = Object::Array(vec!["Indexed".into(), "DeviceRGB".into(), i(3), Object::String(FOUR.to_vec(), lopdf::StringFormat::Hexadecimal)]);
    assert_eq!(px(&one(pdf_picture(4, 1, 4, table, vec![0x32, 0x10]))), [W, B, G, R]);

    // packed, with the row before taken off each (PNG's own way)
    let mut packed = pdf_picture(2, 2, 8, "DeviceRGB", vec![]);
    packed.dict.set("Filter", "FlateDecode");
    packed.dict.set("DecodeParms", dictionary! { "Predictor" => 15, "Colors" => 3, "Columns" => 2 });
    let mut rows = vec![0u8];
    rows.extend(&FOUR[..6]);
    rows.push(2);
    rows.extend(FOUR[6..].iter().zip(&FOUR[..6]).map(|(a, b)| a.wrapping_sub(*b)));
    packed.set_content(miniz_oxide::deflate::compress_to_vec_zlib(&rows, 6));
    assert_eq!(px(&one(packed)), [R, G, B, W]);

    // one color see-through
    assert_eq!(px(&one(with(pdf_picture(2, 2, 8, "DeviceRGB", FOUR.to_vec()), "Mask", vec![i(250), i(255), i(250), i(255), i(250), i(255)])))[3][3], 0);

    // cut short: kept if there's something of it
    assert_eq!(px(&one(pdf_picture(2, 2, 8, "DeviceRGB", FOUR[..9].to_vec()))), [R, G, B, W]);
}

#[test]
fn pdf_image_masks() {
    // a stencil, painted red: 0 is where the paint goes
    let stencil = || Stream::new(dictionary! { "Subtype" => "Image", "Width" => 2, "Height" => 1, "ImageMask" => true }, vec![0b01_000000]);
    let r = import::pdf::import(&pdf_with(vec![("A", stencil())], "1 0 0 rg q 72 0 0 72 0 0 cm /A Do Q 0 0 1 rg q 72 0 0 72 0 0 cm /A Do Q", dictionary! {}), 1).unwrap();
    assert_eq!(r.pictures.len(), 2, "one for each color");
    assert_eq!((px(&seen(&r, 0))[0], px(&seen(&r, 0))[1][3]), (R, 0));
    assert_eq!(px(&seen(&r, 1))[0], B);
    assert_eq!(px(&one(with(stencil(), "Decode", vec![i(1), i(0)])))[0][3], 0);

    // how solid it is, as an image of its own (finer than the image, or coarser)
    let soft = |mw: i64, mh: i64, m: Vec<u8>| {
        let mut doc = Document::load_mem(&pdf_with(vec![("A", pdf_picture(2, 2, 8, "DeviceRGB", FOUR.to_vec())), ("M", pdf_picture(mw, mh, 8, "DeviceGray", m))], "q 72 0 0 72 0 0 cm /A Do Q", dictionary! {})).unwrap();
        let id = |doc: &Document, rgb: bool| *doc.objects.iter().find(|(_, o)| o.as_stream().is_ok_and(|s| s.dict.get(b"ColorSpace").is_ok_and(|c| (c.as_name().unwrap() == b"DeviceRGB") == rgb))).unwrap().0;
        let (a, m) = (id(&doc, true), id(&doc, false));
        doc.get_object_mut(a).unwrap().as_stream_mut().unwrap().dict.set("SMask", m);
        let mut buf = vec![];
        doc.save_to(&mut buf).unwrap();
        seen(&import::pdf::import(&buf, 1).unwrap(), 0)
    };
    assert_eq!(px(&soft(2, 2, vec![0, 255, 128, 255])).iter().map(|p| p[3]).collect::<Vec<_>>(), [0, 255, 128, 255]);
    assert_eq!(soft(4, 4, vec![100; 16]).dimensions(), (4, 4));
    assert_eq!(soft(1, 1, vec![100]).dimensions(), (2, 2));
}

#[test]
fn pdf_images_inside_the_page_text() {
    let go = |c: &str| import::pdf::import(&pdf_with(vec![], c, dictionary! {}), 1).unwrap();
    let r = go("q 72 0 0 72 0 0 cm BI /W 2 /H 1 /BPC 8 /CS /G ID \u{1}\u{7f} EI Q");
    assert_eq!(px(&seen(&r, 0)), [[1, 1, 1, 255], [127, 127, 127, 255]]);
    let r = go("q 72 0 0 72 0 0 cm BI /W 2 /H 1 /IM true /D [1 0] ID @ EI Q");
    assert_eq!(px(&seen(&r, 0)).iter().map(|p| p[3]).collect::<Vec<_>>(), [0, 255]);
}

#[test]
fn pdf_jpegs_stay_as_they_are() {
    let mut jpg = vec![];
    image::RgbImage::from_fn(16, 8, |x, _| image::Rgb(if x < 8 { [255, 0, 0] } else { [255; 3] })).write_to(&mut std::io::Cursor::new(&mut jpg), image::ImageFormat::Jpeg).unwrap();
    let pic = || with(pdf_picture(16, 8, 8, "DeviceRGB", jpg.clone()), "Filter", "DCTDecode");
    let r = import::pdf::import(&pdf_with(vec![("A", pic())], "q 72 0 0 72 0 0 cm /A Do Q", dictionary! {}), 1).unwrap();
    assert_eq!(r.pictures[0].mime, "image/jpeg");
    use base64::Engine;
    assert_eq!(base64::engine::general_purpose::STANDARD.decode(&r.pictures[0].b64).unwrap(), jpg);
    // back to front: as a PNG
    let p = one(with(pic(), "Decode", vec![i(1), i(0), i(1), i(0), i(1), i(0)]));
    assert!(p.get_pixel(1, 1).0[0] < 8 && p.get_pixel(1, 1).0[1] > 247 && p.get_pixel(14, 1).0[1] < 8, "{:?}", p.get_pixel(1, 1));
    // packed once more on top
    let z = with(pdf_picture(16, 8, 8, "DeviceRGB", miniz_oxide::deflate::compress_to_vec_zlib(&jpg, 6)), "Filter", vec!["FlateDecode".into(), "DCTDecode".into()]);
    assert!(one(z).get_pixel(1, 1).0[0] > 247);
}

#[test]
fn pdf_scans() {
    // 40 × 20, black with a white frame of 4, packed the way fax machines do it
    let dark = |x: u16, y: u16| (4..36).contains(&x) && (4..16).contains(&y);
    let mut e = fax::encoder::Encoder::new(fax::VecWriter::new());
    for y in 0..20 {
        e.encode_line((0..40).map(|x| if dark(x, y) { fax::Color::Black } else { fax::Color::White }), 40).unwrap();
    }
    let data = e.finish().unwrap().finish();
    for black_is_1 in [false, true] {
        let mut s = with(pdf_picture(40, 20, 1, "DeviceGray", data.clone()), "Filter", "CCITTFaxDecode");
        s.dict.set("DecodeParms", dictionary! { "K" => -1, "Columns" => 40, "Rows" => 20, "BlackIs1" => black_is_1 });
        let p = one(s);
        for (x, y, c) in p.enumerate_pixels() {
            assert_eq!(c.0 == K, dark(x as u16, y as u16) != black_is_1, "{x}, {y}");
        }
    }
}

#[test]
fn pdf_images_it_cant_read_are_named() {
    let odd = || with(pdf_picture(16, 8, 8, "DeviceRGB", vec![1; 50]), "Filter", "JPXDecode");
    let r = import::pdf::import(&pdf_with(vec![("A", odd())], "72 72 72 72 re S q 72 0 0 72 0 0 cm /A Do Q", dictionary! {}), 1).unwrap();
    assert!(r.images.is_empty() && r.warnings.iter().any(|w| w.contains("1 image(s) of a kind")), "{:?}", r.warnings);
    let e = import::pdf::import(&pdf_with(vec![("A", odd())], "q 72 0 0 72 0 0 cm /A Do Q", dictionary! {}), 1).unwrap_err();
    assert!(e.contains("image(s) of a kind"), "{e}");
    // nonsense in place of sizes
    for s in [pdf_picture(0, 5, 8, "DeviceGray", vec![]), pdf_picture(-4, 5, 8, "DeviceGray", vec![0; 20]), pdf_picture(9_000_000, 9_000_000, 8, "DeviceRGB", vec![0; 20]), pdf_picture(2, 2, 7, "DeviceGray", vec![0; 20])] {
        assert!(import::pdf::import(&pdf_with(vec![("A", s)], "q 72 0 0 72 0 0 cm /A Do Q", dictionary! {}), 1).is_err());
    }
}
