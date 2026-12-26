//! Trace a picture as Trace Image Simple does, as Exact does, or round its pixels, into an SVG to look at:
//! cargo run --release -p pilight-core --example trace_picture <picture> <mm per pixel> <out.svg> [exact|pixels]
use pilight_core::{model::Pt, raster, trace};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let g = raster::decode_gray(&std::fs::read(&a[1]).unwrap()).unwrap();
    let px: f64 = a[2].parse().unwrap();
    let map = |x: f64, y: f64| Pt::new(x * px, y * px);
    let t = std::time::Instant::now();
    let l = match a.get(4).map(String::as_str) {
        None => trace::curves(&g.data, g.w, g.h, 0.5, trace::SMOOTH, 0.01 / px, map),
        Some("exact") => trace::curves(&g.data, g.w, g.h, 0.5, trace::EXACT, 0.005 / px, map),
        _ => trace::trace(&g.data, g.w, g.h, 0.5, 0.6f64.max(0.02 / px), map),
    };
    let n: usize = l.iter().map(|p| p.nodes.as_ref().map_or(p.pts.len(), |n| n.len())).sum();
    let sharp: usize = l.iter().filter_map(|p| p.nodes.as_ref()).map(|n| n.iter().filter(|q| !q.smooth).count()).sum();
    println!("{} x {}: {} outlines, {n} nodes ({sharp} sharp) in {:?}", g.w, g.h, l.len(), t.elapsed());
    let mut d = String::new();
    for p in &l {
        let Some(n) = &p.nodes else {
            for (i, q) in p.pts.iter().enumerate() {
                d += &format!("{}{:.4} {:.4}", if i == 0 { "M" } else { "L" }, q.x, q.y);
            }
            d += "Z";
            continue;
        };
        d += &format!("M{:.4} {:.4}", n[0].x, n[0].y);
        for (i, a) in n.iter().enumerate() {
            let b = &n[(i + 1) % n.len()];
            let (c1, c2) = (a.out.unwrap_or(Pt::new(a.x, a.y)), b.cin.unwrap_or(Pt::new(b.x, b.y)));
            d += &if a.out.is_none() && b.cin.is_none() { format!("L{:.4} {:.4}", b.x, b.y) } else { format!("C{:.4} {:.4} {:.4} {:.4} {:.4} {:.4}", c1.x, c1.y, c2.x, c2.y, b.x, b.y) };
        }
        d += "Z";
    }
    let (w, h) = (g.w as f64 * px, g.h as f64 * px);
    std::fs::write(&a[3], format!("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {w} {h}\"><path d=\"{d}\" fill=\"none\" stroke=\"#e33\" stroke-width=\"0.05\"/></svg>")).unwrap();
}
