// The Box Maker's box put together, to turn and zoom. The idea and how the straight parts are placed come from LaserDog
// by VileDog Labs (https://github.com/VileDog/LaserDog, MIT or Apache-2.0).
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { lying, placesOf, type BoxModel } from "../lib/boxLabels";
import type { Panel } from "../lib/boxMaker";
import type { CurvedResult } from "../lib/curvedBox";
import { t as tr } from "../lib/i18n";
import { cross, toBox, type Place, type PluginBox } from "../lib/plugins/boxes";
import { cssHex, themeColor, useThemeSeq } from "../lib/themes";
import { pixelRatio } from "../lib/uiScale";
import { bendStops, folded } from "./bend3D";

const FLAT = 0xc8925d, WALL = 0xd7a873, EDGE = 0x5a3d22;

/** The box's size, and where it starts */
const sizeOf = (m: BoxModel, t: number) => ({ x: 0, y: 0, z: 0, ...(m.kind === "plugin" ? placed(m.box, t) : m.kind === "hex" ? { w: m.box.outer.corners, d: m.box.outer.across, h: m.box.outer.height } : m.box.outer) });
/** as a plugin's parts take it up, also those of a lid that's hidden */
function placed(box: PluginBox, t: number) {
  const all = new THREE.Box3();
  for (const { w, h, place, paths } of box.panels) if (place?.bends?.length) {
    const at = toBox(place, t), stops = bendStops(place.bends);
    for (const x of [...paths[0].pts.map((q) => q.x), ...stops]) if (x >= 0 && x <= w) for (const z of [0, t]) for (const y of [0, h]) all.expandByPoint(new THREE.Vector3(...at(x, y, z)));
  } else if (place) for (const [a, b, c] of [[0, 0, 0], [w, h, t], [w, 0, 0], [0, h, 0], [w, 0, t], [0, h, t], [w, h, 0], [0, 0, t]]) all.expandByPoint(new THREE.Vector3(a, b, c).applyMatrix4(standAt(place)));
  if (all.isEmpty()) return { w: 1, d: 1, h: 1 };
  const s = all.getSize(new THREE.Vector3());
  return { x: all.min.x, y: all.min.y, z: all.min.z, w: s.x, d: s.y, h: s.z };
}
const standAt = ({ at, right, down }: Place) => new THREE.Matrix4().makeBasis(new THREE.Vector3(...right), new THREE.Vector3(...down), new THREE.Vector3(...cross(right, down))).setPosition(...at);

const bend = (flat: THREE.BufferGeometry, place: Place, t: number) => folded(flat, bendStops(place.bends!), toBox(place, t));

/** Every part of the box, standing where it goes. */
function parts(m: BoxModel, t: number, lid: boolean): THREE.Group {
  const all = new THREE.Group();
  const add = (geo: THREE.BufferGeometry, color: number) => {
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.8, side: THREE.DoubleSide }));
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), new THREE.LineBasicMaterial({ color: EDGE })));
    all.add(mesh);
    return mesh;
  };
  const solid = (panel: Panel) => {
    const [outline, ...holes] = panel.paths.filter((p) => p.closed).map((p) => p.pts.map((q) => new THREE.Vector2(q.x, q.y)));
    const shape = new THREE.Shape(outline);
    shape.holes = holes.map((h) => new THREE.Path(h));
    return new THREE.ExtrudeGeometry(shape, { depth: t, bevelEnabled: false });
  };
  const drawn = (ends: number[]) => {
    const lines = new THREE.BufferGeometry();
    lines.setAttribute("position", new THREE.Float32BufferAttribute(ends, 3));
    all.add(new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color: EDGE })));
  };
  const put = (panel: Panel, place: Place) => {
    if (!lid && place.lid) return;
    const color = Math.abs(cross(place.right, place.down)[2]) > 0.7 ? FLAT : WALL;
    if (!place.bends?.length) { add(solid(panel), color).applyMatrix4(standAt(place)); return; }
    add(bend(solid(panel), place, t), color);
    // the relief cuts, on both faces
    const at = toBox(place, t), ends: number[] = [];
    for (const { closed, pts } of panel.paths) if (!closed) for (const z of [-0.05, t + 0.05]) for (let i = 1; i < pts.length; i++) for (const q of [pts[i - 1], pts[i]]) ends.push(...at(q.x, q.y, z));
    drawn(ends);
  };
  if (m.kind !== "curved") {
    const places = placesOf(m, t);
    m.box.panels.forEach((panel, i) => { const at = places[i]; if (at) put(panel, at); });
  } else {
    const { panels, wall } = m.box, wallPanel = panels[panels.length - 1];
    put(panels[0], lying(0, 0, 0));
    if (panels.length > 2) put(panels[1], lying(0, 0, t + wall.body, true));
    add(bentWall(wall, t, panels.length > 2), WALL);
    // the relief cuts and the seam where the wall's ends meet, drawn on both faces
    const ends: number[] = [];
    const seam = [{ x: 0, y: 0 }, { x: 0, y: wallPanel.h }];
    for (const pts of [seam, ...wallPanel.paths.slice(1).map((c) => (c.closed ? [...c.pts, c.pts[0]] : c.pts))]) {
      for (const out of [-0.05, t + 0.05]) for (let i = 1; i < pts.length; i++) for (const q of [pts[i - 1], pts[i]]) {
        const p = wall.at(q.x);
        ends.push(p.x + p.nx * out, p.y + p.ny * out, wallPanel.h - q.y);
      }
    }
    drawn(ends);
  }
  return all;
}

/** The curved box's wall: short blocks set side by side round the box, in up to three bands: the tabs down into the
 *  bottom, the wall itself, the tabs up into the lid. Faces between two blocks are left out, so no lines show there. */
function bentWall(wall: CurvedResult["wall"], t: number, lid: boolean): THREE.BufferGeometry {
  const pos: number[] = [];
  const quad = (...c: number[][]) => { for (const i of [0, 1, 2, 0, 2, 3]) pos.push(...c[i]); };
  const { spans } = wall, up = t + wall.body;
  type Span = (typeof spans)[number];
  const bands: { lo: number; hi: number; has: (s: Span) => boolean }[] = [
    { lo: 0, hi: t, has: (s) => s.tab }, { lo: t, hi: up, has: () => true }, { lo: up, hi: up + t, has: (s) => lid && s.tab },
  ];
  spans.forEach((s, k) => {
    const n = s.bend ? 24 : 1, before = spans[(k + spans.length - 1) % spans.length], after = spans[(k + 1) % spans.length];
    for (let i = 0; i < n; i++) {
      const a = wall.at(s.x0 + ((s.x1 - s.x0) * i) / n), b = wall.at(s.x0 + ((s.x1 - s.x0) * (i + 1)) / n);
      const at = (p: typeof a, out: number, z: number) => [p.x + p.nx * out, p.y + p.ny * out, z];
      bands.forEach(({ lo, hi, has }, j) => {
        if (!has(s)) return;
        quad(at(a, 0, lo), at(a, 0, hi), at(b, 0, hi), at(b, 0, lo));
        quad(at(a, t, lo), at(b, t, lo), at(b, t, hi), at(a, t, hi));
        if (!bands[j + 1]?.has(s)) quad(at(a, 0, hi), at(a, t, hi), at(b, t, hi), at(b, 0, hi));
        if (!bands[j - 1]?.has(s)) quad(at(a, 0, lo), at(b, 0, lo), at(b, t, lo), at(a, t, lo));
        if (i === 0 && !has(before)) quad(at(a, 0, lo), at(a, t, lo), at(a, t, hi), at(a, 0, hi));
        if (i === n - 1 && !has(after)) quad(at(b, 0, lo), at(b, 0, hi), at(b, t, hi), at(b, t, lo));
      });
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

const clear = (g: THREE.Object3D) => g.traverse((o) => {
  if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
});

export default function Box3D({ model, thickness, lid }: { model: BoxModel; thickness: number; lid: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<{ show: (m: BoxModel, t: number, lid: boolean) => void; backdrop: () => void } | null>(null);
  const [failed, setFailed] = useState(false);
  const themeSeq = useThemeSeq();

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch { setFailed(true); return; }
    renderer.setPixelRatio(pixelRatio());
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, 1, 10000);
    camera.up.set(0, 0, 1);
    camera.position.set(-0.55, -1, 0.8); // from the front, a little from the left and above
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8c8175, 2));
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(-0.4, -1, 1.6);
    scene.add(sun);
    const controls = new OrbitControls(camera, renderer.domElement);
    let shown: THREE.Group | null = null, size = 0;
    const draw = () => renderer.render(scene, camera);
    controls.addEventListener("change", draw);
    const resize = () => {
      const w = Math.max(el.clientWidth, 1), h = Math.max(el.clientHeight, 1);
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      draw();
    };
    view.current = {
      backdrop: () => { scene.background = new THREE.Color(cssHex(themeColor("canvas-bg"))); draw(); },
      show: (m, t, withLid) => {
        if (shown) { scene.remove(shown); clear(shown); }
        shown = parts(m, t, withLid);
        const { x, y, z, w, d, h } = sizeOf(m, t), now = Math.hypot(w, d, h);
        shown.position.set(-x - w / 2, -y - d / 2, -z - h / 2);
        scene.add(shown);
        // the same view as before, at the new box's size
        if (Math.abs(now - size) > 1e-6) camera.position.multiplyScalar(size ? now / size : (now * 1.9) / camera.position.length());
        size = now;
        controls.minDistance = now * 0.6;
        controls.maxDistance = now * 6;
        controls.update();
        draw();
      },
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    return () => {
      view.current = null;
      ro.disconnect();
      controls.dispose();
      if (shown) clear(shown);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);
  useEffect(() => view.current?.backdrop(), [themeSeq]);
  useEffect(() => view.current?.show(model, thickness, lid), [model, thickness, lid]);

  return <div ref={host} className="box-3d" title={failed ? undefined : tr("Drag to turn the box, scroll to zoom")}>{failed && <p className="muted-text">{tr("The 3D view doesn't work on this computer.")}</p>}</div>;
}
