// Sheets of material lying on each other in a plugin's 3D view: outlines with holes, as thick as the sheet.
import * as THREE from "three";
import { drawPath } from "../lib/plugins/gate";
import type { Plate } from "../lib/plugins/form";

/** two kinds of wood in turn, so each sheet can be told from the next */
const WOOD = [0xd9ac78, 0xc8935f], EDGE = 0x5a3d22, MARK = 0x3b2412;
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

/** The box round all of them */
export function plateBox(plates: readonly Plate[], rings: ReturnType<typeof ringsOf>[]): THREE.Box3 {
  const b = new THREE.Box3();
  plates.forEach((p, i) => { for (const r of rings[i]) for (const q of r.pts) { b.expandByPoint(new THREE.Vector3(q.x, q.y, p.z)); b.expandByPoint(new THREE.Vector3(q.x, q.y, p.z + p.thick)); } });
  return b;
}

/** All of them, in a few pieces for the graphics card however many there are */
export function platesOf(plates: readonly Plate[], rings: ReturnType<typeof ringsOf>[]): THREE.Group {
  const g = new THREE.Group(), faces: number[][] = [[], []], edges: number[] = [], marks: number[] = [];
  const line = (to: number[], pts: THREE.Vector2[], z: number, closed: boolean) => { for (let i = closed ? 0 : 1; i < pts.length; i++) { const a = pts[(i + pts.length - 1) % pts.length], b = pts[i]; to.push(a.x, a.y, z, b.x, b.y, z); } };
  plates.forEach((p, k) => {
    const to = faces[k % 2], low = p.z, high = p.z + p.thick;
    for (const { edge, holes } of areas(rings[k].filter((r) => r.closed).map((r) => r.pts))) {
      // three.js wants the edge one way round and the holes the other
      if (THREE.ShapeUtils.area(edge) < 0) edge.reverse();
      for (const h of holes) if (THREE.ShapeUtils.area(h) > 0) h.reverse();
      const pts = [edge, ...holes].flat();
      for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(edge, holes)) {
        to.push(pts[a].x, pts[a].y, high, pts[b].x, pts[b].y, high, pts[c].x, pts[c].y, high);
        to.push(pts[a].x, pts[a].y, low, pts[c].x, pts[c].y, low, pts[b].x, pts[b].y, low);
      }
      for (const r of [edge, ...holes]) {
        for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length]; to.push(a.x, a.y, low, b.x, b.y, low, b.x, b.y, high, a.x, a.y, low, b.x, b.y, high, a.x, a.y, high); }
        line(edges, r, high, true);
        line(edges, r, low, true);
      }
    }
    for (const r of ringsOf(p.lines)) line(marks, r.pts, high + Math.min(0.1, p.thick * 0.05), r.closed);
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
