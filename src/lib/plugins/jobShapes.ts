// The shapes of layers with a plugin's settings on, just before a job is made: the plugin gets them with its values, and
// gives back what is cut or engraved instead. It never sees the machine code, nor sets a speed or a power.
import { t } from "../i18n";
import type { Doc, Item, Layer, VectorItem } from "../types";
import { valuesOf } from "./form";
import { readShapes } from "./gate";
import { layerHere, layerPlugins, layerShapes, type Plugin } from "./host";
import { layerType, missing, pluginSettings, shaping } from "./layerShapes";

/** as much as goes to a plugin or comes back at once: characters */
const MOST_TEXT = 8_000_000;

const at = (n: number) => +n.toFixed(4);
const pathOf = (it: VectorItem) => it.paths.filter((p) => p.pts.length).map((p) => p.pts.map((q, i) => `${i ? "L" : "M"}${at(q.x)} ${at(q.y)}`).join("") + (p.closed ? "Z" : "")).join("");

/** What plugins gave for the same shapes and values: a job is worked out several times (the preview, the simulation, the
 *  file for the laser), and has to be the same one each time, also with a plugin that uses random numbers */
const had = new Map<string, { items: VectorItem[]; size: number }>();
const MOST_KEPT = 64_000_000;
function keep(key: string, items: VectorItem[], size: number) {
  had.set(key, { items, size });
  let all = [...had.values()].reduce((n, x) => n + x.size, 0);
  for (const [k, x] of had) { if (all <= MOST_KEPT || k === key) break; had.delete(k); all -= x.size; }
}

async function shaped(p: Plugin, layer: Layer, values: unknown, items: VectorItem[], auto: boolean): Promise<VectorItem[]> {
  const spec = p.manifest.layer!;
  const json = JSON.stringify({ type: layerType(layer), values: valuesOf(spec.fields, values), shapes: items.map((i) => ({ id: i.id, name: i.name, d: pathOf(i) })) });
  if (json.length > MOST_TEXT) throw new Error(t("The layer has too much detail for it."));
  // the layer too: the objects kept say which one they're on
  const key = `${p.manifest.id} ${p.stamp} ${layer.id} ${json}`, was = had.get(key);
  if (was) { had.delete(key); had.set(key, was); return was.items; }
  const made = readShapes(await layerShapes(p, json, auto), items);
  keep(key, made, json.length + made.reduce((n, i) => n + i.paths.reduce((k, q) => k + q.pts.length * 20, 0), 0));
  return made;
}

shaping.run = async <D extends Pick<Doc, "layers" | "items">>(d: D, layers: Layer[], auto: boolean): Promise<D> => {
  const outlines = (d as { pictureOutlines?: Record<string, unknown> }).pictureOutlines ?? {};
  const made = new Map<string, Item[]>();
  for (const l of layers) {
    let items = d.items.filter((i): i is VectorItem => i.layerId === l.id && i.kind === "vector");
    const on = pluginSettings(l).filter((s) => s.on), type = layerType(l)!;
    const gone = on.find((s) => !layerPlugins().some((p) => p.manifest.id === s.id));
    if (gone) throw new Error(missing(gone.name, l.name));
    // in the order they're installed, each with what the one before it made
    for (const p of layerPlugins()) {
      const s = on.find((x) => x.id === p.manifest.id);
      if (!s || !p.manifest.layer!.types.includes(type) || !items.length) continue;
      // said, not left out quietly: the job would be another one than the layer says
      if (!layerHere(p)) throw new Error(t("“{layer}” uses the plugin {name}, which isn't for this laser. Switch its setting off in the layer.", { layer: l.name, name: p.manifest.name }));
      try {
        // the planner traces these later, from the picture itself
        if (items.some((i) => outlines[i.id])) throw new Error(t("It can't work on a picture's outline."));
        items = await shaped(p, l, s.values, items, auto);
      } catch (e) {
        throw new Error(t("{name} couldn't work out “{layer}”: {error}", { name: p.manifest.name, layer: l.name, error: e instanceof Error ? e.message : String(e) }));
      }
    }
    made.set(l.id, items);
  }
  // where the layer's first object was, so what's in front stays in front
  const out: Item[] = [], done = new Set<string>();
  for (const i of d.items) {
    const m = i.kind === "vector" ? made.get(i.layerId) : undefined;
    if (!m) out.push(i);
    else if (!done.has(i.layerId)) { done.add(i.layerId); for (const x of m) out.push(x); }
  }
  return { ...d, items: out };
};
