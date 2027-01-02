//! Document model shared by the UI (via serde/JSON) and the CAM pipeline.
//!
//! Design coordinates are millimeters with the origin at the top-left of the
//! work area and Y pointing *down* (the same as the screen). Conversion to the
//! machine's coordinate system happens only when G-code is emitted.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Pt {
    pub x: f64,
    pub y: f64,
}

impl Pt {
    pub fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }
    pub fn dist(self, o: Pt) -> f64 {
        ((self.x - o.x).powi(2) + (self.y - o.y).powi(2)).sqrt()
    }
}

/// A Bézier anchor. `in`/`out` are absolute control points; a segment
/// between two nodes is straight when both facing handles are absent.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct CurveNode {
    pub x: f64,
    pub y: f64,
    #[serde(default, rename = "in", skip_serializing_if = "Option::is_none")]
    pub cin: Option<Pt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub out: Option<Pt>,
    #[serde(default)]
    pub smooth: bool,
}

/// A path. `pts` is always present (a flattened polyline, used for display
/// and hit-testing). When `nodes` is present it is the true geometry and is
/// re-flattened at output precision by [`Path::resolved`].
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Path {
    pub pts: Vec<Pt>,
    pub closed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nodes: Option<Vec<CurveNode>>,
    /// where its holding tabs go, if they were placed by hand (`VectorItem`'s `tabs`): none of the layer's automatic ones
    #[serde(skip)]
    pub own_tabs: Option<Vec<Pt>>,
}

impl Path {
    pub fn new(pts: Vec<Pt>, closed: bool) -> Self {
        Self { pts, closed, nodes: None, own_tabs: None }
    }

    /// Polyline version of this path with curves flattened to within `tol` mm.
    pub fn resolved(&self, tol: f64) -> Path {
        let flat = match &self.nodes {
            Some(n) if n.len() >= 2 => Path::new(flatten_nodes(n, self.closed, tol), self.closed),
            _ => Path::new(self.pts.clone(), self.closed),
        };
        Path { own_tabs: self.own_tabs.clone(), ..flat }
    }

    /// The nearest point to `p` on a closed outline: how far along it (mm from its first point), and how far off `p` is.
    pub fn along(pts: &[Pt], p: Pt) -> (f64, f64) {
        let (mut best, mut walked) = ((0.0, f64::INFINITY), 0.0);
        for i in 0..pts.len() {
            let (a, b) = (pts[i], pts[(i + 1) % pts.len()]);
            let len = a.dist(b);
            let t = if len > 0.0 { (((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (len * len)).clamp(0.0, 1.0) } else { 0.0 };
            let off = Pt::new(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t).dist(p);
            if off < best.1 {
                best = (walked + t * len, off);
            }
            walked += len;
        }
        best
    }
}

/// Flatten Bézier nodes adaptively (recursive subdivision on flatness).
pub fn flatten_nodes(nodes: &[CurveNode], closed: bool, tol: f64) -> Vec<Pt> {
    let n = nodes.len();
    let mut out = vec![Pt::new(nodes[0].x, nodes[0].y)];
    let segs = if closed { n } else { n - 1 };
    for i in 0..segs {
        let a = nodes[i];
        let b = nodes[(i + 1) % n];
        let p0 = Pt::new(a.x, a.y);
        let p3 = Pt::new(b.x, b.y);
        if a.out.is_none() && b.cin.is_none() {
            out.push(p3);
            continue;
        }
        let p1 = a.out.unwrap_or(p0);
        let p2 = b.cin.unwrap_or(p3);
        subdivide(p0, p1, p2, p3, tol, 0, &mut out);
    }
    if closed && out.len() > 1 {
        out.pop(); // closing point repeats the first
    }
    out
}

fn subdivide(p0: Pt, p1: Pt, p2: Pt, p3: Pt, tol: f64, depth: u32, out: &mut Vec<Pt>) {
    let dx = p3.x - p0.x;
    let dy = p3.y - p0.y;
    let len = (dx * dx + dy * dy).sqrt().max(1e-12);
    let d1 = ((p1.x - p0.x) * dy - (p1.y - p0.y) * dx).abs() / len;
    let d2 = ((p2.x - p0.x) * dy - (p2.y - p0.y) * dx).abs() / len;
    let short = p0.dist(p1) + p1.dist(p2) + p2.dist(p3) < tol;
    if depth >= 16 || short || d1.max(d2) <= tol {
        out.push(p3);
        return;
    }
    let mid = |a: Pt, b: Pt| Pt::new((a.x + b.x) / 2.0, (a.y + b.y) / 2.0);
    let (p01, p12, p23) = (mid(p0, p1), mid(p1, p2), mid(p2, p3));
    let (p012, p123) = (mid(p01, p12), mid(p12, p23));
    let m = mid(p012, p123);
    subdivide(p0, p01, p012, m, tol, depth + 1, out);
    subdivide(m, p123, p23, p3, tol, depth + 1, out);
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LayerMode {
    Line,
    Fill,
    Image,
    /// shown on the design (guides, jigs, notes), never burned; Frame traces it (`frameOutput` in src/lib/actions/laser.ts)
    Tool,
    /// dots inside a piece of crystal, in a job of its own (`crate::crystal`)
    Inner,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Dither {
    Threshold,
    Floyd,
    Atkinson,
    Jarvis,
    Stucki,
    Ordered,
    Grayscale,
    /// newsprint dots on an angled grid (cell size / angle on the layer)
    Halftone,
    /// relief ("3D slice"): the layer's passes are depth slices; pass k burns, on/off, only where the
    /// picture is darker than k / passes, so black is burned every pass and white never
    Slices,
}

/// Which way closed cuts go round (as seen on screen, from above).
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CutDirection {
    #[default]
    Any,
    Clockwise,
    Anticlockwise,
}

/// A layer's own galvo delays (µs), for the delay test: each one set replaces the laser's.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct GalvoDelays {
    pub laser_on: Option<f64>,
    pub laser_off: Option<f64>,
    pub polygon: Option<f64>,
}

/// Cut settings live on the layer. Units are always explicit in the name.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Layer {
    pub id: String,
    pub name: String,
    pub color: String,
    pub mode: LayerMode,
    /// mm/s
    pub speed: f64,
    /// percent 0..100
    pub power_max: f64,
    /// percent 0..100 (grayscale images use the min..max range)
    pub power_min: f64,
    /// percent: the power in corners, where the head slows down, on controllers that change it with the speed (Ruida:
    /// minimum power, `crate::ruida_job`). None: `power_max` everywhere
    pub corner_power: Option<f64>,
    /// the second tube's own two, percent, on a layer that burns with both (`laser_source` "both"). None: as the first's
    pub power2: Option<f64>,
    pub corner_power2: Option<f64>,
    pub passes: u32,
    /// line interval for fill/image, mm
    pub interval: f64,
    /// fill scan angle, degrees
    pub scan_angle: f64,
    pub dither: Dither,
    pub bidir: bool,
    /// mm of laser-off run-out at each end of a scan line (layers from before 2026-12-02, or when
    /// `overscan_pct` is unset)
    pub overscan: f64,
    /// Overscan as a percentage of the speed, as LightBurn: run-out mm = speed (mm/s) × % / 100
    /// (2.5 % at 300 mm/s = 7.5 mm). New layers use it (default 2.5); when set it wins over `overscan`.
    pub overscan_pct: Option<f64>,
    /// old "Auto" overscan (dropped 2026-12-02): read from old files, ignored
    pub overscan_auto: bool,
    pub air_assist: bool,
    /// air assist strength, percent (lasers that set it per layer, e.g. the xTool X1; others are on/off)
    pub air_level: f64,
    /// values of the laser's own layer fields (`Machine::custom_fields`), by key; missing ones take the field's default
    pub custom: std::collections::BTreeMap<String, f64>,
    pub enabled: bool,
    // ---- galvo / fiber / MOPA ----
    pub frequency_khz: f64,
    pub pulse_ns: f64,
    /// Inner Engraving: how long the laser fires for each dot, µs
    pub dot_time: f64,
    /// which source burns this layer on lasers with two (xTool F2 Ultra: "" or "mopa" = MOPA, "diode"; BSL cards with
    /// a source output: "ir" = infrared, else blue)
    pub laser_source: String,
    pub wobble: bool,
    pub wobble_size: f64,
    pub wobble_step: f64,
    /// galvo delays for this layer alone (µs; unset = the laser's). Only the delay test burns with these.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub galvo_delays: Option<GalvoDelays>,
    /// this layer's own scanning offset, mm (unset = the laser's table). Only the scanning offset test burns with it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scan_shift: Option<f64>,
    // ---- holding tabs (line mode) ----
    /// leave small uncut bridges so parts stay in the sheet
    pub tabs: bool,
    /// bridges per closed shape
    pub tab_count: u32,
    /// bridge width along the cut, mm
    pub tab_size: f64,
    /// no bridges on shapes inside other shapes (holes may drop out)
    pub tabs_skip_inner: bool,
    /// a Cut layer (the interface's type; `mode` is Line): only these are moved for the kerf
    pub cut: bool,
    /// Cut layers: how far cuts move out to the waste side, mm (LightBurn's Kerf offset: half the width the beam burns
    /// away); negative = the other way, 0 = on the line (`crate::kerf`)
    pub kerf_offset: f64,
    /// carry closed cuts this many mm past their start (not with tabs / perforation)
    pub overcut: f64,
    /// start closed cuts at sharp corners, where the start mark hides
    pub start_at_corners: bool,
    /// fixed direction for closed cuts (Any = the way each shape was drawn)
    pub cut_direction: CutDirection,
    /// lead-in: start closed cuts this many mm out in the waste (outside a
    /// part, inside a hole) and come in square to the edge; 0 = off
    pub lead_in: f64,
    /// leave the same way at the end
    pub lead_out: bool,
    /// plasma cutters: kerf, side, heights and pierce (none: `crate::plasma::cut_for`)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plasma: Option<crate::plasma::PlasmaCut>,
    /// blade cutters: blade offset, overcut and weeding box (`crate::blade`)
    pub blade: crate::blade::BladeCut,
    /// perforation: dashed cuts
    pub perforate: bool,
    /// mm burned per dash
    pub perf_cut: f64,
    /// mm skipped between dashes
    pub perf_skip: f64,
    // ---- fill mode ----
    /// second fill pass at 90° to the first
    pub crosshatch: bool,
    /// fill by tracing inward outlines (one per interval) instead of scan lines
    pub offset_fill: bool,
    /// offset pattern: burn the innermost outline first and work out to the edge
    pub offset_from_inside: bool,
    /// turn the scan angle this many degrees on each further pass (deep engraving)
    pub angle_step: f64,
    /// fill each shape (with its holes) on its own, nearest next, instead of
    /// scanning across all of them at once
    pub fill_individually: bool,
    /// fill each grouped object together, nearest group next (mutually exclusive with `fill_individually`;
    /// when both are false, the entire layer is scanned together)
    #[serde(default)]
    pub fill_groups_together: bool,
    /// focus offset for this layer, mm deeper into the material (machines with a Z axis)
    pub z_offset: f64,
    /// lower the focus by `z_step` after every this many passes (thick cuts: 1; a relief keeps in focus
    /// as it deepens with a step every few slices)
    pub z_every: u32,
    /// lower the focus this much after every pass (thick cuts)
    pub z_step: f64,
    /// fill + line: trace the outlines after filling, at their own speed / power
    pub outline: bool,
    /// mm/s
    pub outline_speed: f64,
    /// percent
    pub outline_power: f64,
    /// ramp: power rises from `ramp_min` % at the fill's edges to full over
    /// `ramp_length` mm — sloped walls (rubber stamps, stronger raised edges)
    pub ramp: bool,
    pub ramp_length: f64,
    pub ramp_min: f64,
    // ---- image mode ----
    /// dot-width correction, mm: each burned run is fired this much shorter,
    /// so a beam wider than the line interval doesn't darken the picture
    pub dot_width: f64,
    // ---- image mode: halftone ----
    /// dot cell size, mm (25.4 / lines per inch)
    pub halftone_cell: f64,
    /// screen angle, degrees
    pub halftone_angle: f64,
    // ---- cleaning between a relief's slices ----
    /// The relief layer this one cleans: it runs after every `clean_every` of its slices (and after the last) instead
    /// of on its own. Set for a sub-layer as its job is made (src/lib/subLayers.ts), never saved.
    pub cleans: String,
    pub clean_every: u32,
    /// clean the whole picture each time, not only what the slices since the last clean burned
    pub clean_whole: bool,
}

impl Layer {
    /// Whether a job burns this layer: switched on, and not a Tool layer.
    pub fn burns(&self) -> bool {
        self.enabled && self.mode != LayerMode::Tool
    }

    /// How far the scan turns from one pass to the next. The slices of a relief always turn, by the scan angle itself
    /// (17°, 34°, 51°…): all at one angle, their lines add up to ridges (the user, 2027-01-02).
    pub fn turn(&self) -> f64 {
        if self.angle_step == 0.0 && self.mode == LayerMode::Image && self.dither == Dither::Slices { self.scan_angle } else { self.angle_step }
    }
}

impl Default for Layer {
    fn default() -> Self {
        Self {
            id: "L0".into(),
            name: "Cut".into(),
            color: "#ff3d1a".into(),
            mode: LayerMode::Line,
            speed: 10.0,
            power_max: 80.0,
            power_min: 0.0,
            corner_power: None,
            power2: None,
            corner_power2: None,
            passes: 1,
            interval: 0.1,
            scan_angle: 0.0,
            dither: Dither::Jarvis,
            bidir: true,
            overscan: 2.5,
            overscan_pct: None,
            overscan_auto: false,
            air_assist: true,
            air_level: 100.0,
            custom: Default::default(),
            enabled: true,
            frequency_khz: 30.0,
            pulse_ns: 200.0,
            dot_time: 200.0,
            laser_source: String::new(),
            wobble: false,
            wobble_size: 0.3,
            wobble_step: 0.1,
            galvo_delays: None,
            scan_shift: None,
            tabs: false,
            tab_count: 4,
            tab_size: 0.5,
            tabs_skip_inner: true,
            crosshatch: false,
            offset_fill: false,
            offset_from_inside: false,
            angle_step: 0.0,
            fill_individually: false,
            fill_groups_together: false,
            z_offset: 0.0,
            z_step: 0.0,
            z_every: 1,
            outline: false,
            outline_speed: 20.0,
            outline_power: 40.0,
            ramp: false,
            ramp_length: 1.0,
            ramp_min: 0.0,
            dot_width: 0.0,
            halftone_cell: 0.8,
            halftone_angle: 45.0,
            cleans: String::new(),
            clean_every: 0,
            clean_whole: false,
            cut: false,
            kerf_offset: 0.0,
            overcut: 0.0,
            start_at_corners: false,
            cut_direction: CutDirection::Any,
            lead_in: 0.0,
            lead_out: true,
            plasma: Default::default(),
            blade: Default::default(),
            perforate: false,
            perf_cut: 2.0,
            perf_skip: 1.0,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", from = "VectorItemFile")]
pub struct VectorItem {
    pub id: String,
    pub layer_id: String,
    #[serde(default)]
    pub name: String,
    pub paths: Vec<Path>,
    #[serde(default)]
    pub group_id: Option<String>,
}

/// A vector object as the page and project files have it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VectorItemFile {
    id: String,
    layer_id: String,
    #[serde(default)]
    name: String,
    paths: Vec<Path>,
    #[serde(default)]
    group_id: Option<String>,
    /// holding tabs placed by hand, on or near its outlines (none at all: the layer's automatic ones)
    #[serde(default)]
    tabs: Option<Vec<Pt>>,
}

impl From<VectorItemFile> for VectorItem {
    fn from(f: VectorItemFile) -> Self {
        let mut paths = f.paths;
        if let Some(tabs) = f.tabs {
            // each goes to the nearest outline (closed or open); the others have none
            let flat: Vec<Path> = paths.iter().map(|p| p.resolved(0.02)).collect();
            paths.iter_mut().filter(|p| p.pts.len() > 1).for_each(|p| p.own_tabs = Some(Vec::new()));
            for t in tabs {
                let off = |i: &usize| {
                    let fp = &flat[*i];
                    if fp.closed {
                        let mut seq = fp.pts.clone();
                        seq.push(seq[0]);
                        Path::along(&seq, t).1
                    } else {
                        Path::along(&fp.pts, t).1
                    }
                };
                let near = (0..flat.len()).filter(|&i| flat[i].pts.len() > 1).min_by(|a, b| off(a).total_cmp(&off(b)));
                if let Some(own) = near.and_then(|i| paths[i].own_tabs.as_mut()) {
                    own.push(t);
                }
            }
        }
        VectorItem { id: f.id, layer_id: f.layer_id, name: f.name, paths, group_id: f.group_id }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageItem {
    pub id: String,
    pub layer_id: String,
    #[serde(default)]
    pub name: String,
    pub image_id: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    /// -1..1
    #[serde(default)]
    pub brightness: f64,
    /// -1..1
    #[serde(default)]
    pub contrast: f64,
    #[serde(default = "one")]
    pub gamma: f64,
    #[serde(default)]
    pub invert: bool,
    /// levels: gray at or below `black_point` turns black, at or above `white_point` white (0..1)
    #[serde(default)]
    pub black_point: f64,
    #[serde(default = "one")]
    pub white_point: f64,
    /// unsharp-mask strength (0 = off, 1 = moderate, 3 = strong)
    #[serde(default)]
    pub sharpen: f64,
    /// how wide a detail sharpening works on, mm
    #[serde(default = "sharpen_radius")]
    pub sharpen_radius: f64,
    /// only engrave inside these closed outlines (design mm, even-odd); empty = whole image
    #[serde(default)]
    pub mask: Vec<Path>,
    /// degrees about the image center (clockwise on screen); x/y/w/h describe
    /// the unrotated picture
    #[serde(default)]
    pub rotation: f64,
    /// how far it leans before it's turned: mm along its width for each mm down its height (0 = a rectangle)
    #[serde(default)]
    pub skew: f64,
    /// mirrored in the image's own frame
    #[serde(default)]
    pub flip_x: bool,
    #[serde(default)]
    pub flip_y: bool,
}

impl ImageItem {
    /// From the picture's own frame (from its center, not mirrored) to where that is from its center on the bed.
    pub fn lay(&self, u: f64, v: f64) -> (f64, f64) {
        let (s, c) = self.rotation.to_radians().sin_cos();
        let u = u + self.skew * v;
        (u * c - v * s, u * s + v * c)
    }

    /// Back from the bed to the picture's own frame.
    pub fn unlay(&self, x: f64, y: f64) -> (f64, f64) {
        let (s, c) = self.rotation.to_radians().sin_cos();
        let (u, v) = (x * c + y * s, -x * s + y * c);
        (u - self.skew * v, v)
    }

    /// The box round it as it lies.
    pub fn bounds(&self) -> crate::geom::BBox {
        let mut bb = crate::geom::BBox::empty();
        let (cx, cy, hw, hh) = (self.x + self.w / 2.0, self.y + self.h / 2.0, self.w / 2.0, self.h / 2.0);
        for (u, v) in [(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)] {
            let (dx, dy) = self.lay(u, v);
            bb.add(Pt::new(cx + dx, cy + dy));
        }
        bb
    }
}

fn sharpen_radius() -> f64 {
    0.3
}

fn one() -> f64 {
    1.0
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Item {
    Vector(VectorItem),
    Image(ImageItem),
}

impl Item {
    pub fn layer_id(&self) -> &str {
        match self {
            Item::Vector(v) => &v.layer_id,
            Item::Image(i) => &i.layer_id,
        }
    }
}

/// What a Cut / Line layer burns first (Cut Optimization, Tools ▸ Cut Optimization…).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CutOrder {
    /// all of a layer's outlines, the nearest one next
    #[default]
    Layer,
    /// one group (or loose object) at a time, the nearest next
    Group,
    /// from the side farthest from the smoke extractor towards it (the laser's Exhaust side)
    Extractor,
}

/// How the lines of a job follow each other; saved with the design.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Optimize {
    pub order: CutOrder,
    /// cut a shape inside another one before the one round it
    pub inner_first: bool,
    /// the next outline is the nearest one (off: in the order they were drawn)
    pub reduce_travel: bool,
    /// override for machine.exhaust when ordering towards the extractor ("", "rear", "front", "left", "right")
    pub extractor_side: String,
    /// a line two shapes share is cut once (`shared_cuts`)
    pub shared_once: bool,
    /// how far apart two lines can be and still be one, mm
    pub shared_within: f64,
}

impl Default for Optimize {
    fn default() -> Self {
        Optimize { order: CutOrder::Layer, inner_first: true, reduce_travel: true, extractor_side: String::new(), shared_once: false, shared_within: 0.025 }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Doc {
    pub layers: Vec<Layer>,
    pub items: Vec<Item>,
    /// the order the lines are burned in (Tools ▸ Cut Optimization…)
    #[serde(default)]
    pub optimize: Optimize,
    /// Sub-layer outlines of pictures (src/lib/subLayers.ts): outline item id → its picture; the planner traces
    /// what the picture burns into that item (`picture_outline`). Only in a job's design, never saved.
    #[serde(default, rename = "pictureOutlines", skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub picture_outlines: std::collections::HashMap<String, ImageItem>,
    /// "Selected only" (src/lib/runOnly.ts): what's left out of this job. It isn't burned, but a job started from the
    /// head or a user origin is still placed by the whole design, so the part lands where it would have. Only in a
    /// job's design, never saved.
    #[serde(default, rename = "leftOut", skip_serializing_if = "Vec::is_empty")]
    pub left_out: Vec<Item>,
}
