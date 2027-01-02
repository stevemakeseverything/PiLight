// Sheets of material lying on each other in a plugin's 3D view: outlines with holes, as thick as the sheet.
import * as THREE from "three";
import { drawPath } from "../lib/plugins/gate";
import { toBox, type Vec } from "../lib/plugins/boxes";
import type { Plate } from "../lib/plugins/form";
import { bendStops, foldedFaces, foldedLines } from "./bend3D";

/** two kinds of wood in turn, so each sheet can be told from the next, one for those that stand, and red for those to look at */
const WOOD = [0xd9ac78, 0xc8935f, 0xa87243, 0xd64532], EDGE = 0x5a3d22, MARK = 0x3b2412;
type Ring = { pts: THREE.Vector2[]; box: THREE.Box2; size: number };

/** What a plate's path draws, y to the back; lines that aren't closed have no area */
export function ringsOf(d: string): { closed: boolean; pts: THREE.Vector2[] }[] {
  if (!d.trim()) return [];
  try { return drawPath(d).map((p) => ({ closed: p.closed, pts: p.pts.map((q) => new THREE.Vector2(q.x, -q.y)) })); } catch { return []; }
}
const inside = (p: THREE.Vector2, l: THREE.Vector2[]) => {
  let odd = false;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++) if (l[i].y > p.y !== l[j].y > p.y && p.x < l[i].x + ((l[j].x - l[i].x) * (p.y - l[i].y)) / (l[j].y - l[i].y)) odd = !odd;
  return odd;
};
/** Which rings are outer edges, and which are holes in which of them */
function areas(rings: THREE.Vector2[][]): { edge: THREE.Vector2[]; holes: THREE.Vector2[][] }[] {
  const all = rings.filter((r) => r.length > 2).map((pts): Ring => ({ pts, box: new THREE.Box2().setFromPoints(pts), size: Math.abs(THREE.ShapeUtils.area(pts)) })).sort((a, b) => b.size - a.size);
  const of: { ring: Ring; deep: number; at: number }[] = [], out: { edge: THREE.Vector2[]; holes: THREE.Vector2[][] }[] = [];
  for (const r of all) {
    // the smallest one that's round it
    let round = null as (typeof of)[number] | null;
    for (let i = of.length - 1; i >= 0 && !round; i--) if (of[i].ring.box.containsBox(r.box) && inside(r.pts[0], of[i].ring.pts)) round = of[i];
    const deep = round ? round.deep + 1 : 0;
    if (deep % 2) { out[round!.at].holes.push(r.pts); of.push({ ring: r, deep, at: round!.at }); } else of.push({ ring: r, deep, at: out.push({ edge: r.pts, holes: [] }) - 1 });
  }
  return out;
}

/** Where a point of a bent sheet goes, and the box it then has: it's put in the middle, on its underside */
function bent(p: Plate, rings: ReturnType<typeof ringsOf>) {
  const way = toBox({ at: [0, 0, 0], right: [1, 0, 0], down: [0, 1, 0], lid: false, bends: p.bends }, p.thick), flat = new THREE.Box2().setFromPoints(rings.flatMap((r) => r.pts)), box = new THREE.Box3();
  if (!flat.isEmpty()) for (const x of [flat.min.x, flat.max.x, ...bendStops(p.bends)]) if (x >= flat.min.x && x <= flat.max.x) for (const y of [flat.min.y, flat.max.y]) for (const up of [0, p.thick]) box.expandByPoint(new THREE.Vector3(...way(x, y, up)));
  const mid = box.getCenter(new THREE.Vector3()), dz = p.z - box.min.z;
  return { box: box.translate(new THREE.Vector3(-mid.x, -mid.y, dz)), at: (x: number, y: number, z: number): Vec => { const q = way(x, y, z); return [q[0] - mid.x, q[1] - mid.y, q[2] + dz]; } };
}

/** The box round all of them */
export function plateBox(plates: readonly Plate[], rings: ReturnType<typeof ringsOf>[]): THREE.Box3 {
  const b = new THREE.Box3();
  plates.forEach((p, i) => {
    if (p.bends.length) { b.union(bent(p, rings[i]).box); return; }
    for (const r of rings[i]) for (const q of r.pts) for (const up of [0, p.thick]) b.expandByPoint(p.x != null ? new THREE.Vector3(p.x + up, -q.x, q.y) : p.y != null ? new THREE.Vector3(q.x, p.y + up, q.y) : new THREE.Vector3(q.x, q.y, p.z + up));
  });
  return b;
}

/** All of them, in a few pieces for the graphics card however many there are */
export function platesOf(plates: readonly Plate[], rings: ReturnType<typeof ringsOf>[]): THREE.Group {
  const g = new THREE.Group(), faces: number[][] = [[], [], [], []], edges: number[] = [], marks: number[] = [];
  // a standing one is drawn lying down and put upright
  let upright: number | null = null, facing: number | null = null;
  const put = (to: number[], x: number, y: number, z: number) => { if (upright != null) to.push(upright + z, -x, y); else if (facing != null) to.push(x, facing + z, y); else to.push(x, y, z); };
  const line = (to: number[], pts: THREE.Vector2[], z: number, closed: boolean) => { for (let i = closed ? 0 : 1; i < pts.length; i++) { const a = pts[(i + pts.length - 1) % pts.length], b = pts[i]; put(to, a.x, a.y, z); put(to, b.x, b.y, z); } };
  plates.forEach((p, k) => {
    upright = p.x;
    facing = p.y;
    const stands = p.x != null || p.y != null;
    // a bent one is drawn flat first
    const flat = p.bends.length > 0, own = { faces: [] as number[], edges: [] as number[], marks: [] as number[] }, kind = faces[p.warn ? 3 : stands ? 2 : k % 2];
    const to = flat ? own.faces : kind, rim = flat ? own.edges : edges, low = !stands && !flat ? p.z : 0, high = low + p.thick;
    for (const { edge, holes } of areas(rings[k].filter((r) => r.closed).map((r) => r.pts))) {
      // three.js wants the edge one way round and the holes the other
      if (THREE.ShapeUtils.area(edge) < 0) edge.reverse();
      for (const h of holes) if (THREE.ShapeUtils.area(h) > 0) h.reverse();
      const pts = [edge, ...holes].flat();
      for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(edge, holes)) {
        for (const i of [a, b, c]) put(to, pts[i].x, pts[i].y, high);
        for (const i of [a, c, b]) put(to, pts[i].x, pts[i].y, low);
      }
      for (const r of [edge, ...holes]) {
        for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length]; put(to, a.x, a.y, low); put(to, b.x, b.y, low); put(to, b.x, b.y, high); put(to, a.x, a.y, low); put(to, b.x, b.y, high); put(to, a.x, a.y, high); }
        line(rim, r, high, true);
        line(rim, r, low, true);
      }
    }
    for (const r of ringsOf(p.lines)) line(flat ? own.marks : marks, r.pts, high + Math.min(0.1, p.thick * 0.05), r.closed);
    if (flat) {
      const stops = bendStops(p.bends, 4), { at } = bent(p, rings[k]), add = (l: number[], more: number[]) => { for (const n of more) l.push(n); };
      add(kind, foldedFaces(own.faces, stops, at));
      add(edges, foldedLines(own.edges, stops, at));
      add(marks, foldedLines(own.marks, stops, at));
    }
  });
  faces.forEach((l, k) => {
    if (!l.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(l), 3));
    geo.computeVertexNormals();
    // the lines lie on the faces: those give way a little
    g.add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: WOOD[k], side: THREE.DoubleSide, fog: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })));
  });
  for (const [l, color, opacity] of [[edges, EDGE, 0.45], [marks, MARK, 1]] as const) {
    if (!l.length) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(l), 3));
    g.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, opacity, transparent: opacity < 1, fog: false })));
  }
  return g;
}
