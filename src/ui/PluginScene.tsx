// The 3D view beside a plugin window's fields: solids such as a block of glass, and points in it, drawn by PiLight from plain
// data (lib/plugins/form.ts). The "place" field's handles move, turn and size the points here at once; the plugin makes them
// again for the new place meanwhile, and until then the ones there are follow the handles.
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { t } from "../lib/i18n";
import { contrast, cssHex, themeColor, useThemeSeq } from "../lib/themes";
import { pixelRatio } from "../lib/uiScale";
import { Icon } from "./MenuIcon";
import type { Placed, Plate, Scene, Solid } from "../lib/plugins/form";
import { plateBox, platesOf, ringsOf } from "./plates3D";

const SHINE = "#f2f8ff";
/** The theme's colors for a 3D view (the user, 2026-12-31): what's around the flat work area is behind it. On a dark one the
 *  dots shine, as in glass; on a light one they're ink, as light wouldn't show. */
export function colorsNow() {
  const hex = (k: string) => cssHex(themeColor(k)), back = hex("canvas-bg"), bed = hex("bed");
  const dark = (c: string) => (contrast("#ffffff", c) ?? 1) >= (contrast("#111111", c) ?? 1), night = dark(back);
  const n = (c: string | THREE.Color) => new THREE.Color(c).getHex(), ink = n(night ? SHINE : "#0d1a24");
  const toward = (k: number) => new THREE.Color(back).lerp(new THREE.Color(ink), k).getHex();
  // a theme can have a light work area in dark surroundings: dots that show on one wouldn't on the other
  const same = dark(bed) === night;
  return { night, back: n(back), bed: same ? n(bed) : null, ink, text: n(hex("on-canvas-muted")), edge: toward(night ? 0.3 : 0.45), fine: same ? n(hex("grid")) : toward(0.04), bold: same ? n(hex("grid-major")) : toward(0.1), lines: toward(night ? 0.04 : 0.12),
    glass: night ? 0x7fc4ff : 0x1f6fae, limit: night ? 0xffb35c : 0xb85c00, axes: night ? [0xff5d5d, 0x5ddb7a, 0x5d9bff] : [0xc62828, 0x1b7f36, 0x1f5fc4] };
}
export type Colors = ReturnType<typeof colorsNow>;
export type Hand = "position" | "rotate" | "scale";
const HANDS: [Hand, () => string, "translate" | "rotate" | "scale"][] = [["position", () => t("Position"), "translate"], ["rotate", () => t("Rotate"), "rotate"], ["scale", () => t("Scale"), "scale"]];
/** where the view is from; y goes to the back */
export const SIDES: [string, () => string, [number, number, number]][] = [["corner", () => t("Corner"), [-0.5, -1, 0.42]], ["front", () => t("Front"), [0, -1, 0]], ["right", () => t("Right"), [1, 0, 0]], ["top", () => t("Top"), [0, -0.0001, 1]]];

/** From the model's own middle and size 1 to where it stands */
export function matrixOf(p: Placed, middle: [number, number, number]): THREE.Matrix4 {
  const r = THREE.MathUtils.degToRad;
  return new THREE.Matrix4().compose(new THREE.Vector3(middle[0] + p.x, middle[1] + p.y, middle[2] + p.z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(r(p.a), r(p.b), r(p.c), "ZYX")), new THREE.Vector3(p.size, p.size, p.size));
}
/** How far the points have to go from where they were made to where they belong now */
export const since = (made: Placed, now: Placed, middle: [number, number, number]) => matrixOf(now, middle).multiply(matrixOf(made, middle).invert());

export const line = (pts: number[], color: number, opacity: number, dashed = false) => {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  const l = new THREE.LineSegments(g, dashed ? new THREE.LineDashedMaterial({ fog: false, color, opacity, transparent: true, dashSize: 1.2, gapSize: 1.2 }) : new THREE.LineBasicMaterial({ fog: false, color, opacity, transparent: true }));
  if (dashed) l.computeLineDistances();
  return l;
};
const ring = (at: (a: number) => [number, number, number]) => { const out: number[] = []; for (let i = 0; i < 72; i++) out.push(...at((i * Math.PI) / 36), ...at(((i + 1) * Math.PI) / 36)); return out; };

/** Glass that mirrors the lights of a room round it, so they slide over its faces as it or the view turns (the user,
 *  2026-12-31). The lights are worked out in the shader: tall windows of different widths all round, a little aslant, and one
 *  overhead. Seen from above, upright faces mirror what's below, so the lights are there too, fainter. A round piece
 *  mirrors the whole room at once, so it gets fewer: a sphere just a window and a strip, in its upper half. */
const shiny = (C: Colors, kind: Solid["kind"]) => new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, side: THREE.DoubleSide,
  uniforms: { tint: { value: new THREE.Color(C.glass) }, body: { value: C.night ? 0.05 : 0.07 }, shine: { value: C.night ? 0.42 : 0.85 }, some: { value: kind === "box" ? 1 : 0 }, below: { value: kind === "sphere" ? 0 : 0.7 } },
  vertexShader: `
    varying vec3 at, n;
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0);
      at = w.xyz;
      n = mat3(modelMatrix) * normal;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: `
    uniform vec3 tint;
    uniform float body, shine, some, below;
    varying vec3 at, n;
    float pane(float x, float middle, float half_) {
      float d = abs(mod(x - middle + 3.14159, 6.28318) - 3.14159);
      return 1.0 - smoothstep(half_ * 0.75, half_, d);
    }
    void main() {
      vec3 look = normalize(at - cameraPosition), N = normalize(n);
      float c = dot(look, N);
      bool far = c > 0.0; // a face at the back, seen from inside
      if (far) N = -N;
      vec3 r = reflect(look, N);
      float up = asin(clamp(abs(r.z), 0.0, 1.0)), round_ = atan(r.x, -r.y) + up * 0.35;
      float light = pane(round_, 0.55, 0.13) + 0.55 * pane(round_, 0.76, 0.04) + 0.9 * pane(round_, -1.6, 0.12) + 0.7 * pane(round_, 2.9, 0.14)
        + some * (0.8 * pane(round_, -0.62, 0.09) + 0.5 * pane(round_, -0.42, 0.03) + 0.9 * pane(round_, 1.75, 0.16) + 0.6 * pane(round_, 2.4, 0.07) + 0.5 * pane(round_, -1.38, 0.035) + 0.7 * pane(round_, -2.4, 0.12));
      light *= smoothstep(0.04, 0.22, up) * (1.0 - smoothstep(0.95, 1.15, up));
      light += 0.8 * (1.0 - smoothstep(0.1, 0.16, length(r.xy - vec2(0.1, -0.12)))) * step(0.0, r.z);
      light += 0.16 * smoothstep(0.0, 1.4, up); // the ceiling
      if (r.z < 0.0) light *= below;
      float bent = 0.3 + 0.7 * pow(1.0 - abs(c), 3.0);
      float a = clamp(light * bent * shine * (far ? 0.3 * below : 1.0), 0.0, 0.6), whole = body + a * (1.0 - body);
      gl_FragColor = vec4((tint * body * (1.0 - a) + vec3(a)) / whole, whole);
      #include <colorspace_fragment>
    }`,
});

/** `dark` glass: what's in it is a photo, which shows as it will be engraved, white on dark, also in a light theme. As ink it would
 *  look like its own negative. */
export function solid(s: Solid, C: Colors): THREE.Group {
  const g = new THREE.Group(), [w, d, h] = s.size, glass = s.look !== "limit", r = w / 2, { cos, sin } = Math;
  let geo: THREE.BufferGeometry, edges: number[];
  if (s.kind === "sphere") {
    geo = new THREE.SphereGeometry(r, 48, 32);
    edges = [ring((a) => [r * cos(a), r * sin(a), 0]), ...(glass ? [ring((a) => [r * cos(a), 0, r * sin(a)]), ring((a) => [0, r * cos(a), r * sin(a)])] : [])].flat();
  } else if (s.kind === "cylinder") {
    geo = new THREE.CylinderGeometry(r, r, h, 64).rotateX(Math.PI / 2);
    edges = [-h / 2, h / 2].flatMap((z) => ring((a) => [r * cos(a), r * sin(a), z])).concat([0, 1, 2, 3].flatMap((i) => { const a = (i * Math.PI) / 2; return [r * cos(a), r * sin(a), -h / 2, r * cos(a), r * sin(a), h / 2]; }));
  } else {
    geo = new THREE.BoxGeometry(w, d, h);
    const e = new THREE.EdgesGeometry(geo);
    edges = [...(e.getAttribute("position").array as Float32Array)];
    e.dispose();
  }
  if (glass) {
    if (s.look === "dark" && !C.night) {
      const inside = new THREE.Mesh(geo.clone(), new THREE.MeshBasicMaterial({ color: 0x141c24, transparent: true, opacity: 0.93, side: THREE.BackSide, depthWrite: false, fog: false }));
      inside.renderOrder = -1; // of the crystal
      g.add(inside);
    }
    const faces = new THREE.Mesh(geo, shiny(C, s.kind));
    g.add(faces);
  } else geo.dispose();
  g.add(line(edges, glass ? C.glass : C.limit, glass ? 0.75 : 0.45, !glass));
  g.position.set(s.at[0], s.at[1], s.at[2] + (s.kind === "sphere" ? r : h / 2));
  return g;
}

/** The rotate handles as the pointer goes round them. TransformControls turns by how far it's pulled to one side, which fits a
 *  ring seen from its edge; one seen from above went the wrong way for half of it. Call it before listening to `hands`. */
export function roundly(hands: TransformControls, camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement) {
  const ray = new THREE.Raycaster(), flat = new THREE.Plane(), hit = new THREE.Vector3(), axis = new THREE.Vector3(), start = new THREE.Quaternion(), first = new THREE.Vector3();
  let on = false, x = 0, y = 0;
  const point = (e: PointerEvent) => { x = e.clientX; y = e.clientY; };
  /** from the middle of the ring to the pointer */
  const arm = (to: THREE.Vector3) => {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2), camera);
    return ray.ray.intersectPlane(flat, hit) ? to.copy(hit).sub(hands.object!.position) : null;
  };
  window.addEventListener("pointerdown", point, true);
  window.addEventListener("pointermove", point, true);
  hands.addEventListener("dragging-changed", (e) => {
    const o = hands.object, i = "XYZ".indexOf(hands.axis ?? "-");
    on = false;
    if (e.value !== true || hands.mode !== "rotate" || !o || i < 0) return;
    axis.set(0, 0, 0).setComponent(i, 1);
    if (Math.abs(new THREE.Vector3().subVectors(camera.position, o.position).normalize().dot(axis)) < 0.3) return; // from its edge
    flat.setFromNormalAndCoplanarPoint(axis, o.position);
    start.copy(o.quaternion);
    on = !!arm(first) && first.lengthSq() > 0;
  });
  hands.addEventListener("objectChange", () => {
    const now = new THREE.Vector3();
    if (!on || !arm(now)) return;
    let turn = Math.atan2(axis.dot(new THREE.Vector3().crossVectors(first, now)), first.dot(now));
    if (hands.rotationSnap) turn = Math.round(turn / hands.rotationSnap) * hands.rotationSnap;
    hands.object!.quaternion.setFromAxisAngle(axis, turn).multiply(start);
  });
  return () => { window.removeEventListener("pointerdown", point, true); window.removeEventListener("pointermove", point, true); };
}
const ball = new THREE.Sphere(), toEye = new THREE.Vector3(), sides = new THREE.Vector3();
const back = new THREE.Matrix4(), middle = new THREE.Vector3();
const PHOTO_LIGHT = 0.15;
/** Many dots on one spot would add up to plain white and hide the shape: each gives as much light as leaves the model readable
 *  at this zoom, and those at the back less than those in front. `mixed` ones, in no order, are fewer from far away. `matrix`: where they stand; `high`: the canvas, in pixels */
export function dim(points: THREE.Points, matrix: THREE.Matrix4, camera: THREE.PerspectiveCamera, high: number, fog: THREE.Fog, mixed = false) {
  const m = points.material as THREE.PointsMaterial, g = points.geometry;
  ball.copy(g.boundingSphere!).applyMatrix4(matrix);
  const far = Math.max(1, camera.position.distanceTo(ball.center)), r = Math.max(0.5, ball.radius * 0.8);
  const px = (r / far / Math.tan((camera.fov * Math.PI) / 360)) * (high / 2);
  const n = g.getAttribute("position").count;
  let light = (0.75 * px * px) / (n * m.size * m.size);
  if (m.userData.photo) {
    // seen from the side, a photo's dots share much less room than from the front: as much light as the box round them has room for
    if (!g.boundingBox) g.computeBoundingBox();
    g.boundingBox!.getSize(sides);
    toEye.copy(camera.position).applyMatrix4(back.copy(matrix).invert()).sub(g.boundingBox!.getCenter(middle)).normalize();
    const room = Math.abs(toEye.x) * sides.y * sides.z + Math.abs(toEye.y) * sides.x * sides.z + Math.abs(toEye.z) * sides.x * sides.y;
    light = (PHOTO_LIGHT * room * (px / r) ** 2 * matrix.getMaxScaleOnAxis() ** 2) / (n * m.size * m.size);
  }
  if (mixed) g.setDrawRange(0, Math.ceil(n * Math.min(1, light / 0.05)));
  m.opacity = Math.min(0.9, Math.max(mixed ? 0.05 : m.userData.photo ? 0.004 : 0.012, light));
  fog.near = far - r * 0.9;
  fog.far = far + r * 1.25;
}
/** `dark`: in dark glass, where they shine in every theme */
export function dots(at: Float32Array, C: Colors, dark = false): THREE.Points {
  const shine = C.night || dark;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(at, 3));
  g.computeBoundingSphere();
  const p = new THREE.Points(g, new THREE.PointsMaterial({ color: shine ? SHINE : C.ink, fog: C.night || !dark, size: pixelRatio(), sizeAttenuation: false, transparent: true, depthWrite: false, blending: shine ? THREE.AdditiveBlending : THREE.NormalBlending }));
  p.material.userData.photo = dark;
  if (dark) {
    // a photo needs its grays: more and more dots on one spot come closer and closer to white, but don't all end there
    p.material.blending = THREE.CustomBlending;
    p.material.premultipliedAlpha = true;
    p.material.blendSrc = THREE.OneFactor;
    p.material.blendDst = THREE.OneMinusSrcColorFactor;
  }
  p.frustumCulled = false;
  return p;
}
/** A letter or number that always faces the view, `high` mm */
export function sign(text: string, color: number, high: number, at: [number, number, number]): THREE.Sprite {
  const c = document.createElement("canvas"), wide = text.length > 1 ? 2.5 : 1;
  c.width = 64 * wide;
  c.height = 64;
  const x = c.getContext("2d")!;
  x.font = "600 48px system-ui, sans-serif"; x.textAlign = "center"; x.textBaseline = "middle"; x.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
  x.fillText(text, 32 * wide, 34);
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ fog: false, map: new THREE.CanvasTexture(c), depthTest: false }));
  label.position.set(...at);
  label.scale.set(high * wide, high, 1);
  return label;
}
/** X, Y and Z as arrows from a point, `long` mm */
export function axes(corner: [number, number], long: number, letter: number, C: Colors): THREE.Group {
  const g = new THREE.Group();
  C.axes.forEach((color, i) => {
    const way = new THREE.Vector3().setComponent(i, 1), from = new THREE.Vector3(corner[0], corner[1], 0);
    const arrow = new THREE.ArrowHelper(way, from, long, color, long * 0.16, long * 0.09);
    (arrow.line.material as THREE.LineBasicMaterial).fog = (arrow.cone.material as THREE.MeshBasicMaterial).fog = false;
    g.add(arrow);
    g.add(sign("XYZ"[i], color, letter, from.clone().addScaledVector(way, long * 1.13).toArray()));
  });
  return g;
}

/** What it stands on, with X, Y and Z beside the front left corner of the first solid */
function floor(size: number, C: Colors, first?: Solid): THREE.Group {
  const g = new THREE.Group(), step = size > 120 ? 20 : size > 50 ? 10 : 5, n = Math.ceil((size * 0.8) / step), far = n * step, lines: number[] = [];
  for (let i = -n; i <= n; i++) lines.push(i * step, -far, 0, i * step, far, 0, -far, i * step, 0, far, i * step, 0);
  // under the crystal, also when that's dark inside
  g.renderOrder = -1;
  g.add(line(lines, C.lines, 1));
  const corner = (k: 0 | 1) => (first ? first.at[k] - first.size[k] / 2 : -size * 0.2) - size * 0.05;
  g.add(axes([corner(0), corner(1)], size * 0.2, size * 0.06, C));
  return g;
}
export const clear = (g: THREE.Object3D) => g.traverse((o) => {
  if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Line || o instanceof THREE.Points) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
  if (o instanceof THREE.Sprite) { o.material.map?.dispose(); o.material.dispose(); }
});

interface Held { id: string; now: Placed; min: number; max: number; reach: number; change: (p: Placed) => void }
/** `places`: the window's place fields, with their values and how to change them; `held`: the one the handles are for */
export default function PluginScene({ scene, places, held: holding }: { scene: Scene | null; places: Held[]; held: string }) {
  const place = places.find((x) => x.id === holding) ?? null, partOf = (id: string) => scene?.parts.find((x) => x.field === id || (!x.field && id === places[0]?.id));
  const host = useRef<HTMLDivElement>(null), view = useRef<{ show(s: Scene | null): void; themed(): void; stand(): void; hand(h: Hand | null): void; from(way: [number, number, number]): void } | null>(null);
  const [failed, setFailed] = useState(false), [hand, setHand] = useState<Hand | null>("position"); // none: pressed again (the user, 2026-12-31)
  // one that can't go anywhere is only rotated and scaled
  const fixed = place?.reach === 0, holds = !!place && (!!partOf(place.id)?.count || (!!scene?.plates.length && place.id === places[0]?.id)), using = fixed && hand === "position" ? "rotate" : hand;
  const latest = useRef({ scene, places, place, partOf });
  latest.current = { scene, places, place, partOf };

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch { setFailed(true); return; }
    renderer.setPixelRatio(pixelRatio());
    renderer.domElement.dataset.view = "3d";
    el.appendChild(renderer.domElement);
    const world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, 1, 0.5, 5000);
    let C = colorsNow(), was: Scene | null = null;
    camera.up.set(0, 0, 1);
    const orbit = new OrbitControls(camera, renderer.domElement), hands = new TransformControls(camera, renderer.domElement);
    // what the handles hold on to: the points follow it
    const held = new THREE.Object3D(), grips = hands.getHelper();
    let off = false, has = false; // no tool picked; something to hold
    held.rotation.order = "ZYX";
    // only plates of material are lit: glass and dots have a light of their own
    const sun = new THREE.DirectionalLight(0xffffff, 1.9);
    sun.position.set(-0.5, -1, 1.5);
    world.add(held, grips, new THREE.HemisphereLight(0xffffff, 0x8c8175, 1.9), sun);
    hands.attach(held);
    hands.setSize(0.8);
    let drawing = 0, stack: THREE.Group | null = null, base: Solid | undefined, stage: THREE.Group | null = null, stageOf = "", size = 0, clouds: { of: string; points: THREE.Points }[] = [], dragged = false, from = 1;
    const drawNow = () => { cancelAnimationFrame(drawing); drawing = 0; light(); renderer.render(world, camera); };
    const light = () => {
      const whole = new THREE.Sphere().makeEmpty(), far = (s: THREE.Sphere) => camera.position.distanceTo(s.center);
      for (const { points } of clouds) { dim(points, points.matrix, camera, renderer.domElement.height, fog); whole.union(points.geometry.boundingSphere!.clone().applyMatrix4(points.matrix)); }
      // more than one of them: what's at the back of all of them is darker, not of the last
      if (clouds.length > 1) { fog.near = Math.max(1, far(whole) - whole.radius * 0.72); fog.far = far(whole) + whole.radius; }
    };
    const draw = () => { drawing ||= requestAnimationFrame(drawNow); };
    const fog = new THREE.Fog(0, 1, 2);
    const paint = () => { world.background = new THREE.Color(C.back); fog.color.set(C.night ? 0 : C.back); };
    paint();
    const still = roundly(hands, camera, renderer.domElement);
    orbit.addEventListener("change", draw);
    hands.addEventListener("change", draw);
    hands.addEventListener("dragging-changed", (e) => { dragged = e.value === true; orbit.enabled = !dragged; from = latest.current.place?.now.size ?? 1; if (!dragged) view.current?.stand(); });
    hands.addEventListener("objectChange", () => {
      const { place: p, scene: s } = latest.current;
      if (!p || !s || !dragged) return;
      const deg = (r: number) => +THREE.MathUtils.radToDeg(r).toFixed(1), at = (i: 0 | 1 | 2) => +Math.min(p.reach, Math.max(-p.reach, held.position.getComponent(i) - s.middle[i])).toFixed(2);
      // whichever handle is pulled, all of it grows
      const k = held.scale.toArray().reduce((m, x) => (Math.abs(x - 1) > Math.abs(m - 1) ? x : m), 1);
      p.change(hands.mode === "scale" ? { ...p.now, size: +Math.min(p.max, Math.max(p.min, from * Math.max(0.01, k))).toFixed(1) }
        : hands.mode === "rotate" ? { ...p.now, a: deg(held.rotation.x), b: deg(held.rotation.y), c: deg(held.rotation.z) } : { ...p.now, x: at(0), y: at(1), z: at(2) });
    });
    // with Shift it turns in steps of 15°
    const shift = (e: KeyboardEvent) => { if (e.key === "Shift") hands.setRotationSnap(e.type === "keydown" ? Math.PI / 12 : null); };
    window.addEventListener("keydown", shift);
    window.addEventListener("keyup", shift);
    const resize = () => {
      const w = Math.max(el.clientWidth, 1), h = Math.max(el.clientHeight, 1);
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      drawNow(); // a new size empties the picture
    };
    // how high the view looks: just under the middle of the first solid, so the arrows beside it show too
    const level = () => { const x = base; return (x ? x.size[x.kind === "sphere" ? 0 : 2] : 50) * 0.46; };
    let looks = 0;
    const look = (way: [number, number, number]) => {
      orbit.target.set(0, 0, looks = level());
      camera.position.set(...way).normalize().multiplyScalar(size * 2.1).add(orbit.target);
      orbit.update();
      draw();
    };
    view.current = {
      from: look,
      hand: (h) => { off = !h; if (h) hands.setMode(HANDS.find((x) => x[0] === h)![2]); grips.visible = hands.enabled = !off && has; draw(); },
      stand: () => {
        const { place: p, scene: s } = latest.current;
        has = !!p && (clouds.some((x) => x.of === p.id) || (!!stack && p.id === latest.current.places[0]?.id));
        grips.visible = hands.enabled = !off && has;
        if (p && s) {
          if (!dragged) { const m = matrixOf({ ...p.now, size: 1 }, s.middle); m.decompose(held.position, held.quaternion, held.scale); held.scale.setScalar(1); }
        }
        for (const { of, points } of clouds) {
          const x = latest.current.places.find((y) => y.id === of), made = latest.current.partOf(of)?.placed;
          if (x && s && made) points.matrix.copy(since(made, x.now, s.middle));
        }
        const first = latest.current.places[0], made = first && latest.current.partOf(first.id)?.placed;
        if (stack && s && made) stack.matrix.copy(since(made, first.now, s.middle));
        draw();
      },
      themed: () => { C = colorsNow(); paint(); stageOf = ""; view.current?.show(was); },
      show: (s) => {
        was = s;
        const plates = s?.plates ?? [], rings = plates.map((x) => ringsOf(x.d)), box = plateBox(plates, rings), long = latest.current.partOf(latest.current.places[0]?.id ?? "")?.placed?.size ?? 0;
        if (stack) { world.remove(stack); clear(stack); }
        stack = plates.length ? platesOf(plates, rings) : null;
        if (stack) { stack.matrixAutoUpdate = false; world.add(stack); }
        const room = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
        base = s?.solids[0] ?? (stack ? { kind: "box", size: [room.x, room.y, room.z], at: [mid.x, mid.y, box.min.z], look: "glass" } : undefined);
        const key = JSON.stringify([s?.solids ?? [], stack ? [base, long] : 0]);
        if (key !== stageOf) {
          stageOf = key;
          if (stage) { world.remove(stage); clear(stage); }
          stage = new THREE.Group();
          // plates turn: the view stays as near as it is for how long what they make is
          const now = Math.max(20, stack ? Math.max(long * 1.35, long ? room.z * 1.15 : room.length()) : 0, ...(s?.solids ?? []).map((x) => Math.hypot(...x.size)));
          stage.add(floor(now, C, base), ...(s?.solids ?? []).map((x) => solid(x, C)));
          world.add(stage);
          const first = !size;
          // before the view moves: it would be kept as near as the last one had to be
          orbit.minDistance = now * 0.15;
          orbit.maxDistance = now * 6;
          if (size) {
            const up = level() - looks;
            looks += up;
            camera.position.sub(orbit.target).multiplyScalar(now / size);
            orbit.target.z += up;
            camera.position.add(orbit.target);
            orbit.update();
          }
          size = now;
          if (first) look(SIDES[0][2]);
        }
        for (const { points } of clouds) { world.remove(points); clear(points); }
        clouds = (s?.parts ?? []).filter((x) => x.count).map((x) => {
          const points = dots(s!.points.subarray(x.from * 3, (x.from + x.count) * 3), C, s!.solids.some((g) => g.look === "dark"));
          points.matrixAutoUpdate = false;
          world.fog = fog;
          world.add(points);
          return { of: x.field || (latest.current.places[0]?.id ?? ""), points };
        });
        view.current?.stand();
      },
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    return () => {
      view.current = null;
      ro.disconnect();
      cancelAnimationFrame(drawing);
      window.removeEventListener("keydown", shift);
      window.removeEventListener("keyup", shift);
      still();
      hands.dispose();
      orbit.dispose();
      clear(world);
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, []);
  const themeSeq = useThemeSeq();
  useEffect(() => view.current?.themed(), [themeSeq]);
  useEffect(() => view.current?.show(scene), [scene]);
  useEffect(() => view.current?.stand(), [JSON.stringify(places.map((x) => x.now)), holding]);
  useEffect(() => view.current?.hand(using), [using]);

  if (failed) return <p className="muted-text">{t("The 3D view doesn't work on this computer.")}</p>;
  return (
    <div className="plugin-scene">
      <div ref={host} className="plugin-scene-view" title={t("Drag to look round, scroll to zoom, right-drag to pan")} />
      {holds && <div className="plugin-scene-bar" role="group">{HANDS.filter(([h]) => h !== "position" || !fixed).map(([h, name]) => <button key={h} className={`btn small ${using === h ? "primary" : ""}`} title={name()} aria-label={name()} aria-pressed={using === h} onClick={() => setHand(using === h ? null : h)}><Icon id={`view.${h}`} size={22} /></button>)}</div>}
      <div className="plugin-scene-bar right" role="group">{SIDES.map(([id, name, way]) => <button key={id} className="btn small" title={name()} aria-label={name()} onClick={() => view.current?.from(way)}><Icon id={`view.${id}`} size={22} /></button>)}</div>
    </div>
  );
}
