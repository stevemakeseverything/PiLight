// The blade cutter's test file: one "F", 30 × 50 mm, near the cutter's zero (Device Settings ▸ Blade cutter). An F reads
// wrong as soon as it's mirrored or turned, and a ruler shows its size (the user, 2026-12-25).
import { save } from "@tauri-apps/plugin-dialog";
import { api } from "./api";
import { bladeMachineOf, bladeOf } from "./blade";
import { t } from "./i18n";
import { getState, makeLayer, toast } from "./store";
import type { Doc, Machine, Pt } from "./types";

const W = 30, H = 50;
/** the F from its top left corner, upright as on the screen */
const F: [number, number][] = [[0, 0], [W, 0], [W, 10], [10, 10], [10, 20], [22, 20], [22, 30], [10, 30], [10, H], [0, H]];

/** The F on a page of its own, 20 mm in from the cutter's zero. */
export function bladeTestDoc(m: Machine, like = getState().doc.layers[0]): Doc {
  const gap = 20;
  const x = m.origin === "center" ? (m.bedW - W) / 2 : m.origin === "rearRight" ? m.bedW - gap - W : gap;
  const y = m.origin === "center" ? (m.bedH - H) / 2 : m.origin === "frontLeft" ? m.bedH - gap - H : gap;
  // the blade as it's set on the design's first layer
  const layer = makeLayer(0, { name: "Test F", speed: 20, blade: { ...bladeOf(like ?? {}), weedBox: false } });
  const pts: Pt[] = F.map(([a, b]) => ({ x: x + a, y: y + b }));
  return { layers: [layer], items: [{ kind: "vector", id: "test-f", layerId: layer.id, name: "Test F", paths: [{ closed: true, pts }] }] };
}

/** Save the F for this cutter, as it's set in the open Device Settings. */
export async function saveBladeTest(m: Machine) {
  try {
    const out = await api.generate(bladeTestDoc(m), { ...m, startFrom: { ...m.startFrom, mode: "absolute" } });
    if (out.offBed) return toast(out.offBed, "error");
    const hpgl = bladeMachineOf(m).format === "hpgl";
    const path = await save({ filters: [hpgl ? { name: t("HPGL cut file"), extensions: ["plt", "hpgl"] } : { name: "G-code file", extensions: ["gcode", "nc", "gc"] }], defaultPath: `test-F.${hpgl ? "plt" : "gcode"}` });
    if (!path) return;
    await api.writeText(path, out.gcode);
    toast(t("Exported {v}", { v: String(path.split(/[\\/]/).pop()) }));
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), "error");
  }
}
