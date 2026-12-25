//! Blade cutter jobs: the pivot swings round each sharp corner so the trailing tip cuts it square, holes are cut before
//! the shapes round them, and the file is HPGL or G-code.
use pilight_core::blade::{swivel, BladeCut, BladeFormat, BladeMachine};
use pilight_core::machine::{presets, LaserKind, Machine, Origin};
use pilight_core::model::{Doc, Item, Layer, Path, Pt, VectorItem};
use pilight_core::raster::ImageStore;
use pilight_core::{generate, Output};

fn cutter(format: BladeFormat) -> Machine {
    Machine { kind: LaserKind::Blade, bed_w: 600.0, bed_h: 1000.0, origin: Origin::FrontLeft, blade: BladeMachine { format, ..Default::default() }, ..presets().remove(0) }
}
fn layer(c: BladeCut) -> Layer {
    Layer { id: "a".into(), speed: 50.0, cut: true, blade: c, ..Default::default() }
}
fn rect(x: f64, y: f64, w: f64, h: f64) -> Path {
    Path::new(vec![Pt::new(x, y), Pt::new(x + w, y), Pt::new(x + w, y + h), Pt::new(x, y + h)], true)
}
fn doc(l: Layer, paths: Vec<Path>) -> Doc {
    let v = VectorItem { layer_id: l.id.clone(), paths, ..serde_json::from_value(serde_json::json!({"id":"v","layerId":"a","paths":[]})).unwrap() };
    Doc { layers: vec![l], items: vec![Item::Vector(v)], ..Default::default() }
}
fn run(d: &Doc, m: &Machine) -> Output {
    generate(d, m, &ImageStore::default()).unwrap()
}
/// Each cut of an HPGL file, in mm: from where the blade went down (the PU before it) along its PD points.
fn hpgl_cuts(g: &str) -> Vec<Vec<(f64, f64)>> {
    let pts = |c: &str| -> Vec<(f64, f64)> {
        let n: Vec<f64> = c.split(',').map(|v| v.parse::<f64>().unwrap() / 40.0).collect();
        n.chunks(2).map(|p| (p[0], p[1])).collect()
    };
    let mut at = vec![];
    let mut cuts = vec![];
    for c in g.split(';') {
        if let Some(c) = c.strip_prefix("PU").filter(|c| !c.is_empty()) {
            at = pts(c);
        } else if let Some(c) = c.strip_prefix("PD") {
            cuts.push(at.iter().copied().chain(pts(c)).collect());
        }
    }
    cuts
}

#[test]
fn a_square_corner_gets_an_arc_round_it() {
    let pts = [Pt::new(0.0, 0.0), Pt::new(10.0, 0.0), Pt::new(10.0, 10.0)];
    let s = swivel(&pts, 0.5, 10f64.to_radians());
    // the pivot runs 0.5 mm past the corner, swings round it at 0.5 mm, and goes on 0.5 mm ahead of the tip
    assert!(s[0].dist(Pt::new(0.5, 0.0)) < 1e-9);
    assert!(s.iter().any(|p| p.dist(Pt::new(10.5, 0.0)) < 1e-9));
    assert!(s.last().unwrap().dist(Pt::new(10.0, 10.5)) < 1e-9);
    let round: Vec<&Pt> = s.iter().filter(|p| p.y > 0.0 && p.x > 10.0).collect();
    assert!(round.len() >= 5, "{s:?}");
    assert!(round.iter().all(|p| (p.dist(Pt::new(10.0, 0.0)) - 0.5).abs() < 1e-9));
}

#[test]
fn a_gentle_turn_has_no_arc() {
    let pts = [Pt::new(0.0, 0.0), Pt::new(10.0, 0.0), Pt::new(20.0, 0.5)];
    assert_eq!(swivel(&pts, 0.5, 10f64.to_radians()).len(), 4);
    // a fixed knife: just the line
    assert_eq!(swivel(&pts, 0.0, 0.1).len(), 3);
}

#[test]
fn hpgl_with_the_hole_first_and_an_overcut() {
    let m = cutter(BladeFormat::Hpgl);
    let c = BladeCut { offset: 0.0, overcut: 2.0, ..Default::default() };
    let o = run(&doc(layer(c), vec![rect(10.0, 10.0, 50.0, 40.0), rect(25.0, 20.0, 10.0, 10.0)]), &m);
    let g = &o.gcode;
    assert!(g.starts_with("IN;PA;SP1;VS5;"), "{g}");
    assert!(g.trim_end().ends_with("PU;SP0;"));
    let cuts = hpgl_cuts(g);
    assert_eq!(cuts.len(), 2, "{g}");
    // the small square, then the big one; each goes round and 2 mm on
    let len = |c: &[(f64, f64)]| c.windows(2).map(|w| (w[1].0 - w[0].0).hypot(w[1].1 - w[0].1)).sum::<f64>();
    let (w0, w1) = (cuts[0].iter().map(|p| p.0).fold(f64::MIN, f64::max) - cuts[0].iter().map(|p| p.0).fold(f64::MAX, f64::min), 0.0);
    assert!((w0 - 10.0).abs() < 0.05 && w1 == 0.0);
    assert!((len(&cuts[0]) - 42.0).abs() < 0.1, "{}", len(&cuts[0]));
    assert!((len(&cuts[1]) - 182.0).abs() < 0.1, "{}", len(&cuts[1]));
}

#[test]
fn a_weeding_box_is_cut_last() {
    let m = cutter(BladeFormat::Hpgl);
    let c = BladeCut { offset: 0.0, overcut: 0.0, weed_box: true, weed_margin: 5.0, ..Default::default() };
    let o = run(&doc(layer(c), vec![rect(10.0, 10.0, 20.0, 20.0), rect(50.0, 10.0, 20.0, 20.0)]), &m);
    let cuts = hpgl_cuts(&o.gcode);
    assert_eq!(cuts.len(), 3);
    let xs: Vec<f64> = cuts[2].iter().map(|p| p.0).collect();
    assert!((xs.iter().cloned().fold(f64::MAX, f64::min) - 5.0).abs() < 0.05);
    assert!((xs.iter().cloned().fold(f64::MIN, f64::max) - 75.0).abs() < 0.05);
}

#[test]
fn gcode_with_z_or_a_servo() {
    let mut m = cutter(BladeFormat::Gcode);
    m.blade.line_up = false;
    let d = doc(layer(BladeCut::default()), vec![rect(10.0, 10.0, 20.0, 20.0)]);
    let g = run(&d, &m).gcode;
    assert!(g.starts_with(pilight_core::blade::MARK));
    assert_eq!(g.matches("G1 Z0 F300").count(), 1, "{g}");
    assert!(g.contains("G0 Z3\nG0 X"));
    m.blade.down_cmd = "m3 s90".into();
    m.blade.up_cmd = "M5".into();
    let g = run(&d, &m).gcode;
    assert_eq!(g.matches("M3 S90").count(), 1);
    assert!(!g.contains("Z"), "{g}");
    m.blade.up_cmd.clear();
    assert!(generate(&d, &m, &ImageStore::default()).is_err());
}

#[test]
fn only_lines() {
    let m = cutter(BladeFormat::Hpgl);
    let mut l = layer(BladeCut::default());
    l.mode = pilight_core::model::LayerMode::Fill;
    assert!(generate(&doc(l, vec![rect(10.0, 10.0, 20.0, 20.0)]), &m, &ImageStore::default()).is_err());
}

/// The blade behind the pivot, as it's dragged along `path` (tip, pivot): it always trails towards the pivot.
fn drag(tip: &mut Pt, path: &[(f64, f64)], r: f64, mut each: impl FnMut(Pt)) {
    for w in path.windows(2) {
        let n = ((w[1].0 - w[0].0).hypot(w[1].1 - w[0].1) / 0.01).ceil().max(1.0) as usize;
        for k in 1..=n {
            let f = k as f64 / n as f64;
            let p = Pt::new(w[0].0 + (w[1].0 - w[0].0) * f, w[0].1 + (w[1].1 - w[0].1) * f);
            let l = tip.dist(p);
            *tip = Pt::new(p.x + (tip.x - p.x) * r / l, p.y + (tip.y - p.y) * r / l);
            each(*tip);
        }
    }
}

#[test]
fn the_blade_points_along_every_cut_before_it_starts() {
    let r = 6.0;
    let c = BladeCut { offset: r, overcut: 0.0, ..Default::default() };
    let squares = [rect(150.0, 150.0, 60.0, 60.0), rect(300.0, 200.0, 50.0, 50.0), Path::new(vec![Pt::new(420.0, 150.0), Pt::new(400.0, 260.0)], false)];
    let mut m = cutter(BladeFormat::Hpgl);
    // how far the tip gets from the lines it should cut, the blade pointing any way to begin with
    let worst = |m: &Machine, turned: f64| {
        let cuts = hpgl_cuts(&run(&doc(layer(c), squares.to_vec()), m).gcode);
        let mut behind = (r * turned.cos(), r * turned.sin());
        let mut far = 0.0f64;
        let on = cuts.len() - squares.len(); // the cut beside the design isn't one of them
        for (i, cut) in cuts.iter().enumerate() {
            let mut tip = Pt::new(cut[0].0 + behind.0, cut[0].1 + behind.1);
            drag(&mut tip, cut, r, |t| {
                if i < on {
                    return;
                }
                let t = Pt::new(t.x, 1000.0 - t.y);
                let d = squares.iter().flat_map(|p| (0..if p.closed { p.pts.len() } else { 1 }).map(|k| to_line(t, p.pts[k], p.pts[(k + 1) % p.pts.len()]))).fold(f64::MAX, f64::min);
                far = far.max(d);
            });
            let end = cut[cut.len() - 1];
            behind = (tip.x - end.0, tip.y - end.1);
        }
        (on, far)
    };
    for turned in [0.1, 1.0, 2.5, 4.0, 5.5] {
        let (first, far) = worst(&m, turned);
        assert!(first == 1 && far < 0.15, "{turned}: {far}");
    }
    m.blade.line_up = false;
    let (first, far) = worst(&m, 0.1);
    assert!(first == 0 && far > 1.0, "{far}");
}
fn to_line(p: Pt, a: Pt, b: Pt) -> f64 {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let f = (((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
    p.dist(Pt::new(a.x + dx * f, a.y + dy * f))
}

#[test]
fn lining_up_stays_beside_the_design_and_on_the_work_area() {
    let c = BladeCut { offset: 0.25, ..Default::default() };
    let mut m = cutter(BladeFormat::Hpgl);
    let d = doc(layer(c), vec![rect(0.0, 0.0, 40.0, 30.0)]);
    let o = run(&d, &m);
    let cuts = hpgl_cuts(&o.gcode);
    assert_eq!(cuts.len(), 2);
    assert!(cuts[0].iter().all(|&(x, y)| (0.0..=600.0).contains(&x) && (0.0..=1000.0).contains(&y) && (x > 40.5 || 1000.0 - y > 30.5)), "{:?}", cuts[0]);
    assert!(!o.warnings.iter().any(|w| w.contains("line the blade up")));
    // a design that fills the work area leaves no room for it
    m.bed_w = 41.0;
    m.bed_h = 31.0;
    let o = run(&doc(layer(c), vec![rect(0.5, 0.5, 40.0, 30.0)]), &m);
    assert_eq!(hpgl_cuts(&o.gcode).len(), 1);
    assert!(o.warnings.iter().any(|w| w.contains("line the blade up")), "{:?}", o.warnings);
}

#[test]
fn the_blade_lifts_a_little_at_corners() {
    let mut m = cutter(BladeFormat::Gcode);
    m.blade = BladeMachine { z_down: -5.0, z_up: 3.0, corner_lift: 4.5, line_up: false, ..m.blade };
    let d = doc(layer(BladeCut { offset: 5.5, overcut: 0.0, ..Default::default() }), vec![rect(50.0, 50.0, 80.0, 80.0)]);
    let g = run(&d, &m).gcode;
    // down once, then up and down again at the three corners it goes round
    assert_eq!(g.matches("G0 Z-0.5\n").count(), 3, "{g}");
    assert_eq!(g.matches("G1 Z-5 F300\n").count(), 4, "{g}");
    // every move at the lifted height keeps its distance from the corner; every move after a plunge says its speed
    let lines: Vec<&str> = g.lines().collect();
    lines.windows(2).filter(|w| w[0].contains("Z-")).for_each(|w| assert!(w[1].contains(" F3000"), "{w:?}"));
    // a second cut lands lifted, swings, and only then goes down
    let two = run(&doc(layer(BladeCut { offset: 5.5, overcut: 0.0, ..Default::default() }), vec![rect(50.0, 50.0, 80.0, 80.0), rect(200.0, 50.0, 80.0, 80.0)]), &m).gcode;
    assert_eq!(two.matches("G1 Z-0.5 F300\n").count(), 1, "{two}");
    m.blade.corner_lift = 0.0;
    assert_eq!(run(&d, &m).gcode.matches("G0 Z-").count(), 0);
    m.blade.corner_lift = 9.0;
    assert!(generate(&d, &m, &ImageStore::default()).is_err());
}

#[test]
fn hpgl_with_y_first_and_its_own_start_and_end() {
    let mut m = cutter(BladeFormat::Hpgl);
    let d = doc(layer(BladeCut { offset: 0.0, ..Default::default() }), vec![rect(10.0, 900.0, 50.0, 40.0)]);
    let plain = hpgl_cuts(&run(&d, &m).gcode);
    m.blade.swap_xy = true;
    m.blade.hpgl_start = "IN;\nPA".into();
    m.blade.hpgl_end = "!PG;".into();
    let g = run(&d, &m).gcode;
    assert!(g.starts_with("IN; PA;VS5;") && g.ends_with("PU;!PG;\n"), "{g}");
    let swapped: Vec<Vec<(f64, f64)>> = hpgl_cuts(&g).into_iter().map(|c| c.into_iter().map(|(a, b)| (b, a)).collect()).collect();
    assert_eq!(plain, swapped);
}
