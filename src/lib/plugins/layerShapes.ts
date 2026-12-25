// Plugins' settings on layers, as projects keep them, and the step that lets those plugins change the layers' shapes just
// before a job is made. The work itself is in jobShapes.ts, which puts itself in `shaping`: the jobs don't depend on it.
import { t } from "../i18n";
import { modeChoice } from "../layerMode";
import type { Doc, Layer } from "../types";
import { plain } from "./check";
import type { LayerType } from "./manifest";

export interface LayerSetting { id: string; on: boolean; name: string; values: unknown }

/** A layer's plugin settings. They come from project files, so nothing about them is taken for granted. */
export function pluginSettings(l: Pick<Layer, "plugins">): LayerSetting[] {
  const all: unknown = l.plugins;
  if (!all || typeof all !== "object" || Array.isArray(all)) return [];
  return Object.entries(all as Record<string, unknown>).flatMap(([id, v]) => {
    const o = (v && typeof v === "object" ? v : {}) as { on?: unknown; name?: unknown; values?: unknown };
    return [{ id, on: o.on === true, name: plain(o.name, 40) || plain(id, 80), values: o.values }];
  });
}

/** What plugins know this type of layer as; null: they can't have settings on it (pictures and tool layers) */
export const layerType = (l: Pick<Layer, "mode" | "cut">): LayerType | null =>
  l.mode === "image" || l.mode === "tool" ? null : l.mode === "fill" ? "engrave" : modeChoice(l) === "cut" ? "cut" : "line";

export const missing = (name: string, layer: string) =>
  t("“{layer}” needs the plugin {name}, which isn't installed or is off. Turn it on in the Plugins window, or switch its setting off in the layer.", { layer, name });

type Shapes = Pick<Doc, "layers" | "items">;
export const shaping: { run: (<D extends Shapes>(d: D, layers: Layer[], auto: boolean) => Promise<D>) | null } = { run: null };

/** The design with what plugins make of the layers they're on for; the same one if there are none. It throws if a plugin
 *  isn't there or fails, so the job isn't made. */
export async function withPluginShapes<D extends Shapes>(d: D, auto = false): Promise<D> {
  // not the tool layers Frame traces: they aren't engraved
  const layers = d.layers.filter((l) => l.enabled && !l.guide && layerType(l) && pluginSettings(l).some((s) => s.on) && d.items.some((i) => i.layerId === l.id));
  if (!layers.length) return d;
  if (!shaping.run) throw new Error(missing(pluginSettings(layers[0]).find((s) => s.on)!.name, layers[0].name));
  return shaping.run(d, layers, auto);
}
