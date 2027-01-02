//! Toolpath planning: Doc → Job (a machine-independent list of moves).
//! The same Job feeds the GRBL emitter today and galvo/Ruida drivers later.

use serde::Serialize;

use crate::geom::{path_bbox, rotate, BBox};
use crate::machine::Machine;
use crate::model::{CutDirection, Dither, Doc, ImageItem, Item, Layer, LayerMode, Path, Pt};
use crate::moves::{Moves, Sum};
use crate::raster::ImageStore;
use crate::scan::{Kept, PictureScan};

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Mv {
    pub x: f64,
    pub y: f64,
    /// 0..1 of max power
    pub power: f64,
    /// mm/min
    pub feed: f64,
    pub rapid: bool,
}

#[derive(Clone, Debug)]
pub struct Section {
    pub layer: Layer,
    pub moves: Moves,
    /// focus depth for this section, mm below the focused height (machines
    /// with a Z axis; 0 = in focus)
    pub depth: f64,
    /// how many times the laser runs these moves: they are one pass, and the laser repeats them itself
    /// (`LaserPlugin::repeats_passes`: the F2 Ultra's job file has a repeat count per layer, so a 256-pass coin
    /// holds one pass). 1 everywhere else: there each pass is in the moves.
    pub repeat: u32,
}

#[derive(Clone, Debug, Default)]
pub struct Job {
    pub sections: Vec<Section>,
    pub start: Pt,
}

impl Job {
    /// The job's first `n` moves.
    pub fn take(&self, n: usize) -> Job {
        let mut left = n;
        let mut sections = Vec::new();
        for s in &self.sections {
            if left == 0 {
                break;
            }
            let moves = s.moves.take(left);
            left -= moves.len();
            sections.push(Section { layer: s.layer.clone(), moves, ..*s });
        }
        Job { sections, start: self.start }
    }
}

#[derive(Default)]
pub(crate) struct Builder {
    pub(crate) moves: Vec<Mv>,
    /// what this section has before `moves`
    before: Moves,
    pub(crate) pos: Pt,
    rapid_feed: f64,
    /// whether this section has moved to its start yet: each section begins with a laser-off move, even to where the
    /// beam should already be. The head may be anywhere when a job starts, and a driver may leave out the section
    /// before (0 % power) or burn it in strips; without the move the first burn ran from there (review, 2026-12-12).
    placed: bool,
    /// moves held as lists so far in the job, and how many of those are picture passes that could be made as they're
    /// read instead
    held: usize,
    pageable: usize,
    /// which way fill and picture rows should follow each other on the design (`Machine::exhaust`)
    towards: Option<Pt>,
    /// the design's cut order (Tools ▸ Cut Optimization…)
    optimize: crate::model::Optimize,
}

impl Builder {
    /// The scan angle, turned half round when its rows would go away from the smoke extraction. Rows that run straight
    /// at it stay as they are.
    fn scan_towards(&self, angle: f64) -> f64 {
        match self.towards {
            Some(t) => {
                let next = rotate(Pt::new(0.0, 1.0), angle);
                if next.x * t.x + next.y * t.y < -1e-6 { angle + 180.0 } else { angle }
            }
            None => angle,
        }
    }

    pub(crate) fn at(pos: Pt, placed: bool, rapid_feed: f64) -> Self {
        Builder { pos, placed, rapid_feed, ..Default::default() }
    }
    pub(crate) fn rapid(&mut self, p: Pt) {
        if self.placed && p.dist(self.pos) < 1e-6 {
            return;
        }
        self.placed = true;
        self.moves.push(Mv { x: p.x, y: p.y, power: 0.0, feed: self.rapid_feed, rapid: true });
        self.pos = p;
    }
    /// A way in that's always a move of its own, even from where the last cut ended: a torch pierces there.
    pub(crate) fn pierce(&mut self, p: Pt) {
        self.placed = false;
        self.rapid(p);
    }
    pub(crate) fn cut(&mut self, p: Pt, power: f64, feed: f64) {
        if p.dist(self.pos) < 1e-9 {
            return;
        }
        if !self.placed {
            self.rapid(self.pos);
        }
        self.moves.push(Mv { x: p.x, y: p.y, power, feed, rapid: false });
        self.pos = p;
    }
    /// The moves so far, as a section's; the next section starts with its own laser-off move.
    fn take_section(&mut self) -> Moves {
        self.placed = false;
        self.close_list();
        std::mem::take(&mut self.before)
    }
    fn close_list(&mut self) {
        self.held += self.moves.len();
        let v = std::mem::take(&mut self.moves);
        self.before.push_list(v);
    }
    /// Every move held as a list so far.
    fn held(&self) -> usize {
        self.held + self.moves.len()
    }
    /// A picture's pass: written out while the job is small (readers go over it several times), else kept as its scan.
    /// `pageable`: whether the scan may be kept (it holds the prepared picture).
    fn picture(&mut self, scan: PictureScan, pageable: bool, hold: usize) {
        let from = self.moves.len();
        let (mut sum, mut listed) = (Sum::default(), true);
        let mut run = scan.run();
        while run.more() {
            let moves = run.moves();
            sum.add(moves);
            if listed {
                self.moves.extend_from_slice(moves);
                if pageable && self.held() > hold {
                    self.moves.truncate(from);
                    listed = false;
                }
            }
        }
        drop(run);
        if let Some(l) = sum.last {
            self.pos = Pt::new(l.x, l.y);
            self.placed = true;
        }
        if !listed {
            self.close_list();
            self.before.push_scan(scan, &sum);
        } else if pageable {
            self.pageable += sum.len;
        }
    }
    /// Short hops stay as laser-off G1 moves so raster rows flow smoothly.
    pub(crate) fn travel(&mut self, p: Pt, feed: f64, near: f64) {
        if self.placed && p.dist(self.pos) <= near {
            self.cut(p, 0.0, feed);
        } else {
            self.rapid(p);
        }
    }
}

pub(crate) const MAX_RASTER_PIXELS: usize = 80_000_000;
/// Bézier flattening tolerance for output, mm.
pub(crate) const CURVE_TOL: f64 = 0.01;

/// The most moves a job may have. Beyond this its machine code runs to hundreds of megabytes and the
/// app's window can't take it (a 256-pass, 0.025 mm image job made 200 million moves, 3.6 GB of
/// G-code, and the window crashed), so the job is refused with the layer to change instead.
pub const MAX_MOVES: usize = 20_000_000;

/// The most for a laser whose job is made and sent bit by bit (`LaserPlugin::pages_jobs`). Only what isn't a picture
/// has to fit in memory, and stays under `MAX_MOVES`; this stops a slip (a 600 mm picture at 0.01 mm) from planning
/// for hours.
pub const MAX_PAGED_MOVES: usize = 1_000_000_000;

/// Picture moves a job holds as lists before the rest are made as they're read (80 MB of them).
const HELD_MOVES: usize = 2_000_000;

/// The job as the laser gets it, its engraved rows moved by the laser's scanning offset.
pub fn plan(doc: &Doc, machine: &Machine, images: &ImageStore) -> Result<Job, String> {
    let mut job = plan_noted(doc, machine, images)?.0;
    crate::scan_offset::apply(&mut job, machine);
    Ok(job)
}

/// The job, what the user should know about it (cuts the kerf couldn't be made up for), and how far "Start From" moved
/// it from where it's drawn.
pub fn plan_noted(doc: &Doc, machine: &Machine, images: &ImageStore) -> Result<(Job, Vec<String>, [f64; 2]), String> {
    plan_holding(doc, machine, images, HELD_MOVES)
}

fn plan_holding(doc: &Doc, machine: &Machine, images: &ImageStore, hold: usize) -> Result<(Job, Vec<String>, [f64; 2]), String> {
    // part of a design goes where the whole design would put it
    let whole = if doc.left_out.is_empty() || machine.start_from.target().is_none() {
        None
    } else {
        let mut all = doc.clone();
        all.items.append(&mut all.left_out);
        burned_box(&unplaced(&all, machine, images, hold)?.0)
    };
    let (mut job, mut notes) = unplaced(doc, machine, images, hold)?;
    // a jig or the piece's outline, on a Tool layer with its output on, counts as the job's does: Frame traces it, and the
    // corner put on the piece's corner is the outline's, not the engraving's inside it (PiLight#323)
    let whole = match tools_box(doc, machine, images, hold)? {
        Some(mut t) => {
            if let Some(b) = whole.or_else(|| burned_box(&job)) {
                t.add(Pt::new(b.min_x, b.min_y));
                t.add(Pt::new(b.max_x, b.max_y));
            }
            Some(t)
        }
        None => whole,
    };
    let moved = place(&mut job, machine, whole);
    keep_on_bed(&mut job, machine);
    if crate::blade::is_blade(machine) {
        notes.extend(crate::blade::line_up(&mut job, machine));
    }
    Ok((job, notes, moved))
}

/// The box round what's on Tool layers with their output on, where "Start From" places the job.
fn tools_box(doc: &Doc, machine: &Machine, images: &ImageStore, hold: usize) -> Result<Option<BBox>, String> {
    let tools = |id: &str| doc.layers.iter().any(|l| l.id == id && l.enabled && l.mode == LayerMode::Tool);
    if machine.start_from.target().is_none() || !doc.items.iter().chain(&doc.left_out).any(|i| tools(i.layer_id())) {
        return Ok(None);
    }
    let layers = doc.layers.iter().filter(|l| tools(&l.id)).map(|l| Layer { mode: LayerMode::Line, passes: 1, ..l.clone() }).collect();
    let items = doc.items.iter().chain(&doc.left_out).filter(|i| tools(i.layer_id())).cloned().collect();
    Ok(burned_box(&unplaced(&Doc { layers, items, ..Doc::default() }, machine, images, hold)?.0))
}

/// The job where it's drawn on the design, before "Start From" moves it.
fn unplaced(doc: &Doc, machine: &Machine, images: &ImageStore, hold: usize) -> Result<(Job, Vec<String>), String> {
    // sub-layer outlines of pictures follow what each picture burns
    let traced;
    let doc = if doc.picture_outlines.is_empty() {
        doc
    } else {
        traced = crate::picture_outline::resolve(doc, images);
        &traced
    };
    // on a rotary the design is drawn with the way round the object down (see `turned_for_rotary`)
    let turned;
    let doc = if turns_for_rotary(machine) {
        turned = turned_for_rotary(doc, machine.bed_h);
        &turned
    } else {
        doc
    };
    let (sx, sy) = machine.to_design(0.0, 0.0);
    let start = Pt::new(sx, sy);
    let mut b = Builder::at(start, false, crate::plugin::plugin_for(machine).rapid_feed(machine));
    b.optimize = doc.optimize.clone();
    // a side chosen for this job counts only while its lines go toward it, as only then it's shown
    let to_smoke = doc.optimize.order == crate::model::CutOrder::Extractor;
    let exhaust = match doc.optimize.extractor_side.as_str() {
        side if to_smoke && !side.is_empty() => side,
        _ if to_smoke && machine.exhaust.is_empty() => "rear",
        _ => machine.exhaust.as_str(),
    };
    // on a rotary the object turns: what's finished doesn't stay where the smoke goes
    b.towards = match exhaust {
        _ if machine.rotary.enabled => None,
        "rear" => Some(Pt::new(0.0, -1.0)),
        "front" => Some(Pt::new(0.0, 1.0)),
        "left" => Some(Pt::new(-1.0, 0.0)),
        "right" => Some(Pt::new(1.0, 0.0)),
        _ => None,
    };
    let mut sections: Vec<Section> = Vec::new();
    let mut notes = Vec::new();
    plan_layers(doc, machine, images, hold, &mut b, &mut sections, &mut notes)?;
    Ok((Job { sections, start }, notes))
}

/// The design's Inner Engraving layer and its crystal, if it has one: it's a job of its own, with nothing beside it.
fn inner_engraving<'a>(doc: &'a Doc, machine: &Machine) -> Result<Option<(&'a Layer, &'a ImageItem)>, String> {
    let on = |l: &Layer| doc.items.iter().filter(|i| i.layer_id() == l.id).count();
    let used: Vec<&Layer> = doc.layers.iter().filter(|l| l.burns() && on(l) > 0).collect();
    let Some(layer) = used.iter().find(|l| l.mode == LayerMode::Inner) else { return Ok(None) };
    if used.len() > 1 {
        return Err("Inner Engraving is a job of its own. Turn off the output of the other layers, or move their objects to another page.".into());
    }
    if machine.rotary.enabled {
        return Err("Inner Engraving can't use the rotary. Turn Rotary off first.".into());
    }
    if crate::plasma::is_plasma(machine) || crate::blade::is_blade(machine) {
        return Err("Inner Engraving needs a laser.".into());
    }
    let mut items = doc.items.iter().filter(|i| i.layer_id() == layer.id);
    match (items.next(), items.next()) {
        (Some(Item::Image(im)), None) => Ok(Some((layer, im))),
        (_, Some(_)) => Err(format!("Layer \"{}\" is for Inner Engraving and holds one crystal. Move everything else off it.", layer.name)),
        _ => Err(format!("Layer \"{}\" is for Inner Engraving: only a crystal goes on it.", layer.name)),
    }
}

/// The design's layers as sections, in order, added to `sections`. A layer that cleans between another's slices
/// (`Layer::cleans`) is planned in that layer's turn.
fn plan_layers(
    doc: &Doc,
    machine: &Machine,
    images: &ImageStore,
    hold: usize,
    b: &mut Builder,
    sections: &mut Vec<Section>,
    notes: &mut Vec<String>,
) -> Result<(), String> {
    // the laser's plug-in sets its rules: travel speed, speed caps and run-ups (docs/PLUGINS.md §4.3)
    let plugin = crate::plugin::plugin_for(machine);
    let rapid_feed = plugin.rapid_feed(machine);
    let most = if plugin.pages_jobs(machine) { MAX_PAGED_MOVES } else { MAX_MOVES };
    let area = WorkArea::of(machine);

    if let Some((layer, im)) = inner_engraving(doc, machine)? {
        let c = images.crystals.get(&im.image_id).ok_or_else(|| format!("Layer \"{}\" is for Inner Engraving, and its image isn't of a crystal. Make one with the Inner Engraving plugin.", layer.name))?;
        let (sheets, cut) = crate::crystal::plan(c, im, layer, machine)?;
        let moves = sheets.iter().map(|(_, m)| m.len()).sum::<usize>();
        if moves > most {
            return Err(format!("This job has more than {} million moves. Use fewer passes.", most / 1_000_000));
        }
        sections.extend(sheets.into_iter().map(|(depth, moves)| Section { layer: layer.clone(), moves, depth, repeat: 1 }));
        if cut {
            notes.push(CUT_OFF.into());
        }
        return Ok(());
    }

    for layer in doc.layers.iter().filter(|l| l.burns() && l.cleans.is_empty()) {
        // Overscan in % of the speed (LightBurn's way; new layers) → mm: of the speed the laser runs the layer at
        // (an X1 fill set faster than it scans runs at 600 mm/s, so its run-ups are a share of that, as the job
        // sent to it always had them; before 2026-12-06 the preview took the share of the layer's own speed)
        let pct;
        let layer = match layer.overscan_pct {
            Some(p) => {
                let runs_at = plugin.layer_for_job(layer, machine).map_or(layer.speed, |l| l.speed);
                pct = Layer { overscan: runs_at.max(0.0) * p.max(0.0) / 100.0, ..layer.clone() };
                &pct
            }
            None => layer,
        };
        // the second tube's powers are only for a laser set up with two (they aren't shown on another)
        let single;
        let layer = if layer.power2.is_some() && machine.option("tubes") != "2" {
            single = Layer { power2: None, corner_power2: None, ..layer.clone() };
            &single
        } else {
            layer
        };
        // the layer as the laser runs it (xTool's X1 and P-series scan no faster than they can, with
        // xTool's run-ups), so the preview, estimate and frame match the job that is sent
        let adjusted = plugin.layer_for_job(layer, machine);
        let layer = adjusted.as_ref().unwrap_or(layer);
        // a galvo's mirrors are at speed at once, whatever its controller: no laser-off run-up past its rows
        let mirrors = (machine.motion == crate::machine::Motion::Galvo).then(|| crate::plugin::no_run_up(layer));
        let layer = mirrors.as_ref().unwrap_or(layer);
        // Overscan is the layer's own value, raised to the laser manufacturer's minimum where the driver
        // has one (`min_overscan`, applied above for xTools). "Auto" was dropped 2026-12-02 (the
        // user: if the manufacturer doesn't specify, the user rules); `overscan_auto` in old files
        // is ignored.
        // anything lying wholly outside the work area is "no output": not burned, framed or timed
        let items: Vec<&Item> = doc.items.iter().filter(|i| i.layer_id() == layer.id && in_work_area(i, machine)).collect();
        if items.is_empty() {
            continue;
        }
        // each outline, and which group (or loose object) it belongs to: Cut Optimization can burn one at a time
        let mut paths: Vec<Path> = Vec::new();
        let mut units: Vec<usize> = Vec::new();
        let mut unit_of: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        for i in &items {
            if let Item::Vector(v) = i {
                let key = v.group_id.clone().unwrap_or_else(|| v.id.clone());
                let next = unit_of.len();
                let u = *unit_of.entry(key).or_insert(next);
                for p in &v.paths {
                    let p = p.resolved(CURVE_TOL);
                    if p.pts.len() >= 2 && area.reaches(&path_bbox(&p)) {
                        paths.push(p);
                        units.push(u);
                    }
                }
            }
        }
        if crate::plasma::is_plasma(machine) {
            // the settings it's cut with, written down for everything after this
            let layer = &Layer { plasma: Some(crate::plasma::cut_for(layer, machine)), ..layer.clone() };
            crate::plasma::check(layer, &items, machine)?;
            crate::plasma::plan(b, &paths, layer, notes);
            let moves = b.take_section();
            if !moves.is_empty() {
                sections.push(Section { layer: layer.clone(), moves, depth: 0.0, repeat: 1 });
            }
            continue;
        }
        if crate::blade::is_blade(machine) {
            crate::blade::check(layer, &items, machine)?;
            crate::blade::plan(b, &paths, layer);
            let moves = b.take_section();
            if !moves.is_empty() {
                sections.push(Section { layer: layer.clone(), moves, depth: 0.0, repeat: 1 });
            }
            continue;
        }
        let paths = if crate::kerf::applies(layer) {
            let (moved, said) = crate::kerf::compensate(&paths, layer);
            notes.extend(said);
            moved
        } else {
            paths
        };
        // what sticks out past the edge of the work area is left out too (the user, 2026-12-18)
        let (filled, mut cut) = area.clip_fill(&paths);
        // "Fill groups together": bucket paths by top-level groupId (ungrouped items stay as their own bucket).
        // Also active when Cut Optimization order is set to Group and fill_individually is off.
        let fill_by_group = layer.mode == LayerMode::Fill
            && !layer.fill_individually
            && (layer.fill_groups_together || doc.optimize.order == crate::model::CutOrder::Group);
        let fill_group_buckets: Vec<Vec<Path>> = if fill_by_group {
            let mut order: Vec<String> = Vec::new();
            let mut by_key: std::collections::HashMap<String, Vec<Path>> = std::collections::HashMap::new();
            for i in &items {
                let Item::Vector(v) = i else { continue };
                let key = match &v.group_id {
                    Some(g) if !g.is_empty() => format!("g:{g}"),
                    _ => format!("i:{}", v.id),
                };
                let resolved: Vec<Path> = v
                    .paths
                    .iter()
                    .map(|p| p.resolved(CURVE_TOL))
                    .filter(|p| p.pts.len() >= 2 && area.reaches(&path_bbox(p)))
                    .collect();
                let (clipped, c) = area.clip_fill(&resolved);
                cut |= c;
                if clipped.is_empty() {
                    continue;
                }
                if !by_key.contains_key(&key) {
                    order.push(key.clone());
                }
                by_key.entry(key).or_default().extend(clipped);
            }
            order.into_iter().filter_map(|k| by_key.remove(&k)).collect()
        } else {
            Vec::new()
        };
        let mut pictures: Vec<ImageItem> = Vec::new();
        for i in &items {
            let Item::Image(im) = i else { continue };
            let (im, c) = area.clip_picture(im, layer.interval);
            cut |= c;
            pictures.extend(im);
        }
        let imgs: Vec<&ImageItem> = pictures.iter().collect();

        // Z: each pass can sit at its own depth (only on machines with a Z axis)
        // relief slices have no Focus offset (hidden there, so one left from another mode is ignored)
        let sliced = layer.dither == Dither::Slices && !imgs.is_empty();
        let z_offset = if sliced { 0.0 } else { layer.z_offset };
        // and step Z only on galvos (the user, 2026-12-10), where the fields are shown
        let z_step = if sliced && machine.motion != crate::machine::Motion::Galvo { 0.0 } else { layer.z_step };
        let z_moves = machine.z_axis && (z_offset != 0.0 || z_step != 0.0);
        let planned = |b: &Builder, sections: &Vec<Section>| b.before.len() + b.moves.len() + sections.iter().map(|s: &Section| s.moves.len()).sum::<usize>();
        let before = planned(b, sections);
        // what has to be held whatever the laser: everything but the pictures
        let lists_before = b.held() - b.pageable;
        // a laser that repeats layers itself gets one pass and the count, when every pass is the same
        // (relief slices differ from pass to pass, so they are never repeated)
        let repeat = if plugin.repeats_passes(machine) && !z_moves && layer.angle_step == 0.0 && !sliced { layer.passes.max(1) } else { 1 };
        let passes = layer.passes.max(1) / repeat;
        let cleaners: Vec<&Layer> =
            if sliced { doc.layers.iter().filter(|c| c.burns() && c.clean_every > 0 && c.cleans == layer.id).collect() } else { Vec::new() };
        // what each picture keeps from one pass to the next
        let mut kept: Vec<Kept> = imgs.iter().map(|_| Kept::Nothing).collect();
        for pass in 0..passes {
            match layer.mode {
                LayerMode::Tool | LayerMode::Inner => {} // never burned here (filtered out above)
                LayerMode::Line => cut |= plan_lines(b, &paths, &units, layer, &area, doc.optimize.shared_once.then_some(doc.optimize.shared_within)),
                LayerMode::Fill | LayerMode::Image => {
                    let active_layer;
                    let fill_layer = if layer.angle_step != 0.0 && pass > 0 {
                        active_layer = Layer { scan_angle: layer.scan_angle + pass as f64 * layer.angle_step, ..layer.clone() };
                        &active_layer
                    } else {
                        layer
                    };
                    if fill_by_group {
                        plan_fill_buckets(b, &fill_group_buckets, fill_layer);
                    } else {
                        plan_fill(b, &filled, fill_layer);
                    }
                    // Fill + Line: a crisp edge round what was just filled, as a section of its own: a driver that sets
                    // the speed or power once per section would run one of them at the other's (review, 2026-12-12)
                    if layer.mode == LayerMode::Fill && layer.outline {
                        let depth = if z_moves { z_offset + (pass / layer.z_every.max(1)) as f64 * z_step } else { 0.0 };
                        let moves = b.take_section();
                        if !moves.is_empty() {
                            sections.push(Section { layer: layer.clone(), moves, depth, repeat });
                        }
                        let line = Layer {
                            mode: LayerMode::Line,
                            speed: layer.outline_speed,
                            power_max: layer.outline_power,
                            corner_power: None,
                            power2: None,
                            corner_power2: None,
                            tabs: false,
                            perforate: false,
                            overcut: 0.0,
                            kerf_offset: 0.0,
                            ..layer.clone()
                        };
                        cut |= plan_lines(b, &paths, &units, &line, &area, None);
                        let moves = b.take_section();
                        if !moves.is_empty() {
                            sections.push(Section { layer: line, moves, depth, repeat });
                        }
                    }
                }
            }
            // pictures scan at the layer's angle, turned further on each pass with an angle step
            let angle = b.scan_towards(layer.scan_angle + pass as f64 * layer.turn());
            let mut held = 0;
            for (im, kept) in imgs.iter().zip(&mut kept) {
                let scan = PictureScan::new(im, layer, images, (pass as usize, passes as usize), angle, (b.pos, b.placed, rapid_feed), kept)?;
                // a layer of many big pictures: the ones past this are prepared again each pass and their moves held, to
                // spare the memory
                let holds = scan.holds();
                let spare = held + holds <= 2 * MAX_RASTER_PIXELS;
                if spare {
                    held += holds;
                } else {
                    *kept = Kept::Nothing;
                }
                b.picture(scan, spare, hold);
            }
            // too big? a relief's slices shrink pass by pass (its first is by far the biggest: the coin's 128 made
            // 29 million moves by the first × 128, far more than they do), so it counts its real moves after each
            // slice and stops once past the limit
            if sliced && (planned(b, sections) > most || b.held() > MAX_MOVES) {
                return Err(format!(
                    "This job is too big: layer \"{}\" passed {} million moves by slice {} of {passes}, and PiLight stops there. \
                     Use fewer slices, a wider line interval or a smaller area on that layer.",
                    layer.name,
                    (if b.held() > MAX_MOVES { MAX_MOVES } else { most }) / 1_000_000,
                    pass + 1
                ));
            }
            // other layers: known after the first pass (each pass is about the same), not after all of them
            if pass == 0 && !sliced {
                let one = planned(b, sections) - before;
                let passes = passes as usize;
                let lists = (b.held() - b.pageable - lists_before).saturating_mul(passes);
                let too_many = lists_before + lists > MAX_MOVES;
                if before + one.saturating_mul(passes) > most || too_many {
                    let n = one.saturating_mul(passes);
                    let many = if n >= 1_000_000 { format!("{:.0} million", n as f64 / 1e6) } else { n.to_string() };
                    let times = if passes > 1 { format!(" ({passes} passes)") } else { String::new() };
                    return Err(format!(
                        "This job is too big: layer \"{}\" would make about {many} moves{times}, and PiLight stops at {} million in a job. \
                         Use fewer passes, a wider line interval or a smaller area on that layer.",
                        layer.name,
                        (if too_many { MAX_MOVES } else { most }) / 1_000_000
                    ));
                }
            }
            if z_moves {
                let moves = b.take_section();
                if !moves.is_empty() {
                    sections.push(Section { layer: layer.clone(), moves, depth: z_offset + (pass / layer.z_every.max(1)) as f64 * z_step, repeat: 1 });
                }
            }
            // cleaning between the slices, at the depth they've reached, and once more after the last
            for c in &cleaners {
                let every = c.clean_every;
                if !((pass + 1) % every == 0 || pass + 1 == passes) {
                    continue;
                }
                let items = cleaned(doc, c, &imgs, images, ((pass - pass % every) as usize, passes as usize));
                if items.is_empty() {
                    continue;
                }
                let depth = if z_moves { z_offset + (pass / layer.z_every.max(1)) as f64 * z_step } else { 0.0 };
                let moves = b.take_section();
                if !moves.is_empty() {
                    sections.push(Section { layer: layer.clone(), moves, depth, repeat: 1 });
                }
                let from = sections.len();
                let own = Layer { cleans: String::new(), clean_every: 0, ..Layer::clone(c) };
                plan_layers(&Doc { layers: vec![own], items, ..Default::default() }, machine, images, hold, b, sections, notes)?;
                for s in &mut sections[from..] {
                    s.depth += depth;
                }
            }
        }
        let moves = b.take_section();
        if !moves.is_empty() {
            sections.push(Section { layer: layer.clone(), moves, depth: 0.0, repeat });
        }
        if cut && !notes.iter().any(|n| n == CUT_OFF) {
            notes.push(CUT_OFF.into());
        }
    }
    Ok(())
}

/// What a cleaning layer covers after a relief's slices: the whole picture, or only where the first slice since the
/// last clean burned (each slice burns inside the one before it), so finished high parts aren't gone over again.
fn cleaned(doc: &Doc, cleaner: &Layer, imgs: &[&ImageItem], images: &ImageStore, slice: (usize, usize)) -> Vec<Item> {
    let sub = cleaner.id.split_once('~').map_or("", |(_, s)| s);
    let mut items: Vec<Item> = doc.items.iter().filter(|i| i.layer_id() == cleaner.id).cloned().collect();
    if cleaner.clean_whole {
        return items;
    }
    for it in &mut items {
        let Item::Vector(v) = it else { continue };
        let Some(im) = imgs.iter().find(|im| v.id.strip_prefix(im.id.as_str()).and_then(|r| r.strip_prefix('~')) == Some(sub)) else { continue };
        if let Some(img) = images.get(&im.image_id) {
            v.paths = crate::picture_outline::slice_outline(img, im, slice.0, slice.1);
        }
    }
    items.retain(|it| !matches!(it, Item::Vector(v) if v.paths.is_empty()));
    items
}

/// Whether the design is turned before planning: a galvo's rotary whose object lies front to back. Every other rotary's
/// object lies left to right, as the canvas shows it.
pub fn turns_for_rotary(m: &Machine) -> bool {
    m.rotary.enabled && m.motion == crate::machine::Motion::Galvo && m.rotary.front_to_back
}

/// On a rotary the canvas always shows the way round the object down, top to bottom, and its length across (the
/// user, 2026-12-14: src/lib/workArea.ts). An object lying left to right is on the bed just so. One lying front to back
/// takes the way round it as X and its length as Y, so the design is turned a quarter turn anticlockwise (as seen on
/// screen, never mirrored) before it's planned: design (x, y) → (y, bed_h − x). Its top edge, where the job starts
/// round the object, becomes the left; its left, one end of the object, the front.
pub fn turned_for_rotary(doc: &Doc, bed_h: f64) -> Doc {
    let f = |p: Pt| Pt::new(p.y, bed_h - p.x);
    let path = |p: &Path| Path {
        pts: p.pts.iter().map(|&q| f(q)).collect(),
        closed: p.closed,
        nodes: p.nodes.as_ref().map(|ns| {
            ns.iter()
                .map(|n| {
                    let a = f(Pt::new(n.x, n.y));
                    crate::model::CurveNode { x: a.x, y: a.y, cin: n.cin.map(f), out: n.out.map(f), smooth: n.smooth }
                })
                .collect()
        }),
        own_tabs: p.own_tabs.as_ref().map(|t| t.iter().map(|&q| f(q)).collect()),
    };
    let image = |im: &ImageItem| {
        let c = f(Pt::new(im.x + im.w / 2.0, im.y + im.h / 2.0));
        ImageItem {
            x: c.x - im.w / 2.0,
            y: c.y - im.h / 2.0,
            rotation: im.rotation - 90.0,
            mask: im.mask.iter().map(path).collect(),
            ..im.clone()
        }
    };
    let mut out = doc.clone();
    for it in out.items.iter_mut() {
        match it {
            Item::Vector(v) => v.paths = v.paths.iter().map(path).collect(),
            Item::Image(im) => *im = image(im),
        }
    }
    out.picture_outlines = doc.picture_outlines.iter().map(|(k, im)| (k.clone(), image(im))).collect();
    out
}

/// A gantry's rotary job: the design's height is once round the object (the work area is the object's surface,
/// the user 2026-12-11), which can be more than the bed. The head stays at the job's top edge on an A axis and runs
/// on from there along Y on the Y port (`gcode::RotaryMap`), so move the job up or down just enough that the head's
/// travel stays on the bed; a job that fits isn't moved. Not when it starts from a chosen point (Start From).
pub fn keep_on_bed(job: &mut Job, m: &Machine) {
    let r = &m.rotary;
    if !r.enabled || m.motion != crate::machine::Motion::Gantry || m.start_from.target().is_some() {
        return;
    }
    let (mut top, mut bottom) = (f64::INFINITY, f64::NEG_INFINITY);
    for mv in job.sections.iter().flat_map(|s| s.moves.iter()) {
        top = top.min(mv.y);
        bottom = bottom.max(mv.y);
    }
    if !top.is_finite() {
        return;
    }
    // the Y the head covers: the top edge, and on the Y port as far as the surface takes it
    let reach = if r.axis == crate::machine::RotaryAxis::Y {
        (if r.reverse { -1.0 } else { 1.0 }) * r.units_per_surface_mm() * (bottom - top)
    } else {
        0.0
    };
    let (lo, hi) = (top + reach.min(0.0), top + reach.max(0.0));
    let mut dy = 0.0;
    if hi > m.bed_h {
        dy = m.bed_h - hi;
    }
    if lo + dy < 0.0 {
        dy = -lo;
    }
    if dy != 0.0 {
        job.sections.iter_mut().for_each(|s| s.moves.shift(0.0, dy));
    }
}

/// What the user is told when part of a shape was left out of the job.
pub const CUT_OFF: &str = "Part of the design is outside the work area. Only what's inside it goes to the laser.";

/// Where the laser works, design mm. On a rotary (the design already turned, see `turned_for_rotary`) it has no end
/// the way round the object, which just goes on; only past the object's ends can't be reached.
pub(crate) struct WorkArea {
    x: (f64, f64),
    y: (f64, f64),
}

impl WorkArea {
    pub(crate) fn of(m: &Machine) -> Self {
        let endless = (f64::NEG_INFINITY, f64::INFINITY);
        let along_y = turns_for_rotary(m);
        let along_x = m.rotary.enabled && !along_y;
        WorkArea { x: if along_y { endless } else { (0.0, m.bed_w) }, y: if along_x { endless } else { (0.0, m.bed_h) } }
    }

    /// Some of the box is inside: not if it's outside and only touches the edge. A straight line along the edge is in.
    fn reaches(&self, b: &BBox) -> bool {
        let on = |lo: f64, hi: f64, (a, z): (f64, f64)| {
            let e = if hi - lo > 1e-6 { 1e-6 } else { -1e-6 };
            hi > a + e && lo < z - e
        };
        !b.is_empty() && on(b.min_x, b.max_x, self.x) && on(b.min_y, b.max_y, self.y)
    }

    /// All of it is inside, give or take a rounding error.
    fn holds(&self, b: &BBox) -> bool {
        let e = 1e-3;
        b.min_x >= self.x.0 - e && b.max_x <= self.x.1 + e && b.min_y >= self.y.0 - e && b.max_y <= self.y.1 + e
    }

    /// The work area as a shape, `inset` mm in from its edges; a side without an end goes just past `b`.
    fn outline(&self, b: &BBox, inset: f64) -> Path {
        let side = |(a, z): (f64, f64), lo: f64, hi: f64| if a.is_finite() { (a + inset, z - inset) } else { (lo - 1.0, hi + 1.0) };
        let ((x0, x1), (y0, y1)) = (side(self.x, b.min_x, b.max_x), side(self.y, b.min_y, b.max_y));
        Path { pts: vec![Pt::new(x0, y0), Pt::new(x1, y0), Pt::new(x1, y1), Pt::new(x0, y1)], closed: true, nodes: None, own_tabs: None }
    }

    /// The filled shapes inside the work area, and whether anything was left out.
    pub(crate) fn clip_fill(&self, paths: &[Path]) -> (Vec<Path>, bool) {
        let mut b = BBox::empty();
        paths.iter().filter(|p| p.closed && p.pts.len() >= 3).flat_map(|p| &p.pts).for_each(|q| b.add(*q));
        if b.is_empty() || self.holds(&b) {
            return (paths.to_vec(), false);
        }
        let closed = paths.iter().filter(|p| p.closed && p.pts.len() >= 3).cloned().collect();
        (crate::shapes::boolean(&[closed, vec![self.outline(&b, 0.0)]], crate::shapes::BoolOp::Intersect), true)
    }

    /// The picture with what's outside the work area masked off (none if nothing is left), and whether any was. The
    /// mask goes by the middle of each dot, so it's half a dot in from the edge.
    fn clip_picture(&self, im: &ImageItem, interval: f64) -> (Option<ImageItem>, bool) {
        let b = im.bounds();
        let mut shown = BBox::empty();
        let mask: Vec<Path> = im.mask.iter().map(|p| p.resolved(CURVE_TOL)).filter(|p| p.closed && p.pts.len() >= 3).collect();
        mask.iter().flat_map(|p| &p.pts).for_each(|q| shown.add(*q));
        if self.holds(&b) || (!mask.is_empty() && self.holds(&shown)) {
            return (Some(im.clone()), false);
        }
        let area = vec![self.outline(&b, interval.max(0.01) / 2.0)];
        let mask = if mask.is_empty() { area } else { crate::shapes::boolean(&[mask, area], crate::shapes::BoolOp::Intersect) };
        ((!mask.is_empty()).then(|| ImageItem { mask, ..im.clone() }), true)
    }

    /// The stretches of a line inside the work area.
    pub(crate) fn clip_line(&self, pts: &[Pt]) -> Vec<Vec<Pt>> {
        let mut out: Vec<Vec<Pt>> = Vec::new();
        for w in pts.windows(2) {
            let (a, d) = (w[0], (w[1].x - w[0].x, w[1].y - w[0].y));
            let (mut t0, mut t1) = (0.0f64, 1.0f64);
            for (p, d, (lo, hi)) in [(a.x, d.0, self.x), (a.y, d.1, self.y)] {
                if d.abs() < 1e-12 {
                    if p < lo - 1e-6 || p > hi + 1e-6 {
                        t1 = -1.0;
                    }
                } else {
                    let (u, v) = ((lo - p) / d, (hi - p) / d);
                    t0 = t0.max(u.min(v));
                    t1 = t1.min(u.max(v));
                }
            }
            if t1 <= t0 {
                continue;
            }
            // whole ends stay exactly as drawn
            let at = |t: f64| if t <= 0.0 { w[0] } else if t >= 1.0 { w[1] } else { Pt::new(a.x + d.0 * t, a.y + d.1 * t) };
            let (from, to) = (at(t0), at(t1));
            match out.last_mut() {
                Some(l) if l[l.len() - 1].dist(from) < 1e-9 => l.push(to),
                _ => out.push(vec![from, to]),
            }
        }
        out
    }
}

/// Whether any part of an item lies inside the work area (design mm, 0..bed_w × 0..bed_h).
/// Items wholly outside it are parked there on purpose and never sent to the laser; of one partly outside, only the
/// part inside is sent (`WorkArea`).
pub fn in_work_area(item: &Item, machine: &Machine) -> bool {
    let area = WorkArea::of(machine);
    match item {
        Item::Vector(v) => v.paths.iter().any(|p| area.reaches(&path_bbox(&p.resolved(CURVE_TOL)))),
        Item::Image(im) => area.reaches(&im.bounds()),
    }
}

/// The box round what a job burns.
fn burned_box(job: &Job) -> Option<BBox> {
    let mut bb = BBox::empty();
    let mut pos = job.start;
    for sec in &job.sections {
        for mv in &sec.moves {
            if !mv.rapid && mv.power > 0.0 {
                bb.add(pos);
                bb.add(Pt::new(mv.x, mv.y));
            }
            pos = Pt::new(mv.x, mv.y);
        }
    }
    (!bb.is_empty()).then_some(bb)
}

/// Apply "Start From": shift every move so the chosen anchor of the burned
/// area (`whole`: of the whole design, when the job is only part of it) lands on the head position or the user origin.
/// Returns the shift.
fn place(job: &mut Job, machine: &Machine, whole: Option<BBox>) -> [f64; 2] {
    let Some((tx, ty)) = machine.start_from.target() else { return [0.0; 2] };
    let Some(bb) = whole.or_else(|| burned_box(job)) else { return [0.0; 2] };
    let mut from = machine.start_from;
    if turns_for_rotary(machine) {
        // the job was turned a quarter turn anticlockwise (`turned_for_rotary`), so the corner picked on the design is
        // the one before it: its top-left is the turned job's bottom-left (review, 2026-12-12)
        let (col, row) = (from.anchor.min(8) % 3, from.anchor.min(8) / 3);
        from.anchor = (2 - col) * 3 + row;
    }
    let (ax, ay) = from.anchor_of(bb.min_x, bb.min_y, bb.max_x, bb.max_y);
    let (dx, dy) = (tx - ax, ty - ay);
    // the head is already there, and goes back there afterwards so the job can be repeated
    if machine.start_from.mode == crate::machine::StartMode::Current {
        job.start = Pt::new(tx, ty);
    }
    for sec in &mut job.sections {
        sec.moves.shift(dx, dy);
    }
    [dx, dy]
}

// ---------------------------------------------------------------- line mode

/// Bands of this width (mm) are burned one after the other when cutting towards the smoke extractor.
const EXTRACTOR_BAND: f64 = 25.0;

/// Returns whether anything was left out for being outside the work area. `units`: which group each path belongs to.
/// `shared`: cut a line that two paths have within this many mm of each other only once.
fn plan_lines(b: &mut Builder, paths: &[Path], units: &[usize], layer: &Layer, area: &WorkArea, shared: Option<f64>) -> bool {
    let opt = b.optimize.clone();
    let mut cut = false;
    // a fixed cut direction: turn closed loops round to match (as seen on screen, from above)
    let oriented: Vec<Path> = paths
        .iter()
        .map(|p| {
            let want = match layer.cut_direction {
                CutDirection::Any => return p.clone(),
                CutDirection::Clockwise => 1.0,
                CutDirection::Anticlockwise => -1.0,
            };
            if !p.closed || p.pts.len() < 3 {
                return p.clone();
            }
            // shoelace with y pointing down: positive = clockwise on screen
            let n = p.pts.len();
            let a: f64 = (0..n).map(|i| { let (q, r) = (p.pts[i], p.pts[(i + 1) % n]); q.x * r.y - r.x * q.y }).sum();
            if a * want < 0.0 {
                Path { pts: p.pts.iter().take(1).chain(p.pts.iter().skip(1).rev()).copied().collect(), closed: true, nodes: None, own_tabs: p.own_tabs.clone() }
            } else {
                p.clone()
            }
        })
        .collect();
    // `whole`: the shapes as drawn, which say what's inside what; `paths`: what's left to cut of each, `of` which shape
    let whole = &oriented[..];
    let whole_boxes: Vec<BBox> = whole.iter().map(path_bbox).collect();
    let holds = |i: usize, j: usize| i != j && whole[i].closed && whole_boxes[i].contains(&whole_boxes[j]) && whole_boxes[i].area() > whole_boxes[j].area();
    let split = shared.map(|tol| crate::shared_cuts::once(whole, tol));
    let (pieces, of): (Vec<Path>, Vec<usize>) = match &split {
        Some(s) => s
            .pieces
            .iter()
            .map(|piece| {
                let (mut p, from) = (piece.path.clone(), &whole[piece.of]);
                // tabs stay where the whole shape has them
                if layer.tabs && from.closed != p.closed || layer.tabs && from.pts.len() != p.pts.len() {
                    let none = from.closed && layer.tabs_skip_inner && (0..whole.len()).any(|j| holds(j, piece.of));
                    let tabs = match &from.own_tabs {
                        Some(t) => t.clone(),
                        None if none => vec![],
                        None => crate::shared_cuts::auto_tabs(from, layer.tab_count as usize, layer.tab_size),
                    };
                    p.own_tabs = Some(crate::shared_cuts::tabs_on(&p.pts, &tabs));
                }
                (p, piece.of)
            })
            .unzip(),
        None => (whole.to_vec(), (0..whole.len()).collect()),
    };
    let paths = &pieces[..];
    // start points: sharp corners only (where a start / stop mark hides), if the shape has any
    let starts: Vec<Vec<usize>> = paths
        .iter()
        .map(|p| {
            let n = p.pts.len();
            if !layer.start_at_corners || !p.closed || n < 3 {
                return (0..n).collect();
            }
            let corners: Vec<usize> = (0..n)
                .filter(|&k| {
                    let (a, q, c) = (p.pts[(k + n - 1) % n], p.pts[k], p.pts[(k + 1) % n]);
                    let (u, v) = ((q.x - a.x, q.y - a.y), (c.x - q.x, c.y - q.y));
                    let (lu, lv) = (u.0.hypot(u.1), v.0.hypot(v.1));
                    if lu < 1e-9 || lv < 1e-9 {
                        return false;
                    }
                    // turn of 35° or more
                    (u.0 * v.0 + u.1 * v.1) / (lu * lv) < 35f64.to_radians().cos()
                })
                .collect();
            if corners.is_empty() { (0..n).collect() } else { corners }
        })
        .collect();
    let feed = layer.speed * 60.0;
    let power = active_power(layer);
    let n = paths.len();
    // a shape whose lines are all cut with its neighbors comes loose with the last of them, so they wait for its holes
    let mut frees: Vec<Vec<usize>> = vec![Vec::new(); whole.len()];
    for (&gone, with) in split.iter().flat_map(|s| &s.gone) {
        with.iter().for_each(|&w| frees[w].push(gone));
    }
    let gone_with = |g: usize, j: usize| split.as_ref().is_some_and(|s| s.gone[&g].contains(&j));
    let contains = |i: usize, j: usize| -> bool {
        let (i, j) = (of[i], of[j]);
        holds(i, j) || (i != j && frees[i].iter().any(|&g| holds(g, j) && !gone_with(g, j)))
    };
    // blocks[i] = how many un-cut paths sit inside path i (cut inner shapes first)
    let mut blocks: Vec<usize> = if opt.inner_first { (0..n).map(|i| (0..n).filter(|&j| contains(i, j)).count()).collect() } else { vec![0; n] };
    let mut done = vec![false; n];
    // Cut Optimization: which outline is next. By default the nearest; `rank` puts some ahead of others first.
    let towards = if opt.order == crate::model::CutOrder::Extractor { b.towards } else { None };
    let unit_of = |i: usize| units.get(of[i]).copied().unwrap_or(of[i]);
    let rank = |i: usize| -> (i64, usize) {
        let band = match towards {
            // `towards` points toward the extractor (e.g. rear = (0, -1)), so smaller dot = farther from extractor -> cut first
            Some(t) => {
                let w = &whole_boxes[of[i]];
                let c = Pt::new((w.min_x + w.max_x) / 2.0, (w.min_y + w.max_y) / 2.0);
                ((c.x * t.x + c.y * t.y) / EXTRACTOR_BAND).floor() as i64
            }
            None => 0,
        };
        (band, if opt.reduce_travel { 0 } else { i })
    };
    let pick = |pos: Pt, done: &[bool], blocks: &[usize], only: Option<usize>| -> Option<(usize, usize, bool, f64)> {
        let mut best: Option<(usize, usize, bool, f64)> = None; // (path, start idx, reversed, dist)
        let mut best_rank = (i64::MAX, usize::MAX);
        for i in 0..n {
            if done[i] || blocks[i] > 0 || only.map_or(false, |u| unit_of(i) != u) {
                continue;
            }
            let r = rank(i);
            if r > best_rank {
                continue;
            }
            let p = &paths[i];
            let cand: Option<(usize, usize, bool, f64)> = if !opt.reduce_travel {
                let k0 = starts[i].first().copied().unwrap_or(0);
                Some((i, k0, false, p.pts[k0].dist(pos)))
            } else if p.closed {
                let mut best_k: Option<(usize, usize, bool, f64)> = None;
                for &k in &starts[i] {
                    let d = p.pts[k].dist(pos);
                    if best_k.map_or(true, |c| d < c.3) {
                        best_k = Some((i, k, false, d));
                    }
                }
                best_k
            } else {
                let d0 = p.pts[0].dist(pos);
                let d1 = p.pts[p.pts.len() - 1].dist(pos);
                // what's left of a loop keeps the direction picked for it
                let fixed = whole[of[i]].closed && layer.cut_direction != CutDirection::Any;
                let (rev, d) = if d1 < d0 && !fixed { (true, d1) } else { (false, d0) };
                Some((i, 0, rev, d))
            };
            let Some(c) = cand else { continue };
            if r < best_rank || best.map_or(true, |bb| c.3 < bb.3) {
                best_rank = r;
                best = Some(c);
            }
        }
        best
    };
    let mut current_unit: Option<usize> = None;

    for _ in 0..n {
        let found = pick(b.pos, &done, &blocks, current_unit).or_else(|| pick(b.pos, &done, &blocks, None));
        let Some((i, k, rev, _)) = found.or_else(|| (0..n).find(|&i| !done[i]).map(|i| (i, 0, false, 0.0)))
        else {
            break;
        };
        if opt.order == crate::model::CutOrder::Group {
            current_unit = Some(unit_of(i));
        }
        done[i] = true;
        for j in 0..n {
            if !done[j] && contains(j, i) {
                blocks[j] = blocks[j].saturating_sub(1);
            }
        }
        let p = &paths[i];
        let inner = (0..whole.len()).any(|j| holds(j, of[i]));
        let mut seq: Vec<Pt> = if p.closed {
            let mut s: Vec<Pt> = p.pts[k..].iter().chain(p.pts[..k].iter()).copied().collect();
            s.push(s[0]);
            s
        } else if rev {
            p.pts.iter().rev().copied().collect()
        } else {
            p.pts.clone()
        };
        // overcut: carry a closed cut on past its start so the loop is sure to be through
        let perforate = layer.perforate && layer.perf_cut > 0.0 && layer.perf_skip > 0.0;
        // holding tabs: where they were placed by hand, else the layer's automatic ones. Without any of those (0 per shape)
        // a shape with none of its own is cut like one on a layer without tabs
        let own: &[Pt] = if layer.tabs { p.own_tabs.as_deref().unwrap_or_default() } else { &[] };
        let tabbed = layer.tabs && (layer.tab_count > 0 || !own.is_empty());
        let lead = p.closed && layer.lead_in > 0.0 && !tabbed && !perforate && seq.len() >= 3;
        // the waste side here: outside an outer outline, inside a hole
        let waste_dir = |at: Pt, tangent: (f64, f64)| -> (f64, f64) {
            let l = tangent.0.hypot(tangent.1).max(1e-12);
            let nl = (tangent.1 / l, -tangent.0 / l);
            let probe = Pt::new(at.x + nl.0 * 0.05, at.y + nl.1 * 0.05);
            let outward = if point_in(&p.pts, probe) { (-nl.0, -nl.1) } else { nl };
            if inner { (-outward.0, -outward.1) } else { outward }
        };
        let lead_from = lead.then(|| {
            // square to the edge at the start: the bisector of the two edges that meet there
            let (p0, a, c) = (seq[0], seq[seq.len() - 2], seq[1]);
            let (ti, to) = ((p0.x - a.x, p0.y - a.y), (c.x - p0.x, c.y - p0.y));
            let (li, lo) = (ti.0.hypot(ti.1).max(1e-12), to.0.hypot(to.1).max(1e-12));
            let w = waste_dir(p0, (ti.0 / li + to.0 / lo, ti.1 / li + to.1 / lo));
            Pt::new(p0.x + w.0 * layer.lead_in, p0.y + w.1 * layer.lead_in)
        });
        if p.closed && layer.overcut > 0.0 && !tabbed && !perforate {
            seq = with_overcut(seq, layer.overcut);
        }
        if let Some(from) = lead_from {
            if layer.lead_out {
                let n = seq.len();
                let (a, e) = (seq[n - 2], seq[n - 1]);
                let w = if layer.overcut > 0.0 { waste_dir(e, (e.x - a.x, e.y - a.y)) } else {
                    let l = from.dist(e).max(1e-12);
                    ((from.x - e.x) / l, (from.y - e.y) / l)
                };
                seq.push(Pt::new(e.x + w.0 * layer.lead_in, e.y + w.1 * layer.lead_in));
            }
            seq.insert(0, from);
        }
        // tabs split the cut (closed loop or open line) into burning and laser-off runs
        let want_tabs = layer.tabs && p.own_tabs.is_none() && layer.tab_count > 0 && layer.tab_size > 0.0 && !(p.closed && inner && layer.tabs_skip_inner);
        let runs: Vec<(bool, Vec<Pt>)> = if perforate {
            dash_runs(&seq, layer.perf_cut, layer.perf_skip)
        } else if !own.is_empty() && layer.tab_size > 0.0 {
            tabs_at(&seq, own.iter().map(|&t| Path::along(&seq, t).0), layer.tab_size, p.closed)
        } else if want_tabs {
            if p.closed {
                // place tabs from the shape's own first point so they don't move with the start point
                let off: f64 = p.pts[..=k].windows(2).map(|w| w[0].dist(w[1])).sum();
                tab_runs(&seq, off, layer.tab_count as usize, layer.tab_size)
            } else {
                tab_runs_open(&seq, layer.tab_count as usize, layer.tab_size)
            }
        } else {
            vec![(true, std::mem::take(&mut seq))]
        };
        let wobbled = |pts: Vec<Pt>| {
            if layer.wobble && layer.wobble_size > 0.0 && layer.wobble_step > 0.0 {
                wobble(&pts, layer.wobble_size / 2.0, layer.wobble_step)
            } else {
                pts
            }
        };
        // past the edge of the work area: only the stretches inside it, with travel moves between them
        let mut reach = path_bbox(p);
        let margin = if layer.wobble { layer.wobble_size.max(0.0) / 2.0 } else { 0.0 };
        runs.iter().flat_map(|(_, pts)| pts).for_each(|q| {
            reach.add(Pt::new(q.x - margin, q.y - margin));
            reach.add(Pt::new(q.x + margin, q.y + margin));
        });
        if !area.holds(&reach) {
            cut = true;
            for (_, pts) in runs.into_iter().filter(|(on, _)| *on) {
                for piece in area.clip_line(&wobbled(pts)) {
                    b.rapid(piece[0]);
                    for q in &piece[1..] {
                        b.cut(*q, power, feed);
                    }
                }
            }
            continue;
        }
        b.rapid(runs[0].1[0]);
        for (on, pts) in runs {
            if on {
                let pts = wobbled(pts);
                if pts[0].dist(b.pos) > 1e-9 {
                    b.cut(pts[0], 0.0, feed);
                }
                for q in &pts[1..] {
                    b.cut(*q, power, feed);
                }
            } else {
                for q in &pts[1..] {
                    b.cut(*q, 0.0, feed);
                }
            }
        }
    }
    cut
}

/// Overscan (mm) that lets the head reach `speed_mm_s` before the burn starts:
/// the acceleration distance v²/2a, plus a quarter for the controller's
/// look-ahead and half a millimeter, capped at 50 mm.
/// The shortest overscan a laser's driver allows for fill and picture rows at `speed_mm_s`, if it
/// has one: the run-up its manufacturer's own software uses (xTool Studio: X1 and P2 / P2S / P3). The
/// layer's Overscan can be longer, never shorter. `None`: no minimum, the layer's value rules.
pub fn min_overscan(machine: &Machine, speed_mm_s: f64) -> Option<f64> {
    crate::plugin::plugin_for(machine).min_overscan(machine, speed_mm_s)
}

pub fn auto_overscan(speed_mm_s: f64, accel_mm_s2: f64) -> f64 {
    let v = speed_mm_s.max(0.0);
    let a = accel_mm_s2.max(1.0);
    (v * v / (2.0 * a) * 1.25 + 0.5).min(50.0)
}

/// Even-odd point-in-polygon.
pub(crate) fn point_in(poly: &[Pt], p: Pt) -> bool {
    let n = poly.len();
    let mut inside = false;
    for i in 0..n {
        let (a, b) = (poly[i], poly[(i + 1) % n]);
        if (a.y > p.y) != (b.y > p.y) && p.x < a.x + (p.y - a.y) * (b.x - a.x) / (b.y - a.y) {
            inside = !inside;
        }
    }
    inside
}

/// Extend a closed loop (first point repeated at the end) by `over` mm along its start.
pub fn with_overcut(mut seq: Vec<Pt>, over: f64) -> Vec<Pt> {
    let loop_len: f64 = seq.windows(2).map(|w| w[0].dist(w[1])).sum();
    let mut left = over.min(loop_len);
    let n = seq.len();
    let mut i = 0;
    while left > 1e-9 && i + 1 < n {
        let (a, b) = (seq[i], seq[i + 1]);
        let d = a.dist(b);
        if d >= left {
            let t = left / d;
            seq.push(Pt::new(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t));
            break;
        }
        seq.push(b);
        left -= d;
        i += 1;
    }
    seq
}

/// Split a closed loop (`seq`, first point repeated at the end) into
/// alternating burn / skip runs, with `count` gaps of `size` mm spaced evenly
/// around it. `off` is how far along the original loop `seq` starts, so tab
/// positions depend on the shape, not on where the cut begins.
pub fn tab_runs(seq: &[Pt], off: f64, count: usize, size: f64) -> Vec<(bool, Vec<Pt>)> {
    let len: f64 = seq.windows(2).map(|w| w[0].dist(w[1])).sum();
    if len <= 0.0 || count == 0 || size * count as f64 * 2.0 >= len {
        return vec![(true, seq.to_vec())];
    }
    let step = len / count as f64;
    tabs_at(seq, (0..count).map(|i| ((i as f64 + 0.5) * step - off).rem_euclid(len)), size, true)
}

/// Split an open line into alternating burn / skip runs, with `count` gaps of `size` mm spaced evenly along it.
pub fn tab_runs_open(seq: &[Pt], count: usize, size: f64) -> Vec<(bool, Vec<Pt>)> {
    let len: f64 = seq.windows(2).map(|w| w[0].dist(w[1])).sum();
    if len <= 0.0 || count == 0 || size * count as f64 * 2.0 >= len {
        return vec![(true, seq.to_vec())];
    }
    let step = len / count as f64;
    tabs_at(seq, (0..count).map(|i| (i as f64 + 0.5) * step), size, false)
}

/// The same with the gaps' middles at `at` mm along `seq`.
fn tabs_at(seq: &[Pt], at: impl Iterator<Item = f64>, size: f64, closed: bool) -> Vec<(bool, Vec<Pt>)> {
    let len: f64 = seq.windows(2).map(|w| w[0].dist(w[1])).sum();
    if size >= len {
        return vec![(true, seq.to_vec())];
    }
    // gap intervals in seq's arc length; closed loops wrap past the end, open lines clamp to [0, len]
    let mut gaps: Vec<(f64, f64)> = Vec::new();
    for c in at {
        let (a, z) = (c - size / 2.0, c + size / 2.0);
        if !closed {
            let ca = a.max(0.0);
            let cz = z.min(len);
            if cz > ca {
                gaps.push((ca, cz));
            }
        } else if a < 0.0 {
            gaps.push((a + len, len));
            gaps.push((0.0, z));
        } else if z > len {
            gaps.push((a, len));
            gaps.push((0.0, z - len));
        } else {
            gaps.push((a, z));
        }
    }
    split_by_gaps(seq, gaps)
}

/// Perforation: burn `cut` mm, skip `skip` mm, all along the path.
pub fn dash_runs(seq: &[Pt], cut: f64, skip: f64) -> Vec<(bool, Vec<Pt>)> {
    let len: f64 = seq.windows(2).map(|w| w[0].dist(w[1])).sum();
    if len <= 0.0 || cut <= 0.0 || skip <= 0.0 {
        return vec![(true, seq.to_vec())];
    }
    let period = cut + skip;
    let mut gaps = Vec::new();
    let mut k = 0.0;
    while k * period + cut < len {
        gaps.push((k * period + cut, ((k + 1.0) * period).min(len)));
        k += 1.0;
    }
    split_by_gaps(seq, gaps)
}

/// Split a polyline into burn / skip runs, skipping the given arc-length intervals.
fn split_by_gaps(seq: &[Pt], mut gaps: Vec<(f64, f64)>) -> Vec<(bool, Vec<Pt>)> {
    let len: f64 = seq.windows(2).map(|w| w[0].dist(w[1])).sum();
    gaps.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    // cut points: every gap boundary, in order
    let in_gap = |d: f64| gaps.iter().any(|g| d > g.0 + 1e-9 && d < g.1 - 1e-9);
    let mut marks: Vec<f64> = gaps.iter().flat_map(|g| [g.0, g.1]).filter(|&d| d > 1e-9 && d < len - 1e-9).collect();
    marks.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mut runs: Vec<(bool, Vec<Pt>)> = Vec::new();
    let push = |runs: &mut Vec<(bool, Vec<Pt>)>, on: bool, q: Pt| match runs.last_mut() {
        Some((o, v)) if *o == on => v.push(q),
        Some((_, v)) => {
            let last = *v.last().unwrap();
            runs.push((on, vec![last, q]));
        }
        None => runs.push((on, vec![q])),
    };
    let mut d0 = 0.0;
    let mut mi = 0;
    let first_on = !in_gap(1e-6);
    runs.push((first_on, vec![seq[0]]));
    for w in seq.windows(2) {
        let (a, c) = (w[0], w[1]);
        let sl = a.dist(c);
        let d1 = d0 + sl;
        while mi < marks.len() && marks[mi] < d1 - 1e-9 {
            let t = if sl > 0.0 { (marks[mi] - d0) / sl } else { 0.0 };
            let q = Pt::new(a.x + (c.x - a.x) * t, a.y + (c.y - a.y) * t);
            // the piece ending at this mark is burning unless it lies inside a gap
            let mid = (marks[mi] + if mi > 0 { marks[mi - 1].max(d0) } else { d0 }) / 2.0;
            push(&mut runs, !in_gap(mid), q);
            mi += 1;
        }
        let from = if mi > 0 { marks[mi - 1].max(d0) } else { d0 };
        push(&mut runs, !in_gap((from + d1) / 2.0), c);
        d0 = d1;
    }
    runs.retain(|(_, v)| v.len() >= 2);
    runs
}

/// Galvo wobble: trace small circles while advancing along the path.
fn wobble(seq: &[Pt], r: f64, step: f64) -> Vec<Pt> {
    let mut out = Vec::new();
    let samples_per_loop = 16.0;
    let ds = step / samples_per_loop;
    let mut theta: f64 = 0.0;
    for w in seq.windows(2) {
        let (a, c) = (w[0], w[1]);
        let len = a.dist(c);
        let n = (len / ds).ceil().max(1.0) as usize;
        for i in 0..n {
            let t = i as f64 / n as f64;
            let cx = a.x + (c.x - a.x) * t;
            let cy = a.y + (c.y - a.y) * t;
            out.push(Pt::new(cx + r * theta.cos(), cy + r * theta.sin()));
            theta += std::f64::consts::TAU / samples_per_loop;
        }
    }
    if let Some(l) = seq.last() {
        out.push(Pt::new(l.x + r * theta.cos(), l.y + r * theta.sin()));
    }
    out
}

// ---------------------------------------------------------------- fill mode

fn plan_fill(b: &mut Builder, paths: &[Path], layer: &Layer) {
    if layer.fill_individually {
        // one shape (with its holes, and anything overlapping it) at a time, nearest next
        let mut groups = fill_groups(paths);
        while !groups.is_empty() {
            let at = b.pos;
            let (i, _) = groups
                .iter()
                .enumerate()
                .map(|(i, g)| (i, g.1.dist_to(at)))
                .min_by(|a, c| a.1.partial_cmp(&c.1).unwrap())
                .unwrap();
            let (g, _) = groups.swap_remove(i);
            fill_one(b, &g, layer);
        }
        return;
    }
    fill_one(b, paths, layer);
}

/// Fill each explicit group (or ungrouped object) together as one scan unit, nearest group next.
fn plan_fill_buckets(b: &mut Builder, buckets: &[Vec<Path>], layer: &Layer) {
    let mut pending: Vec<(&[Path], BBox)> = buckets
        .iter()
        .filter_map(|paths| {
            let mut bb = BBox::empty();
            for p in paths.iter().filter(|p| p.closed && p.pts.len() >= 3) {
                for &q in &p.pts {
                    bb.add(q);
                }
            }
            (!bb.is_empty()).then_some((paths.as_slice(), bb))
        })
        .collect();
    while !pending.is_empty() {
        let at = b.pos;
        let (i, _) = pending
            .iter()
            .enumerate()
            .map(|(i, g)| (i, g.1.dist_to(at)))
            .min_by(|a, c| a.1.partial_cmp(&c.1).unwrap())
            .unwrap();
        let (paths, _) = pending.swap_remove(i);
        fill_one(b, paths, layer);
    }
}

/// Closed shapes that touch or overlap (by bounding box) form one group, so
/// outlines keep their holes. Open paths are left out (fills ignore them).
pub fn fill_groups(paths: &[Path]) -> Vec<(Vec<Path>, BBox)> {
    let closed: Vec<&Path> = paths.iter().filter(|p| p.closed && p.pts.len() >= 3).collect();
    let boxes: Vec<BBox> = closed.iter().map(|p| path_bbox(p)).collect();
    let n = closed.len();
    let mut parent: Vec<usize> = (0..n).collect();
    fn root(p: &mut Vec<usize>, mut i: usize) -> usize {
        while p[i] != i {
            p[i] = p[p[i]];
            i = p[i];
        }
        i
    }
    let overlap = |a: &BBox, c: &BBox| a.min_x <= c.max_x && c.min_x <= a.max_x && a.min_y <= c.max_y && c.min_y <= a.max_y;
    // sweep in x so this stays fast with many shapes
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &c| boxes[a].min_x.partial_cmp(&boxes[c].min_x).unwrap());
    for (k, &i) in order.iter().enumerate() {
        for &j in &order[k + 1..] {
            if boxes[j].min_x > boxes[i].max_x {
                break;
            }
            if overlap(&boxes[i], &boxes[j]) {
                let (ri, rj) = (root(&mut parent, i), root(&mut parent, j));
                if ri != rj {
                    parent[ri] = rj;
                }
            }
        }
    }
    let mut groups: std::collections::BTreeMap<usize, (Vec<Path>, BBox)> = std::collections::BTreeMap::new();
    for i in 0..n {
        let r = root(&mut parent, i);
        let g = groups.entry(r).or_insert_with(|| (Vec::new(), BBox::empty()));
        g.0.push(closed[i].clone());
        g.1.add(Pt::new(boxes[i].min_x, boxes[i].min_y));
        g.1.add(Pt::new(boxes[i].max_x, boxes[i].max_y));
    }
    groups.into_values().collect()
}

fn fill_one(b: &mut Builder, paths: &[Path], layer: &Layer) {
    if layer.offset_fill {
        return plan_offset_fill(b, paths, layer);
    }
    fill_at(b, paths, layer, layer.scan_angle);
    if layer.crosshatch {
        fill_at(b, paths, layer, layer.scan_angle + 90.0);
    }
}

/// Rings for an offset fill: the outline pulled in by half an interval, then
/// by one more interval each time until nothing is left. Outermost ring first.
pub fn offset_rings(paths: &[Path], interval: f64) -> Vec<Vec<Path>> {
    let closed: Vec<Path> = paths.iter().filter(|p| p.closed && p.pts.len() >= 3).cloned().collect();
    let iv = interval.max(0.01);
    let mut rings = Vec::new();
    if closed.is_empty() {
        return rings;
    }
    let min_area = iv * iv * 0.25;
    let keep = |ps: Vec<Path>| -> Vec<Path> {
        ps.into_iter().filter(|p| p.pts.len() >= 3 && crate::geom::polygon_area(&p.pts).abs() > min_area).collect()
    };
    // each ring comes straight from the original outline (offsetting the
    // previous ring would compound its rounded corners and double the points
    // every time); a safety cap: 20 000 rings is 2 m of 0.1 mm interval
    for k in 0..20_000 {
        let ring = keep(crate::shapes::offset(&closed, -(iv / 2.0 + k as f64 * iv), true));
        if ring.is_empty() {
            break;
        }
        rings.push(ring);
    }
    rings
}

/// The layer's burning power (0..1): Tube 2's own power when only Tube 2 burns, else `power_max`.
fn active_power(layer: &Layer) -> f64 {
    let pct = if layer.laser_source == "2" { layer.power2.unwrap_or(layer.power_max) } else { layer.power_max };
    pct / 100.0
}

fn plan_offset_fill(b: &mut Builder, paths: &[Path], layer: &Layer) {
    let feed = layer.speed * 60.0;
    let power = active_power(layer);
    let mut rings = offset_rings(paths, layer.interval);
    if layer.offset_from_inside {
        rings.reverse();
    }
    for ring in rings {
        let mut todo: Vec<&Path> = ring.iter().collect();
        // nearest loop next, entered at its nearest point
        while !todo.is_empty() {
            let (mut bi, mut bk, mut bd) = (0, 0, f64::INFINITY);
            for (i, p) in todo.iter().enumerate() {
                for (k, q) in p.pts.iter().enumerate() {
                    let d = q.dist(b.pos);
                    if d < bd {
                        (bi, bk, bd) = (i, k, d);
                    }
                }
            }
            let p = todo.swap_remove(bi);
            let seq: Vec<Pt> = p.pts[bk..].iter().chain(p.pts[..=bk].iter()).copied().collect();
            if bd > layer.interval * 1.5 {
                b.rapid(seq[0]);
            } else {
                b.cut(seq[0], 0.0, feed); // step in to the next ring with the laser off
            }
            for q in &seq[1..] {
                b.cut(*q, power, feed);
            }
        }
    }
}

fn fill_at(b: &mut Builder, paths: &[Path], layer: &Layer, angle: f64) {
    let angle = b.scan_towards(angle);
    let closed: Vec<Vec<Pt>> = paths
        .iter()
        .filter(|p| p.closed && p.pts.len() >= 3)
        .map(|p| p.pts.iter().map(|q| rotate(*q, -angle)).collect())
        .collect();
    if closed.is_empty() {
        return;
    }
    let mut bb = BBox::empty();
    closed.iter().flatten().for_each(|p| bb.add(*p));
    let iv = layer.interval.max(0.01);
    let feed = layer.speed * 60.0;
    let power = active_power(layer);
    let ov = layer.overscan.max(0.0);
    let back = |x: f64, y: f64| rotate(Pt::new(x, y), angle);
    let near = (2.0 * ov + 4.0 * iv).max(5.0);
    let ramp = (layer.ramp && layer.ramp_length > 0.0).then(|| DistField::new(&closed, &bb, (iv.min(layer.ramp_length / 8.0)).max(0.02)));
    let pmin = (layer.ramp_min / 100.0).clamp(0.0, power);

    let mut y = bb.min_y + iv / 2.0;
    let mut flip = false;
    let mut xs: Vec<f64> = Vec::new();
    while y < bb.max_y {
        xs.clear();
        for poly in &closed {
            let n = poly.len();
            for i in 0..n {
                let a = poly[i];
                let c = poly[(i + 1) % n];
                if (a.y <= y && c.y > y) || (c.y <= y && a.y > y) {
                    xs.push(a.x + (y - a.y) * (c.x - a.x) / (c.y - a.y));
                }
            }
        }
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let mut segs: Vec<(f64, f64)> =
            xs.chunks_exact(2).map(|c| (c[0], c[1])).filter(|(a, c)| c - a > 1e-6).collect();
        if !segs.is_empty() {
            let rev = layer.bidir && flip;
            if rev {
                segs.reverse();
                segs.iter_mut().for_each(|s| *s = (s.1, s.0));
            }
            let dir = if rev { -1.0 } else { 1.0 };
            b.travel(back(segs[0].0 - dir * ov, y), feed, near);
            for &(s, e) in &segs {
                b.cut(back(s, y), 0.0, feed);
                match &ramp {
                    None => b.cut(back(e, y), power, feed),
                    Some(f) => {
                        // walk the scan line, changing power where the ramp level changes
                        let level = |x: f64| -> f64 {
                            let t = (f.dist(x, y) / layer.ramp_length).clamp(0.0, 1.0);
                            let p = pmin + (power - pmin) * t;
                            (p * 50.0).round() / 50.0 // 2 % steps keep the G-code small
                        };
                        let step = f.res;
                        let n = ((e - s).abs() / step).ceil().max(1.0) as usize;
                        let mut cur = level(s + (e - s) * 0.5 / n as f64);
                        for i in 1..n {
                            let x = s + (e - s) * i as f64 / n as f64;
                            let l = level(x + (e - s) * 0.5 / n as f64);
                            if (l - cur).abs() > 1e-9 {
                                b.cut(back(x, y), cur, feed);
                                cur = l;
                            }
                        }
                        b.cut(back(e, y), cur, feed);
                    }
                }
            }
            b.cut(back(segs[segs.len() - 1].1 + dir * ov, y), 0.0, feed);
            flip = !flip;
        }
        y += iv;
    }
}

/// Distance (mm) from points inside the fill to its nearest edge, on a grid
/// (exact Euclidean distance transform, Felzenszwalb & Huttenlocher).
pub struct DistField {
    x0: f64,
    y0: f64,
    w: usize,
    h: usize,
    pub res: f64,
    d: Vec<f32>,
}

impl DistField {
    pub fn new(polys: &[Vec<Pt>], bb: &BBox, res: f64) -> Self {
        // keep the grid to a few million cells
        let mut res = res;
        while ((bb.max_x - bb.min_x) / res) * ((bb.max_y - bb.min_y) / res) > 4.0e6 {
            res *= 1.25;
        }
        let x0 = bb.min_x - res;
        let y0 = bb.min_y - res;
        let w = ((bb.max_x - bb.min_x) / res).ceil() as usize + 3;
        let h = ((bb.max_y - bb.min_y) / res).ceil() as usize + 3;
        const INF: f64 = 1e20;
        // inside cells start at "infinity", outside cells are the seeds
        let mut g = vec![0.0f64; w * h];
        let mut xs: Vec<f64> = Vec::new();
        for r in 0..h {
            let yc = y0 + (r as f64 + 0.5) * res;
            xs.clear();
            for poly in polys {
                let n = poly.len();
                for i in 0..n {
                    let (a, c) = (poly[i], poly[(i + 1) % n]);
                    if (a.y <= yc && c.y > yc) || (c.y <= yc && a.y > yc) {
                        xs.push(a.x + (yc - a.y) * (c.x - a.x) / (c.y - a.y));
                    }
                }
            }
            xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
            for pair in xs.chunks_exact(2) {
                for c in 0..w {
                    let xc = x0 + (c as f64 + 0.5) * res;
                    if xc > pair[0] && xc < pair[1] {
                        g[r * w + c] = INF;
                    }
                }
            }
        }
        // squared EDT: columns, then rows
        let mut f = vec![0.0f64; w.max(h)];
        let mut out = vec![0.0f64; w.max(h)];
        for c in 0..w {
            for r in 0..h {
                f[r] = g[r * w + c];
            }
            edt1(&f[..h], &mut out[..h]);
            for r in 0..h {
                g[r * w + c] = out[r];
            }
        }
        for r in 0..h {
            f[..w].copy_from_slice(&g[r * w..r * w + w]);
            edt1(&f[..w], &mut out[..w]);
            g[r * w..r * w + w].copy_from_slice(&out[..w]);
        }
        // distance in mm from the cell center to the nearest outside cell center, less
        // half a cell so it measures to the edge between them
        let d = g.iter().map(|&v| ((v.sqrt() - 0.5).max(0.0) * res) as f32).collect();
        Self { x0, y0, w, h, res, d }
    }

    pub fn dist(&self, x: f64, y: f64) -> f64 {
        let c = (((x - self.x0) / self.res).floor() as isize).clamp(0, self.w as isize - 1) as usize;
        let r = (((y - self.y0) / self.res).floor() as isize).clamp(0, self.h as isize - 1) as usize;
        self.d[r * self.w + c] as f64
    }
}

/// 1-D squared distance transform of a sampled function (lower envelope of parabolas).
fn edt1(f: &[f64], d: &mut [f64]) {
    let n = f.len();
    if n == 0 {
        return;
    }
    let mut v = vec![0usize; n];
    let mut z = vec![0.0f64; n + 1];
    let mut k = 0usize;
    z[0] = f64::NEG_INFINITY;
    z[1] = f64::INFINITY;
    for q in 1..n {
        loop {
            let p = v[k];
            let s = ((f[q] + (q * q) as f64) - (f[p] + (p * p) as f64)) / (2.0 * (q as f64 - p as f64));
            if s <= z[k] && k > 0 {
                k -= 1;
                continue;
            }
            if s <= z[k] {
                // k == 0: replace the first parabola
                v[0] = q;
                z[0] = f64::NEG_INFINITY;
                z[1] = f64::INFINITY;
                break;
            }
            k += 1;
            v[k] = q;
            z[k] = s;
            z[k + 1] = f64::INFINITY;
            break;
        }
    }
    k = 0;
    for q in 0..n {
        while z[k + 1] < q as f64 {
            k += 1;
        }
        let p = v[k];
        d[q] = (q as f64 - p as f64).powi(2) + f[p];
    }
}

/// Clear every cell of the scan line at `y` whose center is outside the mask (even-odd, so holes in the mask stay clear).
pub fn mask_row(row: &mut [f32], y: f64, x0: f64, px_w: f64, polys: &[Vec<Pt>]) {
    let mut xs: Vec<f64> = Vec::new();
    for poly in polys {
        let n = poly.len();
        for i in 0..n {
            let (a, b) = (poly[i], poly[(i + 1) % n]);
            if (a.y <= y && b.y > y) || (b.y <= y && a.y > y) {
                xs.push(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y));
            }
        }
    }
    xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mut k = 0;
    let mut inside = false;
    for (c, v) in row.iter_mut().enumerate() {
        let x = x0 + (c as f64 + 0.5) * px_w;
        while k < xs.len() && xs[k] <= x {
            inside = !inside;
            k += 1;
        }
        if !inside {
            *v = 0.0;
        }
    }
}

/// Burned stretches of one scan line, left to right: (x from, x to, power).
/// Neighboring pixels of the same power merge into one stretch. With a dot
/// width, each block of burning is fired `dot` mm shorter (half off each end),
/// keeping at least a quarter of it so single dots still mark.
pub fn row_segments(row: &[f32], pw: &dyn Fn(f32) -> f64, x_at: &dyn Fn(usize) -> f64, dot: f64) -> Vec<(f64, f64, f64)> {
    let mut segs: Vec<(f64, f64, f64)> = Vec::new();
    let mut c = 0;
    while c < row.len() {
        let p = pw(row[c]);
        let s = c;
        while c < row.len() && pw(row[c]) == p {
            c += 1;
        }
        if p > 0.0 {
            segs.push((x_at(s), x_at(c), p));
        }
    }
    if dot <= 0.0 {
        return segs;
    }
    // trim only where burning meets blank (touching stretches form one block)
    let mut i = 0;
    while i < segs.len() {
        let mut j = i;
        while j + 1 < segs.len() && (segs[j + 1].0 - segs[j].1).abs() < 1e-9 {
            j += 1;
        }
        let (a, z) = (segs[i].0, segs[j].1);
        let len = z - a;
        let cut = (dot / 2.0).min(len * 0.375);
        segs[i].0 = a + cut;
        segs[j].1 = z - cut;
        i = j + 1;
    }
    segs.retain(|s| s.1 - s.0 > 1e-9);
    segs
}

#[cfg(test)]
mod keep_on_bed_tests {
    use super::*;
    use crate::machine::{Motion, RotaryAxis};

    fn job(ys: &[f64]) -> Job {
        let moves = ys.iter().map(|&y| Mv { x: 10.0, y, power: 1.0, feed: 1000.0, rapid: false }).collect();
        Job { sections: vec![Section { layer: Layer::default(), moves, depth: 0.0, repeat: 1 }], start: Pt::new(0.0, 0.0) }
    }
    fn ys(j: &Job) -> Vec<f64> {
        j.sections[0].moves.iter().map(|m| m.y).collect()
    }
    fn gantry(axis: RotaryAxis) -> Machine {
        let mut m = Machine { motion: Motion::Gantry, bed_w: 300.0, bed_h: 200.0, ..Machine::default() };
        m.rotary.enabled = true;
        m.rotary.axis = axis;
        m.rotary.object_diameter = 300.0 / std::f64::consts::PI; // 300 mm round: more than the bed's 200
        m
    }

    #[test]
    fn only_an_object_lying_front_to_back_turns_the_design() {
        let mut m = gantry(RotaryAxis::A);
        assert!(!turns_for_rotary(&m));
        m.motion = Motion::Galvo;
        assert!(!turns_for_rotary(&m));
        m.rotary.front_to_back = true;
        assert!(turns_for_rotary(&m));
        let v = crate::model::VectorItem { id: "a".into(), layer_id: "l".into(), name: String::new(), paths: vec![Path::new(vec![Pt::new(0.0, 0.0), Pt::new(30.0, 0.0), Pt::new(30.0, 10.0)], false)], group_id: None };
        let d = Doc { layers: vec![], items: vec![Item::Vector(v)], ..Doc::default() };
        let Item::Vector(t) = &turned_for_rotary(&d, m.bed_h).items[0] else { panic!() };
        let p: Vec<(f64, f64)> = t.paths[0].pts.iter().map(|q| (q.x, q.y)).collect();
        // the top-left corner goes to the front left, across becomes back along the object, down (round it) rightwards
        assert_eq!(p, vec![(0.0, 200.0), (0.0, 170.0), (10.0, 170.0)]);
    }

    #[test]
    fn a_job_that_fits_stays() {
        let m = gantry(RotaryAxis::A);
        let mut j = job(&[20.0, 180.0]);
        keep_on_bed(&mut j, &m);
        assert_eq!(ys(&j), vec![20.0, 180.0]);
    }

    #[test]
    fn an_a_axis_head_comes_back_onto_the_bed() {
        // the top edge low on a surface longer than the bed: the head would sit past the bed's end
        let m = gantry(RotaryAxis::A);
        let mut j = job(&[250.0, 290.0]);
        keep_on_bed(&mut j, &m);
        assert_eq!(ys(&j), vec![200.0, 240.0]);
    }

    #[test]
    fn a_y_port_run_ends_on_the_bed() {
        let mut m = gantry(RotaryAxis::Y);
        // one Y mm per surface mm: the head runs as far as the design is tall
        m.rotary.kind = crate::machine::RotaryKind::Roller;
        m.rotary.roller_diameter = m.rotary.object_diameter;
        m.rotary.y_steps_per_mm = 80.0;
        m.rotary.steps_per_rotation = 80.0 * 300.0;
        let mut j = job(&[150.0, 250.0]);
        keep_on_bed(&mut j, &m);
        let y = ys(&j);
        assert!((y[0] - 100.0).abs() < 1e-6 && (y[1] - 200.0).abs() < 1e-6, "{y:?}");
    }
}

/// A picture is prepared once for all its passes, and its rows are worked out on all the cores: each pass must still burn
/// exactly what it burns in a job of its own.
#[cfg(test)]
mod picture_pass_tests {
    use super::*;
    use crate::raster::GrayImage;

    fn burns(dither: Dither, angle: f64, step: f64, passes: u32, sharpen: f64, x: f64) -> Vec<Mv> {
        let (w, h) = (150, 110);
        let data = (0..w * h).map(|i| ((i % w) as f32 / 23.0).sin() * 0.3 + ((i / w) as f32 / 11.0).cos() * 0.2 + 0.5).collect();
        let mut store = ImageStore::new();
        store.insert("i".into(), GrayImage { w, h, data });
        let mask = vec![Path::new([(0.5, 0.2), (14.0, 1.0), (9.0, 10.5), (1.0, 8.0)].iter().map(|p| Pt::new(x + p.0, 50.0 + p.1)).collect(), true)];
        let im = ImageItem {
            id: "1".into(), layer_id: "a".into(), name: "p".into(), image_id: "i".into(), x, y: 50.0, w: 15.0, h: 11.0,
            brightness: 0.0, contrast: 0.0, gamma: 1.0, invert: false, black_point: 0.0, white_point: 1.0, sharpen, sharpen_radius: 0.3,
            mask, rotation: 10.0, skew: 0.0, flip_x: true, flip_y: false,
        };
        let layer = Layer { id: "a".into(), mode: LayerMode::Image, dither, passes, interval: 0.05, scan_angle: angle, angle_step: step, overscan: 0.0, ..Default::default() };
        let doc = Doc { layers: vec![layer], items: vec![Item::Image(im)], ..Default::default() };
        let job = plan(&doc, &crate::machine::presets().remove(0), &store).unwrap();
        // the burning strokes: where each starts and ends (the travel between passes differs from a job of its own)
        let moves: Vec<Mv> = job.sections.into_iter().flat_map(|s| s.moves.list().into_owned()).collect();
        moves.windows(2).filter(|w| w[1].power > 0.0).flat_map(|w| [w[0], w[1]]).collect()
    }

    #[test]
    fn each_pass_burns_what_it_would_on_its_own() {
        for (dither, sharpen) in [(Dither::Grayscale, 0.0), (Dither::Threshold, 0.0), (Dither::Grayscale, 0.7), (Dither::Floyd, 0.0), (Dither::Halftone, 0.0)] {
            for step in [0.0, 17.0] {
                let all = burns(dither, 6.0, step, 3, sharpen, 60.0);
                let own: Vec<Mv> = (0..3).flat_map(|k| burns(dither, 6.0 + k as f64 * step, 0.0, 1, sharpen, 60.0)).collect();
                assert!(all.len() > 1000 && all.len() == own.len(), "{dither:?} {step}: {} and {}", all.len(), own.len());
                assert!(all.iter().zip(&own).all(|(a, b)| (a.x, a.y, a.power) == (b.x, b.y, b.power)), "{dither:?} {step}");
            }
        }
    }

    #[test]
    fn relief_slices_at_one_angle_match_turning_by_a_full_circle() {
        // kept between passes one way, scanned again each pass the other
        let (kept, again) = (burns(Dither::Slices, 0.0, 0.0, 8, 0.0, 60.0), burns(Dither::Slices, 0.0, 360.0, 8, 0.0, 60.0));
        assert!(kept.len() > 1000 && kept.len() == again.len());
        assert!(kept.iter().zip(&again).all(|(a, b)| (a.x, a.y) == (b.x, b.y)));
    }

    #[test]
    fn relief_slices_turn_by_the_scan_angle() {
        // 17°, 34°, 51°…, whether or not the layer's own "every pass" turn is on
        let (slices, turned) = (burns(Dither::Slices, 17.0, 0.0, 4, 0.0, 60.0), burns(Dither::Slices, 17.0, 17.0, 4, 0.0, 60.0));
        assert!(slices.len() > 1000 && slices.len() == turned.len());
        assert!(slices.iter().zip(&turned).all(|(a, b)| (a.x, a.y) == (b.x, b.y)));
        let mut angles: Vec<i64> = vec![];
        for w in slices.chunks(2).filter(|w| (w[1].x - w[0].x).hypot(w[1].y - w[0].y) > 2.0) {
            let a = (w[1].y - w[0].y).atan2(w[1].x - w[0].x).to_degrees().rem_euclid(180.0).round() as i64;
            if !angles.contains(&a) { angles.push(a); }
        }
        let up: Vec<i64> = [17, 34, 51, 68].into(); // or the same the other way up, as Y points down
        assert!(angles == up || angles == up.iter().map(|a| 180 - a).collect::<Vec<_>>(), "{angles:?}");
    }
}

#[cfg(test)]
mod paging_tests {
    use super::*;
    use crate::raster::GrayImage;

    fn relief(dither: Dither, scan_angle: f64, angle_step: f64, sharpen: f64, masked: bool) -> (Doc, ImageStore) {
        let mut doc = Doc::default();
        let layer = |id: &str| Layer { id: id.into(), name: id.into(), mode: LayerMode::Image, dither, scan_angle, angle_step, passes: 5, interval: 0.05, bidir: true, overscan: 1.0, ..Default::default() };
        doc.layers.push(layer("a"));
        doc.layers.push(Layer { mode: LayerMode::Line, passes: 2, ..layer("cut") });
        doc.layers.push(Layer { bidir: false, dot_width: 0.02, ..layer("b") });
        let mask = if masked { vec![Path::new((0..40).map(|i| (i as f64 / 40.0 * std::f64::consts::TAU).sin_cos()).map(|(s, c)| Pt::new(105.0 + 4.0 * c, 104.0 + 3.0 * s)).collect(), true)] } else { vec![] };
        let pic = |layer: &str, x: f64| {
            Item::Image(ImageItem {
                id: format!("{layer}{x}"), layer_id: layer.into(), name: "p".into(), image_id: "g".into(), x, y: 100.0, w: 10.0, h: 8.0, brightness: 0.0, contrast: 0.0,
                gamma: 1.0, invert: false, black_point: 0.0, white_point: 1.0, sharpen, sharpen_radius: 0.3, mask: mask.clone(), rotation: 0.0, skew: 0.0, flip_x: false, flip_y: true,
            })
        };
        // two on one layer, so their passes take turns
        doc.items.extend([pic("a", 100.0), pic("a", 115.0), pic("b", 100.0)]);
        let sq = Path::new(vec![Pt::new(100.0, 100.0), Pt::new(110.0, 100.0), Pt::new(110.0, 110.0)], true);
        doc.items.push(Item::Vector(crate::model::VectorItem { id: "v".into(), layer_id: "cut".into(), name: "v".into(), paths: vec![sq], group_id: None }));
        let data = (0..64 * 64).map(|i| ((i % 64) as f32 / 64.0 * ((i / 64) as f32 / 40.0).sin().abs()).clamp(0.0, 1.0)).collect();
        (doc, ImageStore::from([("g".to_string(), GrayImage { w: 64, h: 64, data })]))
    }

    /// Fill and picture rows go towards the smoke extraction, whatever the scan angle (PiLight#236).
    #[test]
    fn rows_go_towards_the_smoke_extraction() {
        let went = |mode: LayerMode, scan_angle: f64, exhaust: &str| {
            let (mut doc, images) = relief(Dither::Jarvis, scan_angle, 0.0, 0.0, false);
            doc.layers.truncate(1);
            doc.layers[0].mode = mode;
            doc.layers[0].passes = 1;
            doc.layers[0].interval = 0.5;
            doc.items.truncate(1);
            if mode == LayerMode::Fill {
                let sq = Path::new(vec![Pt::new(100.0, 100.0), Pt::new(110.0, 100.0), Pt::new(110.0, 110.0), Pt::new(100.0, 110.0)], true);
                doc.items = vec![Item::Vector(crate::model::VectorItem { id: "v".into(), layer_id: "a".into(), name: "v".into(), paths: vec![sq], group_id: None })];
            }
            let machine = Machine { exhaust: exhaust.into(), ..Machine::default() };
            let job = plan_holding(&doc, &machine, &images, usize::MAX).unwrap().0;
            let mut lit: Vec<Pt> = Vec::new();
            for s in &job.sections {
                s.moves.iter().for_each(|m| if m.power > 0.0 { lit.push(Pt::new(m.x, m.y)) });
            }
            let (a, z) = (lit[0], lit[lit.len() - 1]);
            (z.x - a.x, z.y - a.y)
        };
        for mode in [LayerMode::Fill, LayerMode::Image] {
            assert!(went(mode, 0.0, "").1 > 5.0, "{mode:?}: from the rear, as always");
            assert!(went(mode, 0.0, "front").1 > 5.0 && went(mode, 180.0, "front").1 > 5.0, "{mode:?}");
            assert!(went(mode, 0.0, "rear").1 < -5.0 && went(mode, 180.0, "rear").1 < -5.0, "{mode:?}");
            assert!(went(mode, 0.0, "left").1 > 5.0, "{mode:?}: rows that run at it stay as they are");
            for angle in [90.0, 270.0] {
                assert!(went(mode, angle, "left").0 < -5.0 && went(mode, angle, "right").0 > 5.0, "{mode:?} {angle}");
            }
        }
    }

    /// A letter's hole stays empty when it's an object of its own (a LightBurn file of the user's, 2026-12-24).
    #[test]
    fn a_hole_that_is_its_own_object_stays_empty() {
        let sq = |id: &str, a: f64, z: f64| {
            let paths = vec![Path::new(vec![Pt::new(a, a), Pt::new(z, a), Pt::new(z, z), Pt::new(a, z)], true)];
            Item::Vector(crate::model::VectorItem { id: id.into(), layer_id: "l".into(), name: id.into(), paths, group_id: None })
        };
        for fill_individually in [false, true] {
            let layer = Layer { id: "l".into(), mode: LayerMode::Fill, interval: 0.5, fill_individually, ..Default::default() };
            let doc = Doc { layers: vec![layer], items: vec![sq("o", 100.0, 130.0), sq("hole", 110.0, 120.0)], ..Doc::default() };
            let job = plan_holding(&doc, &Machine::default(), &ImageStore::default(), usize::MAX).unwrap().0;
            let (mut at, mut lit, mut inside) = (Pt::new(0.0, 0.0), 0, 0);
            for v in job.sections.iter().flat_map(|s| s.moves.list().to_vec()) {
                if v.power > 0.0 {
                    lit += 1;
                    let mid = ((at.x + v.x) / 2.0, (at.y + v.y) / 2.0);
                    inside += (mid.0 > 110.0 && mid.0 < 120.0 && mid.1 > 110.0 && mid.1 < 120.0) as usize;
                }
                at = Pt::new(v.x, v.y);
            }
            assert!(lit > 60 && inside == 0, "{lit} burning, {inside} in the hole");
        }
    }

    /// Moves made as they're read are the moves as a list, bit for bit.
    #[test]
    fn paged_pictures_burn_as_listed_ones() {
        let mut m = crate::machine::presets().into_iter().find(|m| m.id == "commarker-cox").unwrap();
        m.z_axis = true;
        for (dither, angle, step, sharpen, masked, z) in [
            (Dither::Slices, 0.0, 0.0, 0.0, false, 0.0),
            (Dither::Slices, 6.0, 0.0, 0.0, true, 0.02),
            (Dither::Slices, 6.0, 17.0, 0.0, true, 0.0),
            (Dither::Grayscale, 0.0, 0.0, 0.0, true, 0.0),
            (Dither::Threshold, 30.0, 11.0, 0.5, false, 0.0),
            (Dither::Jarvis, 0.0, 0.0, 0.0, false, 0.02),
            (Dither::Jarvis, 12.0, 17.0, 0.0, false, 0.0),
        ] {
            let (mut doc, images) = relief(dither, angle, step, sharpen, masked);
            doc.layers.iter_mut().for_each(|l| l.z_step = z);
            let listed = plan_holding(&doc, &m, &images, usize::MAX).unwrap().0;
            // the first passes held, then none
            for hold in [0, 3000] {
                let paged = plan_holding(&doc, &m, &images, hold).unwrap().0;
                assert_eq!(listed.sections.len(), paged.sections.len());
                for (a, b) in listed.sections.iter().zip(&paged.sections) {
                    let bits = |m: &Moves| m.iter().map(|v| (v.x.to_bits(), v.y.to_bits(), v.power.to_bits(), v.feed.to_bits(), v.rapid)).collect::<Vec<_>>();
                    assert!(a.moves.len() > 0 && bits(&a.moves) == bits(&b.moves), "{dither:?} at {angle}°, held {hold}");
                    assert_eq!((a.moves.len(), a.moves.max_power(), a.depth), (b.moves.len(), b.moves.max_power(), b.depth));
                    assert_eq!(a.moves.iter().count(), a.moves.len());
                    let (f, l) = (b.moves.first().unwrap(), b.moves.last().unwrap());
                    assert_eq!((f.x, f.y), (a.moves.first().unwrap().x, a.moves.first().unwrap().y));
                    assert_eq!((l.x, l.y), (a.moves.iter().last().unwrap().x, a.moves.iter().last().unwrap().y));
                }
            }
        }
    }

    #[test]
    fn part_of_a_design_lands_where_the_whole_would_put_it() {
        let square = |id: &str, x: f64| -> Item {
            serde_json::from_value(serde_json::json!({ "kind": "vector", "id": id, "layerId": "a", "name": id, "paths": [{ "closed": true,
                "pts": [{ "x": x, "y": 50.0 }, { "x": x + 10.0, "y": 50.0 }, { "x": x + 10.0, "y": 60.0 }, { "x": x, "y": 60.0 }] }] }))
            .unwrap()
        };
        let layer = Layer { id: "a".into(), mode: LayerMode::Line, ..Default::default() };
        let whole = Doc { layers: vec![layer], items: vec![square("1", 20.0), square("2", 80.0)], ..Default::default() };
        let part = Doc { items: vec![square("2", 80.0)], left_out: vec![square("1", 20.0)], ..whole.clone() };
        let alone = Doc { left_out: vec![], ..part.clone() };
        let mut m = crate::machine::presets().remove(0);
        let left = |d: &Doc, m: &Machine| burned_box(&plan(d, m, &ImageStore::new()).unwrap()).unwrap();
        // where it's drawn: the same with or without the rest
        assert_eq!((left(&part, &m).min_x, left(&part, &m).max_x), (80.0, 90.0));
        for mode in [crate::machine::StartMode::User, crate::machine::StartMode::Current] {
            m.start_from = crate::machine::StartFrom { mode, anchor: 0, user_x: 100.0, user_y: 100.0, head_x: 100.0, head_y: 100.0, ..m.start_from };
            assert!((left(&whole, &m).min_x - 100.0).abs() < 1e-6);
            assert!((left(&part, &m).min_x - 160.0).abs() < 1e-6, "60 mm from the corner, as in the whole design");
            assert!((left(&part, &m).min_y - 100.0).abs() < 1e-6);
            assert!((left(&alone, &m).min_x - 100.0).abs() < 1e-6);
        }
    }

    #[test]
    fn placed_moves_move_together() {
        let (doc, images) = relief(Dither::Slices, 6.0, 0.0, 0.0, false);
        let m = crate::machine::presets().into_iter().find(|m| m.id == "commarker-cox").unwrap();
        for hold in [0, usize::MAX] {
            let mut s = plan_holding(&doc, &m, &images, hold).unwrap().0.sections.remove(0);
            let was = s.moves.list().into_owned();
            s.moves.shift(1.0, 2.0);
            s.moves.swap_axes();
            s.moves.half_turn(100.0, 50.0);
            s.moves.lead_with(Mv { x: 7.0, y: 8.0, power: 0.0, feed: 1.0, rapid: true });
            assert_eq!(s.moves.len(), was.len() + 1);
            assert_eq!((s.moves.first().unwrap().x, s.moves.last().unwrap().x), (7.0, 100.0 - (was.last().unwrap().y + 2.0)));
            for (a, b) in was.iter().zip(s.moves.iter().skip(1)) {
                assert_eq!((100.0 - (a.y + 2.0), 50.0 - (a.x + 1.0)), (b.x, b.y));
            }
        }
    }

    #[test]
    fn fill_groups_together_scans_one_group_at_a_time() {
        let sq = |id: &str, x: f64, y: f64, gid: Option<&str>| {
            let paths = vec![Path::new(
                vec![Pt::new(x, y), Pt::new(x + 10.0, y), Pt::new(x + 10.0, y + 10.0), Pt::new(x, y + 10.0)],
                true,
            )];
            Item::Vector(crate::model::VectorItem {
                id: id.into(),
                layer_id: "l".into(),
                name: id.into(),
                paths,
                group_id: gid.map(String::from),
            })
        };
        // Two groups separated across X (g1 at x=10..35, g2 at x=200..225), each with 2 side-by-side shapes
        let items = vec![
            sq("a1", 10.0, 20.0, Some("g1")),
            sq("a2", 25.0, 20.0, Some("g1")),
            sq("b1", 200.0, 20.0, Some("g2")),
            sq("b2", 215.0, 20.0, Some("g2")),
        ];
        // Count how many times the head crosses the midpoint x = 115 between g1 and g2 while burning
        let crossings = |fill_groups_together: bool, fill_individually: bool| -> usize {
            let layer = Layer {
                id: "l".into(),
                mode: LayerMode::Fill,
                interval: 1.0,
                fill_individually,
                fill_groups_together,
                ..Default::default()
            };
            let doc = Doc { layers: vec![layer], items: items.clone(), ..Doc::default() };
            let job = plan_holding(&doc, &Machine::default(), &ImageStore::default(), usize::MAX).unwrap().0;
            let mut side: Option<bool> = None;
            let mut count = 0;
            for mv in job.sections.iter().flat_map(|s| s.moves.list().to_vec()) {
                if mv.power > 0.0 {
                    let s = mv.x > 115.0;
                    if let Some(prev) = side {
                        if prev != s {
                            count += 1;
                        }
                    }
                    side = Some(s);
                }
            }
            count
        };
        // All-at-once scans across both groups on every row (many crossings)
        assert!(crossings(false, false) >= 8, "all-at-once scans across the gap on each row");
        // Fill groups together finishes all of g1 (both shapes together) before crossing ONCE to g2
        assert_eq!(crossings(true, false), 1, "fill_groups_together finishes one group before moving to the next");
        // Also verify internal group shapes ARE scanned together (crossing x=22.5 multiple times inside g1)
        let layer_grp = Layer {
            id: "l".into(),
            mode: LayerMode::Fill,
            interval: 1.0,
            fill_groups_together: true,
            ..Default::default()
        };
        let doc_grp = Doc { layers: vec![layer_grp], items, ..Doc::default() };
        let job_grp = plan_holding(&doc_grp, &Machine::default(), &ImageStore::default(), usize::MAX).unwrap().0;
        let mut g1_side: Option<bool> = None;
        let mut intra_group_crossings = 0;
        for mv in job_grp.sections.iter().flat_map(|s| s.moves.list().to_vec()) {
            if mv.power > 0.0 && mv.x < 100.0 {
                let s = mv.x > 22.5;
                if let Some(prev) = g1_side {
                    if prev != s {
                        intra_group_crossings += 1;
                    }
                }
                g1_side = Some(s);
            }
        }
        assert!(intra_group_crossings >= 8, "shapes inside the same group are scanned together on every row");
    }

    #[test]
    fn holding_tabs_work_on_open_lines() {
        use crate::model::VectorItem;
        let line = vec![Pt::new(0.0, 10.0), Pt::new(100.0, 10.0)];
        let runs = tab_runs_open(&line, 2, 4.0);
        let burns: Vec<_> = runs.iter().filter(|(on, _)| *on).collect();
        let skips: Vec<_> = runs.iter().filter(|(on, _)| !*on).collect();
        assert_eq!(burns.len(), 3);
        assert_eq!(skips.len(), 2);
        assert!((skips[0].1[0].x - 23.0).abs() < 1e-6 && (skips[0].1.last().unwrap().x - 27.0).abs() < 1e-6);
        assert!((skips[1].1[0].x - 73.0).abs() < 1e-6 && (skips[1].1.last().unwrap().x - 77.0).abs() < 1e-6);

        let open_item = Item::Vector(VectorItem {
            id: "grid".into(),
            layer_id: "l".into(),
            name: "grid".into(),
            paths: vec![Path::new(vec![Pt::new(10.0, 50.0), Pt::new(110.0, 50.0)], false)],
            group_id: None,
        });
        let layer = Layer { id: "l".into(), tabs: true, tab_count: 3, tab_size: 2.0, tabs_skip_inner: true, ..Default::default() };
        let doc = Doc { layers: vec![layer], items: vec![open_item], ..Default::default() };
        let m = Machine::default();
        let (job, _, _) = plan_holding(&doc, &m, &ImageStore::default(), usize::MAX).unwrap();
        let burn_count = job.sections[0].moves.list().iter().filter(|mv| !mv.rapid && mv.power > 0.0).count();
        assert_eq!(burn_count, 4, "3 tabs along an open line split it into 4 burn segments");
    }

    #[test]
    fn optimize_cut_order_modes() {
        use crate::model::{CutOrder, Optimize, VectorItem};
        let sq = |x: f64, y: f64, s: f64| Path::new(vec![Pt::new(x, y), Pt::new(x + s, y), Pt::new(x + s, y + s), Pt::new(x, y + s)], true);
        let first_burn_xy = |doc: &Doc, m: &Machine| -> (f64, f64) {
            let job = plan_holding(doc, m, &ImageStore::default(), usize::MAX).unwrap().0;
            let list = job.sections[0].moves.list();
            let mut prev = (job.start.x, job.start.y);
            for mv in list.iter() {
                if !mv.rapid && mv.power > 0.0 {
                    return prev;
                }
                prev = (mv.x, mv.y);
            }
            panic!("no burn moves");
        };
        let burn_starts = |doc: &Doc, m: &Machine| -> Vec<(f64, f64)> {
            let job = plan_holding(doc, m, &ImageStore::default(), usize::MAX).unwrap().0;
            let mut out = Vec::new();
            let mut prev_rapid = true;
            let mut prev = (job.start.x, job.start.y);
            for mv in job.sections[0].moves.list().iter() {
                if !mv.rapid && mv.power > 0.0 && prev_rapid {
                    out.push(prev);
                }
                prev_rapid = mv.rapid;
                prev = (mv.x, mv.y);
            }
            out
        };

        // 1. inner_first toggle: outer (0..100) vs inner (40..60), head starts at (0,0) (closest to outer)
        let nested_items = vec![
            Item::Vector(VectorItem { id: "outer".into(), layer_id: "l".into(), name: "outer".into(), paths: vec![sq(5.0, 5.0, 90.0)], group_id: None }),
            Item::Vector(VectorItem { id: "inner".into(), layer_id: "l".into(), name: "inner".into(), paths: vec![sq(40.0, 40.0, 20.0)], group_id: None }),
        ];
        let mut m = Machine::default();
        m.origin = crate::machine::Origin::RearLeft; // head starts at (0, 0)
        let d_in = Doc { layers: vec![Layer { id: "l".into(), ..Default::default() }], items: nested_items.clone(), optimize: Optimize { inner_first: true, ..Default::default() }, ..Default::default() };
        let d_out = Doc { layers: vec![Layer { id: "l".into(), ..Default::default() }], items: nested_items, optimize: Optimize { inner_first: false, ..Default::default() }, ..Default::default() };
        assert!(first_burn_xy(&d_in, &m).0 >= 39.0, "inner_first=true cuts inner hole first");
        assert!(first_burn_xy(&d_out, &m).0 <= 10.0, "inner_first=false allows cutting closer outer box first");

        // 2. order = Group: group A has boxes at x=10 and x=90; loose item B sits between at x=30.
        // In Layer mode, after x=10 the laser visits x=30 next; in Group mode it finishes group A (x=90) before x=30.
        let grp_items = vec![
            Item::Vector(VectorItem { id: "a1".into(), layer_id: "l".into(), name: "a1".into(), paths: vec![sq(10.0, 10.0, 5.0)], group_id: Some("A".into()) }),
            Item::Vector(VectorItem { id: "b1".into(), layer_id: "l".into(), name: "b1".into(), paths: vec![sq(30.0, 10.0, 5.0)], group_id: Some("B".into()) }),
            Item::Vector(VectorItem { id: "a2".into(), layer_id: "l".into(), name: "a2".into(), paths: vec![sq(90.0, 10.0, 5.0)], group_id: Some("A".into()) }),
        ];
        let d_layer = Doc { layers: vec![Layer { id: "l".into(), ..Default::default() }], items: grp_items.clone(), optimize: Optimize { order: CutOrder::Layer, ..Default::default() }, ..Default::default() };
        let d_group = Doc { layers: vec![Layer { id: "l".into(), ..Default::default() }], items: grp_items, optimize: Optimize { order: CutOrder::Group, ..Default::default() }, ..Default::default() };
        let s_layer = burn_starts(&d_layer, &m);
        let s_group = burn_starts(&d_group, &m);
        assert!(s_layer[1].0 < 50.0, "Layer mode cuts nearest (x=30) second");
        assert!(s_group[1].0 > 80.0, "Group mode finishes group A (x=90) before moving to group B");

        // 3. order = Extractor (rear -> y=0): shape at y=200 (front) cut before shape at y=10 (rear) even though head starts at (0,0)
        let ext_items = vec![
            Item::Vector(VectorItem { id: "rear".into(), layer_id: "l".into(), name: "rear".into(), paths: vec![sq(10.0, 10.0, 10.0)], group_id: None }),
            Item::Vector(VectorItem { id: "front".into(), layer_id: "l".into(), name: "front".into(), paths: vec![sq(10.0, 200.0, 10.0)], group_id: None }),
        ];
        let d_ext = Doc { layers: vec![Layer { id: "l".into(), ..Default::default() }], items: ext_items, optimize: Optimize { order: CutOrder::Extractor, extractor_side: "rear".into(), ..Default::default() }, ..Default::default() };
        assert!(first_burn_xy(&d_ext, &m).1 > 150.0, "Extractor=rear cuts front-most shape first, progressing toward rear extractor");
        // not on a rotary, and a side left over from before counts only in this order
        let mut turning = m.clone();
        turning.rotary.enabled = true;
        let at = |m: &Machine, o: Optimize| unplaced(&Doc { optimize: o, ..d_ext.clone() }, m, &ImageStore::default(), usize::MAX).unwrap().0.sections[0].moves.list().iter().find(|v| !v.rapid && v.power > 0.0).unwrap().y;
        assert!(at(&turning, d_ext.optimize.clone()) < 50.0);
        assert!(at(&m, Optimize { extractor_side: "rear".into(), ..Default::default() }) < 50.0);
        assert!(at(&m, Optimize { order: CutOrder::Extractor, ..Default::default() }) > 150.0, "no side set: the rear");

        // 4. reduce_travel = false preserves original document order even when 2nd item is closer to origin
        let ord_items = vec![
            Item::Vector(VectorItem { id: "far".into(), layer_id: "l".into(), name: "far".into(), paths: vec![sq(200.0, 10.0, 10.0)], group_id: None }),
            Item::Vector(VectorItem { id: "near".into(), layer_id: "l".into(), name: "near".into(), paths: vec![sq(10.0, 10.0, 10.0)], group_id: None }),
        ];
        let d_ord = Doc { layers: vec![Layer { id: "l".into(), ..Default::default() }], items: ord_items, optimize: Optimize { reduce_travel: false, ..Default::default() }, ..Default::default() };
        assert!(first_burn_xy(&d_ord, &m).0 > 150.0, "reduce_travel=false cuts items in document order");
    }

    #[test]
    fn shared_lines_are_cut_once() {
        use crate::model::{Optimize, VectorItem};
        let sq = |x: f64, y: f64, s: f64| Path::new(vec![Pt::new(x, y), Pt::new(x + s, y), Pt::new(x + s, y + s), Pt::new(x, y + s)], true);
        let item = |id: usize, layer: &str, p: Path| Item::Vector(VectorItem { id: id.to_string(), layer_id: layer.into(), name: String::new(), paths: vec![p], group_id: None });
        // burning stretches, in order
        let burns = |layers: Vec<Layer>, items: Vec<Item>, o: Optimize| -> Vec<(Pt, Pt)> {
            let job = plan_holding(&Doc { layers, items, optimize: o, ..Default::default() }, &Machine::default(), &ImageStore::default(), usize::MAX).unwrap().0;
            let (mut out, mut at) = (Vec::new(), job.start);
            for s in &job.sections {
                for v in s.moves.list().iter() {
                    let to = Pt::new(v.x, v.y);
                    if !v.rapid && v.power > 0.0 {
                        out.push((at, to));
                    }
                    at = to;
                }
            }
            out
        };
        let len = |b: &[(Pt, Pt)]| b.iter().map(|(p, q)| p.dist(*q)).sum::<f64>();
        let l = |id: &str| Layer { id: id.into(), ..Default::default() };
        let on = || Optimize { shared_once: true, ..Default::default() };
        let two = |b: &str| vec![item(1, "l", sq(10.0, 10.0, 20.0)), item(2, b, sq(30.0, 10.0, 20.0))];
        assert!((len(&burns(vec![l("l")], two("l"), Optimize::default())) - 160.0).abs() < 1e-6, "off unless it's turned on");
        assert!((len(&burns(vec![l("l")], two("l"), on())) - 140.0).abs() < 1e-6);
        assert!((len(&burns(vec![l("l"), l("m")], two("m"), on())) - 160.0).abs() < 1e-6, "not between layers");
        // tabs: the first keeps its four, the second the three that aren't on the shared line
        let tabs = Layer { tabs: true, tab_count: 4, tab_size: 1.0, ..l("l") };
        assert!((len(&burns(vec![tabs], two("l"), on())) - (140.0 - 7.0)).abs() < 1e-6);
        // the way round stays as picked: the second's three sides run clockwise, also when the other end is nearer
        let round = Layer { cut_direction: CutDirection::Clockwise, ..l("l") };
        assert!(burns(vec![round], two("l"), on()).iter().any(|(p, q)| p.y == 10.0 && q.y == 10.0 && p.x == 30.0 && q.x == 50.0));
        // holes come before the lines that free the part round them, also when its neighbors have those lines
        let mut grid: Vec<Item> = (0..9).filter(|i| *i != 4).map(|i| item(i, "l", sq(10.0 + (i % 3) as f64 * 20.0, 10.0 + (i / 3) as f64 * 20.0, 20.0))).collect();
        grid.push(item(4, "l", sq(30.0, 30.0, 20.0)));
        grid.push(item(9, "l", sq(38.0, 38.0, 4.0)));
        let b = burns(vec![l("l")], grid, on());
        assert!((len(&b) - (480.0 + 16.0)).abs() < 1e-6);
        let hole = b.iter().rposition(|(p, _)| p.x > 37.0 && p.x < 43.0 && p.y > 37.0 && p.y < 43.0).unwrap();
        let side = |p: &Pt| p.x > 29.9 && p.x < 50.1 && p.y > 29.9 && p.y < 50.1;
        let freed = b.iter().rposition(|(p, q)| side(p) && side(q) && p.dist(*q) > 10.0).unwrap();
        assert!(hole < freed);
    }
}
