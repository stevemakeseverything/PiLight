// What the Virtual Laser can have on its bed: PiLight's own materials, and the ones the user made (PiLight#105). How
// they look and how easily they mark are for the picture only: nothing here reaches a laser.
import type { LaserKind } from "./types";

export type Look = "plain" | "grain" | "metal";
export interface SimMaterial {
  name: string;
  /** "#rrggbb": bare, and where it's marked */
  base: string;
  mark: string;
  look: Look;
  /** the grain's color, if it isn't just darker */
  grain?: string;
  /** fluence (J/mm²) giving ~63 % mark darkness */
  e0: number;
  /** fluence that cuts through */
  cut?: number;
  /** mm */
  thickness: number;
  /** lasers that hardly mark it: their light goes through it, or bounces off */
  hardly?: LaserKind[];
}

const CLEAR: LaserKind[] = ["diode", "fiber", "mopa"], BARE: LaserKind[] = ["co2", "diode"];
/** PiLight's own; the names are in English here (Sim3D translates them) */
export const BUILT_IN: Record<string, SimMaterial> = {
  plywood: { name: "Plywood 3 mm", base: "#d8b07c", look: "grain", grain: "#b98a52", mark: "#2a1608", e0: 0.6, cut: 25, thickness: 3 },
  mdf: { name: "MDF 3 mm", base: "#a98563", look: "plain", mark: "#1c0f06", e0: 0.5, cut: 30, thickness: 3 },
  basswood: { name: "Basswood 3 mm", base: "#ecd9b4", look: "grain", grain: "#d3b98a", mark: "#3a1f0c", e0: 0.5, cut: 20, thickness: 3 },
  walnut: { name: "Walnut", base: "#6b4630", look: "grain", grain: "#45291a", mark: "#160b05", e0: 0.6, cut: 45, thickness: 5 },
  bamboo: { name: "Bamboo", base: "#dcbc7c", look: "grain", grain: "#c09a55", mark: "#3b200b", e0: 0.7, cut: 50, thickness: 5 },
  cork: { name: "Cork", base: "#c79a66", look: "plain", mark: "#2b1609", e0: 0.35, cut: 12, thickness: 3 },
  cardboard: { name: "Cardboard", base: "#c39b6a", look: "plain", mark: "#38200e", e0: 0.25, cut: 6, thickness: 2 },
  leather: { name: "Leather", base: "#b9793f", look: "plain", mark: "#2a1409", e0: 0.4, cut: 15, thickness: 2 },
  fabric: { name: "Denim", base: "#2f4a73", look: "plain", mark: "#c9d6e6", e0: 0.25, cut: 5, thickness: 1 },
  rubber: { name: "Stamp rubber", base: "#a4483a", look: "plain", mark: "#3a1511", e0: 1, cut: 40, thickness: 2.3 },
  acrylic: { name: "Black acrylic", base: "#141416", look: "plain", mark: "#d6d6d6", e0: 0.9, cut: 20, thickness: 3 },
  clear: { name: "Clear acrylic", base: "#a9bcc4", look: "plain", mark: "#f6fbfd", e0: 0.9, cut: 20, thickness: 3, hardly: CLEAR },
  glass: { name: "Glass", base: "#8fa9a6", look: "plain", mark: "#eef5f4", e0: 1.2, thickness: 3, hardly: CLEAR },
  slate: { name: "Slate", base: "#3b3f45", look: "plain", mark: "#cfd3d8", e0: 0.8, thickness: 5 },
  tile: { name: "White tile, painted black", base: "#1c1c1e", look: "plain", mark: "#f1f0ec", e0: 0.6, thickness: 6 },
  anodized: { name: "Anodized aluminum", base: "#1b1f27", look: "plain", mark: "#eceff3", e0: 0.35, thickness: 1.5 },
  coated: { name: "Powder-coated steel", base: "#1f4e79", look: "plain", mark: "#c5c9ce", e0: 0.9, thickness: 1.5 },
  stainless: { name: "Stainless steel", base: "#b7bbc1", look: "metal", mark: "#26272b", e0: 1.2, thickness: 1.5, hardly: ["co2"] },
  aluminum: { name: "Bare aluminum", base: "#ccd0d4", look: "metal", mark: "#5d6167", e0: 0.5, thickness: 1.5, hardly: BARE },
  brass: { name: "Brass", base: "#c8a24c", look: "metal", mark: "#3b2a10", e0: 0.5, thickness: 1.5, hardly: BARE },
  copper: { name: "Copper", base: "#bd7549", look: "metal", mark: "#3a1c0e", e0: 0.6, thickness: 1.5, hardly: BARE },
};
/** What starts on the bed: a galvo is more often for metal, unless it's a CO2 one */
export const usualMaterial = (m: { motion?: string; kind: LaserKind }) => (m.motion === "galvo" && m.kind !== "co2" ? "stainless" : "plywood");

/** One the user made: how easily it marks and whether it can be cut, in words rather than in J/mm² */
export interface OwnMaterial { id: string; name: string; base: string; mark: string; look: Look; marks: Marks; cuts: boolean; thickness: number }
export const MARKS = { veryEasily: 0.25, easily: 0.6, normally: 1.2, hardly: 3 } as const;
export type Marks = keyof typeof MARKS;
/** what cutting takes for each mm of thickness, next to what marking takes: near PiLight's own plywood, MDF and acrylic */
const CUT_PER_MM = 12;
export const MOST_THICK = 50;

export const simMaterial = (o: OwnMaterial): SimMaterial => ({
  name: o.name, base: o.base, mark: o.mark, look: o.look, e0: MARKS[o.marks], thickness: o.thickness,
  ...(o.cuts ? { cut: MARKS[o.marks] * CUT_PER_MM * o.thickness } : {}),
});
/** A new one, like the one that's on the bed */
export function likeThis(id: string, m: SimMaterial, name: string): OwnMaterial {
  const marks = (Object.keys(MARKS) as Marks[]).reduce((a, b) => (Math.abs(Math.log(MARKS[b] / m.e0)) < Math.abs(Math.log(MARKS[a] / m.e0)) ? b : a));
  return { id, name, base: m.base, mark: m.mark, look: m.look, marks, cuts: !!m.cut, thickness: m.thickness };
}

const KEY = "pilight.simMaterials", ON_BED = "pilight.simOnBed", MOST = 100;
const color = (v: unknown, or: string) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : or);
/** The user's materials as saved; anything that can't be right is left out or put right */
export function readOwn(v: unknown): OwnMaterial[] {
  const seen = new Set<string>();
  return (Array.isArray(v) ? v : []).flatMap((x): OwnMaterial[] => {
    if (!x || typeof x !== "object" || typeof x.id !== "string" || !x.id.startsWith("own-") || seen.has(x.id)) return [];
    const name = typeof x.name === "string" ? x.name.trim().slice(0, 60) : "";
    if (!name) return [];
    seen.add(x.id);
    const t = Number(x.thickness);
    return [{
      id: x.id, name, base: color(x.base, "#d8b07c"), mark: color(x.mark, "#2a1608"), look: x.look === "grain" || x.look === "metal" ? x.look : "plain",
      marks: Object.prototype.hasOwnProperty.call(MARKS, x.marks) ? x.marks : "normally", cuts: x.cuts === true, thickness: t >= 0.1 && t <= MOST_THICK ? t : 3,
    }];
  }).slice(0, MOST);
}
const load = (key: string): unknown => { try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; } };
const save = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* not remembered */ } };
export const ownMaterials = () => readOwn(load(KEY));
export const saveOwn = (l: OwnMaterial[]) => save(KEY, l);

/** What was last on a laser's bed, remembered on this computer */
export function onBed(laser: string): string | null {
  const v = load(ON_BED), k = v && typeof v === "object" && Object.prototype.hasOwnProperty.call(v, laser) ? (v as Record<string, unknown>)[laser] : null;
  return typeof k === "string" ? k : null;
}
export function setOnBed(laser: string, key: string) {
  const v = load(ON_BED);
  save(ON_BED, { ...(v && typeof v === "object" && !Array.isArray(v) ? v : {}), [laser]: key });
}
