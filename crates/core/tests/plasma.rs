//! Plasma jobs: the torch is only ever on between a pierce and the end of that cut, and each cut is on its scrap side.
use pilight_core::machine::{presets, LaserKind, Machine, Origin};
use pilight_core::model::{Doc, Item, Layer, Path, Pt, VectorItem};
use pilight_core::plasma::{is_job, LeadShape, PlasmaCut, PlasmaMachine, RunsOn, Side, MARK};
use pilight_core::raster::ImageStore;
use pilight_core::{generate, Output};

fn cutter() -> Machine {
    Machine { kind: LaserKind::Plasma, bed_w: 740.0, bed_h: 830.0, origin: Origin::FrontLeft, arc_fitting: false, plasma: PlasmaMachine { safe_z: 8.0, plunge_feed: 60.0, ..Default::default() }, ..presets().remove(0) }
}
fn layer(side: Side) -> Layer {
    Layer { id: "a".into(), speed: 10.0, cut: true, plasma: Some(PlasmaCut { kerf: 2.0, side, pierce_height: 1.0, pierce_delay: 1.0, cut_height: 0.1, lead_in: 2.0, overcut: 0.0, ..Default::default() }), ..Default::default() }
}
fn rect(x: f64, y: f64, w: f64, h: f64) -> Path {
    Path::new(vec![Pt::new(x, y), Pt::new(x + w, y), Pt::new(x + w, y + h), Pt::new(x, y + h)], true)
}
fn doc(l: Layer, paths: Vec<Path>) -> Doc {
    let v = VectorItem { id: "v".into(), layer_id: l.id.clone(), paths, ..serde_json::from_value(serde_json::json!({"id":"v","layerId":"a","paths":[]})).unwrap() };
    Doc { layers: vec![l], items: vec![Item::Vector(v)], ..Default::default() }
}
fn run(d: &Doc, m: &Machine) -> Output {
    generate(d, m, &ImageStore::default()).unwrap()
}

/// Runs the G-code as GRBL would and returns each cut's points, checking what the torch may do on the way.
fn torch(g: &str, safe: f64) -> Vec<Vec<(f64, f64)>> {
    let (mut on, mut z, mut xy) = (false, f64::NAN, (0.0, 0.0));
    let mut cuts: Vec<Vec<(f64, f64)>> = vec![];
    for line in g.lines().map(|l| l.split(';').next().unwrap().trim()).filter(|l| !l.is_empty()) {
        let w: Vec<(char, f64)> = line.split_whitespace().map(|t| (t.chars().next().unwrap(), t[1..].parse().unwrap())).collect();
        let get = |c: char| w.iter().find(|x| x.0 == c).map(|x| x.1);
        match (w[0].0, w[0].1) {
            ('M', v) if v == 3.0 => {
                assert!(!on, "the torch is switched on twice");
                assert!(z < safe, "it pierces from the travel height");
                on = true;
                cuts.push(vec![xy]);
            }
            ('M', v) if v == 5.0 => on = false,
            ('M', _) => assert!(!on, "the program ends with the torch on"),
            ('G', v) if v == 0.0 => {
                assert!(!on, "a fast move with the torch on: {line}");
                if get('X').is_some() || get('Y').is_some() {
                    assert!(z >= safe, "travels at Z{z}");
                    xy = (get('X').unwrap(), get('Y').unwrap());
                }
                z = get('Z').unwrap_or(z);
            }
            ('G', v) if v == 1.0 => {
                assert!(on, "cuts with the torch off: {line}");
                z = get('Z').unwrap_or(z);
                if let (Some(x), Some(y)) = (get('X'), get('Y')) {
                    assert!(z < 1.0, "cuts before it's down");
                    xy = (x, y);
                    cuts.last_mut().unwrap().push(xy);
                }
            }
            // an arc, as short lines along it
            ('G', v) if v == 2.0 || v == 3.0 => {
                assert!(on && z < 1.0, "an arc with the torch off or up: {line}");
                let (x, y) = (get('X').unwrap(), get('Y').unwrap());
                let (cx, cy) = (xy.0 + get('I').unwrap(), xy.1 + get('J').unwrap());
                let (r, r1) = ((xy.0 - cx).hypot(xy.1 - cy), (x - cx).hypot(y - cy));
                assert!((r - r1).abs() < 0.05, "the arc doesn't end on its circle: {line}");
                let from = (xy.1 - cy).atan2(xy.0 - cx);
                let turn = std::f64::consts::TAU;
                let mut by = (y - cy).atan2(x - cx) - from;
                if v == 3.0 && by <= 0.0 { by += turn }
                if v == 2.0 && by >= 0.0 { by -= turn }
                for i in 1..=32 {
                    let a = from + by * i as f64 / 32.0;
                    cuts.last_mut().unwrap().push((cx + r * a.cos(), cy + r * a.sin()));
                }
                xy = (x, y);
            }
            ('G', v) if v == 38.2 => assert!(!on),
            _ => {}
        }
    }
    assert!(!on);
    cuts
}
fn size(c: &[(f64, f64)]) -> (f64, f64) {
    let f = |g: fn(&(f64, f64)) -> f64| c.iter().map(g).fold(f64::MIN, f64::max) - c.iter().map(g).fold(f64::MAX, f64::min);
    (f(|p| p.0), f(|p| p.1))
}
fn clockwise(c: &[(f64, f64)]) -> bool {
    c.windows(2).map(|w| w[0].0 * w[1].1 - w[1].0 * w[0].1).sum::<f64>() < 0.0
}

#[test]
fn a_plate_with_a_hole() {
    let m = cutter();
    let o = run(&doc(layer(Side::Auto), vec![rect(100.0, 100.0, 60.0, 40.0), rect(120.0, 110.0, 20.0, 20.0)]), &m);
    assert!(o.gcode.starts_with(MARK));
    let cuts = torch(&o.gcode, 8.0);
    assert_eq!(cuts.len(), 2);
    // the hole first and smaller, the outline bigger, without their lead-ins
    let near = |a: (f64, f64), b: (f64, f64)| assert!((a.0 - b.0).abs() < 0.02 && (a.1 - b.1).abs() < 0.02, "{a:?} {b:?}");
    near(size(&cuts[0][1..]), (18.0, 18.0));
    near(size(&cuts[1][1..]), (62.0, 42.0));
    // pierced in the scrap: inside the hole, outside the plate (Y up: the plate is at 690 to 730)
    let (hx, hy) = cuts[0][0];
    assert!(hx > 122.5 && hx < 137.5 && hy > 702.5 && hy < 717.5, "{hx} {hy}");
    let (px, py) = cuts[1][0];
    assert!(!(98.0..162.0).contains(&px) || !(688.0..732.0).contains(&py), "{px} {py}");
    // the good edge on the part
    assert!(!clockwise(&cuts[0][1..]) && clockwise(&cuts[1][1..]));
    assert!(o.warnings.is_empty(), "{:?}", o.warnings);
    // two pierces: a second each and 0.9 mm at 60 mm/min
    assert!(o.stats.time_s > 2.0 * 1.9);
}

#[test]
fn the_side_asked_for() {
    for (side, want) in [(Side::Outside, 42.0), (Side::Inside, 38.0), (Side::On, 40.0)] {
        let cuts = torch(&run(&doc(layer(side), vec![rect(50.0, 50.0, 40.0, 40.0)]), &cutter()).gcode, 8.0);
        let s = size(&cuts[0][1..]);
        assert!((s.0 - want).abs() < 0.02 && (s.1 - want).abs() < 0.02, "{side:?} {s:?}");
    }
}

#[test]
fn a_part_in_a_notch_is_not_a_hole() {
    // a small square in the open corner of an L: inside its box, not inside it
    let l = Path::new([(0.0, 0.0), (60.0, 0.0), (60.0, 10.0), (10.0, 10.0), (10.0, 60.0), (0.0, 60.0)].map(|(x, y)| Pt::new(x + 50.0, y + 50.0)).to_vec(), true);
    let cuts = torch(&run(&doc(layer(Side::Auto), vec![l, rect(85.0, 85.0, 20.0, 20.0)]), &cutter()).gcode, 8.0);
    assert!(cuts.iter().any(|c| (size(&c[1..]).0 - 22.0).abs() < 0.02));
}

#[test]
fn a_small_hole_gets_a_shorter_lead_in() {
    let ring: Vec<Pt> = (0..48).map(|i| { let a = i as f64 / 48.0 * std::f64::consts::TAU; Pt::new(100.0 + 2.5 * a.cos(), 100.0 + 2.5 * a.sin()) }).collect();
    let o = run(&doc(layer(Side::Auto), vec![rect(50.0, 50.0, 100.0, 100.0), Path::new(ring, true)]), &cutter());
    let (x, y) = torch(&o.gcode, 8.0)[0][0];
    assert!((x - 100.0).hypot(y - 730.0) < 1.0, "{x} {y}");
    assert!(o.warnings.iter().any(|w| w.contains("shorter lead-in")), "{:?}", o.warnings);
}

#[test]
fn cuts_that_meet_are_pierced_one_by_one() {
    let open = |a: (f64, f64), b: (f64, f64)| Path::new(vec![Pt::new(a.0, a.1), Pt::new(b.0, b.1)], false);
    let mut d = doc(layer(Side::On), vec![open((10.0, 10.0), (50.0, 10.0))]);
    let mut second = doc(Layer { id: "b".into(), ..layer(Side::On) }, vec![open((50.0, 10.0), (50.0, 60.0))]);
    d.layers.append(&mut second.layers);
    d.items.append(&mut second.items);
    assert_eq!(torch(&run(&d, &cutter()).gcode, 8.0).len(), 2);
}

#[test]
fn with_a_probe() {
    let mut m = cutter();
    m.plasma = PlasmaMachine { probe: true, probe_offset: 3.0, probe_feed: 500.0, probe_depth: 30.0, ..m.plasma };
    let g = run(&doc(layer(Side::Auto), vec![rect(50.0, 50.0, 40.0, 40.0)]), &m).gcode;
    assert!(g.contains("G38.2 Z-30 F500\nG10 L20 P0 Z-3\nG0 Z1\nM3 S1000\nG4 P1\nG1 Z0.1 F60\n"), "{g}");
    torch(&g, 8.0);
}

#[test]
fn the_torch_on_another_output() {
    let with = |on: &str, off: &str| Machine { plasma: PlasmaMachine { torch_on: on.into(), torch_off: off.into(), ..Default::default() }, ..cutter() };
    let d = doc(layer(Side::Auto), vec![rect(100.0, 100.0, 60.0, 40.0), rect(120.0, 110.0, 20.0, 20.0)]);
    let plain = run(&d, &cutter()).gcode;
    for (on, off, a, b) in [("M8", "M9", "M8", "M9"), (" m64  p0", "m65 p0 ", "M64 P0", "M65 P0"), ("M4 S1000", "M5", "M4 S1000", "M5")] {
        let g = run(&d, &with(on, off)).gcode;
        // the same file, but for the commands and the wait before each
        let back = g.replace(&format!("G4 P0\n{a}\n"), "M3 S1000\n").replace(&format!("G4 P0\n{b}\n"), "M5\n").replace(&format!("{a} on, {b} off"), "M3 on, M5 off");
        assert_eq!(back, plain);
        assert_eq!(torch(&back, 8.0).len(), 2);
    }
    for (on, off) in [("M8", ""), ("", "M9"), ("M8", "M8"), ("M5", "M3 S1000"), ("M62 P0", "M63 P0"), ("M64 P0", "M65 P1"), ("M8", "M5"), ("M3 S1000", "M3 S0"), ("M8\nG0 X0", "M9"), ("M8 ; on", "M9"), ("G0 X5", "M9"), ("M8 X5", "M9"), ("M3 S0", "M5"), ("M106 S255", "M106 S100")] {
        assert!(generate(&d, &with(on, off), &ImageStore::default()).is_err(), "{on} / {off}");
    }
}

#[test]
fn wrong_settings_make_no_job() {
    let one = || vec![rect(50.0, 50.0, 40.0, 40.0)];
    let no = |l: Layer, m: &Machine| assert!(generate(&doc(l, one()), m, &ImageStore::default()).is_err());
    let with = |f: fn(&mut PlasmaCut)| { let mut l = layer(Side::Auto); f(l.plasma.as_mut().unwrap()); l };
    no(with(|c| c.pierce_height = 9.0), &cutter());
    no(with(|c| c.cut_height = 2.0), &cutter());
    no(with(|c| c.kerf = f64::NAN), &cutter());
    no(Layer { mode: pilight_core::model::LayerMode::Fill, ..layer(Side::Auto) }, &cutter());
    no(Layer { speed: 0.0, ..layer(Side::Auto) }, &cutter());
    no(layer(Side::Auto), &Machine { controller: pilight_core::machine::Controller::Ruida, ..cutter() });
}

/// A cut never comes nearer the drawn shape than half the kerf (nor strays further out than that at a corner).
#[test]
fn no_spike_into_the_part() {
    // a ragged coast, the kind of shape the offset left spikes on
    let mut seed = 7u64;
    let mut rnd = || { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (seed >> 33) as f64 / (1u64 << 31) as f64 };
    for _ in 0..60 {
        let n = 400;
        let mut r = 30.0;
        let coast: Vec<Pt> = (0..n).map(|i| { r = (r + rnd() * 1.4 - 0.7_f64).clamp(20.0, 40.0); let a = i as f64 / n as f64 * std::f64::consts::TAU; Pt::new(200.0 + r * a.cos(), 200.0 + r * a.sin()) }).collect();
        for side in [Side::Outside, Side::Inside] {
            let g = run(&doc(layer(side), vec![Path::new(coast.clone(), true)]), &cutter()).gcode;
            for c in torch(&g, 8.0) {
                for &(x, y) in &c[1..] {
                    let p = Pt::new(x, 830.0 - y);
                    let d = (0..n).map(|i| {
                        let (a, b) = (coast[i], coast[(i + 1) % n]);
                        let (dx, dy) = (b.x - a.x, b.y - a.y);
                        let t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
                        p.dist(Pt::new(a.x + t * dx, a.y + t * dy))
                    }).fold(f64::MAX, f64::min);
                    assert!((0.98..1.02).contains(&d), "{d} mm from the line at {x} {y}");
                }
            }
        }
    }
}

fn langmuir() -> Machine {
    Machine { plasma: PlasmaMachine { runs_on: RunsOn::FireControl, safe_z: 25.4, plunge_feed: 1270.0, probe_offset: 0.508, probe_feed: 2540.0, probe_depth: 127.0, ..Default::default() }, ..cutter() }
}

/// The file for a 2 inch square, against one that cut 11 gauge steel well on a CrossFire PRO: the same but for the shape's
/// own path (arcs round the corners, another lead-in).
#[test]
fn a_file_for_firecontrol() {
    let cut = PlasmaCut { kerf: 1.4732, side: Side::Auto, pierce_height: 3.81, pierce_delay: 0.5, cut_height: 1.524, lead_in: 2.0, overcut: 0.0, ..Default::default() };
    let l = Layer { speed: 110.0 * 25.4 / 60.0, plasma: Some(cut), ..layer(Side::Auto) };
    let g = run(&doc(l, vec![rect(50.8, 50.8, 50.8, 50.8)]), &langmuir()).gcode;
    let (start, rest) = g.split_once("G0 X").unwrap();
    assert_eq!(start, "(v1.6-sc)\nG90 G94\nG17\nG20 (Units: Inches)\nH0\n\n(Cut 1)\n");
    let (path, end) = rest.split_once("H0\n").unwrap();
    let (_, down) = path.split_once('\n').unwrap();
    assert!(down.starts_with("G92 Z0\nG38.2 Z-5 F100\nG38.4 Z0.5 F20\nG92 Z0\nG0 Z0.02\nG92 Z0\nG0 Z0.15 (Pierce Height)\nM3\nG4 P0.5\nG1 Z0.06 F50 (Cut Height)\nH1\nG1 X"), "{down}");
    assert!(down.contains(" F110\n") && down.matches('F').count() == 4 + 0, "{down}");
    assert_eq!(end, "M5\nG0 Z1\nM5 M30\n(PS110)\n");
    assert!(is_job(&g) && !g.contains(';') && g.is_ascii());
}

#[test]
fn every_firecontrol_cut_stands_by_itself() {
    let mut m = langmuir();
    let d = doc(Layer { plasma: None, ..layer(Side::Auto) }, vec![rect(100.0, 100.0, 60.0, 40.0), rect(120.0, 110.0, 20.0, 20.0)]);
    let g = run(&d, &m).gcode;
    let (mut on, mut control, mut found, mut up) = (false, false, false, true);
    for l in g.lines() {
        match l {
            "M3" => { assert!(found && !on && !control); on = true }
            "H1" => { assert!(on); control = true }
            "H0" => control = false,
            _ if l.starts_with("M5") => { assert!(!control); on = false }
            _ if l.starts_with("G0 X") => { assert!(!on && !control && up, "{l}"); found = false }
            _ if l.starts_with("G38.2") => { assert!(!on); found = true; up = false }
            "G0 Z1" => up = true,
            _ if l.starts_with("G1 X") => assert!(on && control),
            _ => {}
        }
    }
    assert!(!on && g.matches("\nM3\n").count() == 2 && g.matches("G38.2").count() == 2);
    // a new layer cuts well clear of the sheet, not at GRBL's 0.1 mm
    assert!(g.contains("G1 Z0.0591 F50 (Cut Height)"), "{g}");
    m.plasma.height_control = false;
    assert!(!run(&d, &m).gcode.contains("H1"));
    let mut low = d.clone();
    low.layers[0].plasma = Some(PlasmaCut { cut_height: 0.0, ..Default::default() });
    assert!(generate(&low, &m, &ImageStore::default()).is_err());
}

fn circle(x: f64, y: f64, r: f64) -> Path {
    Path::new((0..180).map(|i| { let a = (i as f64 * 2.0).to_radians(); Pt::new(x + r * a.cos(), y + r * a.sin()) }).collect(), true)
}
fn plate() -> Vec<Path> {
    vec![rect(100.0, 100.0, 100.0, 100.0), circle(150.0, 150.0, 12.0)]
}

#[test]
fn curves_as_arcs() {
    let d = doc(layer(Side::Auto), plate());
    let lines = run(&d, &cutter());
    let m = Machine { arc_fitting: true, ..cutter() };
    let arcs = run(&d, &m);
    assert_eq!((lines.stats.arcs, arcs.stats.arcs), (0, 8)); // the hole in quarters, and the corners
    assert!(arcs.gcode.contains("\nG3 X") && arcs.gcode.contains("\nG2 X"), "{}", arcs.gcode);
    assert!(arcs.gcode.lines().count() < 60 && lines.gcode.lines().count() > 200);
    // the same cuts, to a few hundredths
    let (a, b) = (torch(&arcs.gcode, 8.0), torch(&lines.gcode, 8.0));
    assert_eq!(a.len(), 2);
    for (a, b) in a.iter().zip(&b) {
        let (a, b) = (size(&a[1..]), size(&b[1..]));
        assert!((a.0 - b.0).abs() < 0.05 && (a.1 - b.1).abs() < 0.05, "{a:?} {b:?}");
    }
    // inches for FireControl, from where the torch is to the middle: a 12 mm hole with a 1.5 mm kerf is an 11.25 mm circle
    let g = run(&doc(Layer { plasma: None, ..layer(Side::Auto) }, plate()), &Machine { arc_fitting: true, ..langmuir() }).gcode;
    let arc = g.lines().find(|l| l.starts_with("G3 X")).unwrap();
    let get = |c: char| arc.split(' ').find_map(|w| w.strip_prefix(c)).unwrap().parse::<f64>().unwrap();
    assert!((get('I').hypot(get('J')) - 11.25 / 25.4).abs() < 0.001, "{arc}");
}

#[test]
fn round_the_other_way() {
    let mut l = layer(Side::Auto);
    l.plasma.as_mut().unwrap().reverse = true;
    let g = run(&doc(l, plate()), &cutter()).gcode;
    let cuts = torch(&g, 8.0);
    // the hole still first, and the same sizes
    assert!(clockwise(&cuts[0][1..]) && !clockwise(&cuts[1][1..]));
    let (hole, part) = (size(&cuts[0][1..]), size(&cuts[1][1..]));
    assert!((hole.0 - 22.0).abs() < 0.05 && (part.0 - 102.0).abs() < 0.05, "{hole:?} {part:?}");
}

/// A lead-in along the cut comes from the scrap and is already going the cut's way when it gets there.
#[test]
fn a_lead_in_along_the_cut() {
    for (reverse, arcs) in [(false, false), (true, false), (false, true), (true, true)] {
        let mut l = layer(Side::Auto);
        l.plasma = Some(PlasmaCut { lead_shape: LeadShape::Along, reverse, lead_in: 3.0, ..l.plasma.unwrap() });
        let out = run(&doc(l, plate()), &Machine { arc_fitting: arcs, ..cutter() });
        assert!(out.warnings.is_empty(), "{:?}", out.warnings);
        let cuts = torch(&out.gcode, 8.0);
        assert_eq!(cuts.len(), 2);
        // the pierce: in the hole's scrap, and outside the plate
        let (h, p) = (cuts[0][0], cuts[1][0]);
        let (hx, hy) = (150.0, 830.0 - 150.0);
        assert!((h.0 - hx).hypot(h.1 - hy) < 9.0, "{h:?}");
        let (x, y) = (p.0 - 100.0, 730.0 - p.1);
        assert!(!(-2.9..102.9).contains(&x) || !(-2.9..102.9).contains(&y), "{x} {y}");
        for c in &cuts {
            // no sharp turn on the way in: only the plate's own corners turn, and those are rounded by the kerf
            let far = |q: &&(f64, f64)| (q.0 - c[0].0).hypot(q.1 - c[0].1) < 6.0;
            let near: Vec<_> = c.iter().take_while(far).collect();
            for w in near.windows(3) {
                let (a, b) = ((w[1].0 - w[0].0, w[1].1 - w[0].1), (w[2].0 - w[1].0, w[2].1 - w[1].1));
                if a.0.hypot(a.1) > 0.02 && b.0.hypot(b.1) > 0.02 {
                    let turn = (a.0 * b.1 - a.1 * b.0).atan2(a.0 * b.0 + a.1 * b.1).to_degrees();
                    assert!(turn.abs() < 25.0, "a turn of {turn} degrees, reverse {reverse}, arcs {arcs}: {w:?}");
                }
            }
            // and it never goes into the part
            if c[0] == h {
                assert!(c.iter().all(|q| (q.0 - hx).hypot(q.1 - hy) < 11.05));
            } else {
                let away = |q: &(f64, f64)| (100.0 - q.0).max(q.0 - 200.0).max(0.0).hypot((630.0 - q.1).max(q.1 - 730.0).max(0.0));
                assert!(c.iter().all(|q| away(q) > 0.95), "{c:?}");
            }
        }
    }
    // a hole with no room for all of it gets a shorter one, and is said so
    let mut l = layer(Side::Auto);
    l.plasma = Some(PlasmaCut { lead_shape: LeadShape::Along, lead_in: 8.0, ..l.plasma.unwrap() });
    assert!(run(&doc(l, plate()), &cutter()).warnings.iter().any(|w| w.contains("shorter lead-in")));
}

#[test]
fn a_wait_once_the_torch_is_off() {
    let d = doc(layer(Side::Auto), plate());
    let mut m = cutter();
    let before = run(&d, &m).stats.time_s;
    m.plasma.off_delay = 0.1;
    let o = run(&d, &m);
    assert_eq!(o.gcode.matches("M5\nG4 P0.1\nG0 Z8\n").count(), 2);
    assert!((o.stats.time_s - before - 0.2).abs() < 0.01);
    let mut m = langmuir();
    m.plasma.off_delay = 0.1;
    assert_eq!(run(&d, &m).gcode.matches("H0\nM5\nG4 P0.1\nG0 Z1\n").count(), 2);
    m.plasma.off_delay = -1.0;
    assert!(generate(&d, &m, &ImageStore::default()).is_err());
}

/// The amps are a note in the file, nothing the cutter acts on.
#[test]
fn amps_are_only_a_note() {
    let mut l = layer(Side::Auto);
    let mut words = vec![];
    for amps in [0.0, 45.0] {
        l.plasma.as_mut().unwrap().amps = amps;
        let g = run(&doc(l.clone(), plate()), &langmuir()).gcode;
        assert_eq!(g.contains("(Cut 1, 45 A)"), amps > 0.0);
        words.push(g.replace(", 45 A", ""));
    }
    assert_eq!(words[0], words[1]);
}
