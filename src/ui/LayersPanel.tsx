import { crystalOn, INNER } from "../lib/crystal";
import { plasmaOf } from "../lib/plasma";
import { PlasmaLayerFields } from "./PlasmaFields";
import { BladeLayerFields } from "./BladeFields";
import { bladeOf, isBlade, isCutter } from "../lib/blade";
import { addSubLayer, commit, getState, layerName, makeLayer, ofMaterial, removeSubLayer, setState, toast, updateLayer, useStore } from "../lib/store";
import { useWin } from "../lib/panelsWindow";
import { canClean, findLayer, isSubKey, moveSub, runLastSubs, splitKey, subAsLayer, subKey } from "../lib/subLayers";
import { MenuIcon } from "./MenuIcon";
import type { Dither, Item, Layer, SubLayer } from "../lib/types";
import { Num, Section, Select, Toggle, useSpeedUnit, PopSelect } from "./fields";
import { fmtLen, fmtSpeed } from "../lib/units";
import { automatic, byHand } from "../lib/holdTabs";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { capsFor } from "../lib/caps";
import { laserSources, layerFieldsFor, twoTubes } from "../lib/pidev/layerFields";
import { differences, isFavorite, libraryType, summary, thicknessLabel, typeAndNameText } from "../lib/library";
import { chooseDither, MODE_CHOICES, modeChoice, modeHint, modeName, modePatch, modeText, turnPasses, type ModeChoice } from "../lib/layerMode";
import { applyEntry, materialLabel, saveForJobMaterial, saveLayerAsEntry, setJobMaterial, updateEntryFromLayer } from "../lib/libraryActions";
import { entriesOf, jobMaterials, materialState, sameMaterial, typePatch } from "../lib/jobMaterial";
import { fitsLayer, withGroups } from "../lib/actions";
import { api } from "../lib/api";
import { freeLayerColor, normColor } from "../lib/layerColors";
import { clearColorDefault, getColorDefault, saveColorDefault, useColorDefaults } from "../lib/layerColorDefaults";
import { LayerColorPicker } from "./LayerColorPicker";
import { LayerPlugins } from "./PluginPanel";
import { useKeyTip } from "./keyTip";
import { isMac } from "../lib/shortcuts";
import { getPrefs, setPrefs, usePrefs } from "../lib/prefs";
import { showLayerMenu } from "./contextMenu";
import { t } from "../lib/i18n";

/** Toggle whether holding tabs are displayed on selected shapes outside Place by Hand mode. */
function HoldingTabsVisBtn() {
  const show = usePrefs().showHoldingTabs;
  const tip = useKeyTip();
  return (
    <button
      className={`btn small ${show ? "on" : ""}`}
      title={tip("view.holdingTabs", show ? t("Hide holding tabs on canvas") : t("Show holding tabs on canvas"))}
      onClick={() => setPrefs({ ...getPrefs(), showHoldingTabs: !show })}
    >
      <MenuIcon id="view.holdingTabs" size={14} /> {show ? t("Visible") : t("Hidden")}
    </button>
  );
}

/** Overscan as a % of the speed, as LightBurn (run-out mm = speed × % / 100): of the speed the laser runs the
 * layer at (an X1 fill set faster than it scans runs at 600 mm/s). Some lasers' drivers set a shortest run-up for a
 * speed (the manufacturer's own: xTool Studio's on the X1 and P3, `plan::min_overscan`); the field then shows and
 * uses at least that. Otherwise the user's value rules. Old layers in mm show as the % they come to at their speed
 * until edited. */
function OverscanField({ layer, up }: { layer: Layer; up: (p: Partial<Layer>) => void }) {
  const machine = useStore((s) => s.machine);
  const [run, setRun] = useState<{ speed: number; minOverscan: number | null } | null>(null);
  useEffect(() => {
    let live = true;
    if (!machine) return setRun(null);
    api.layerRun(machine, layer).then((r) => live && setRun(r)).catch(() => live && setRun(null));
    return () => { live = false; };
  }, [machine, layer.speed, layer.mode, layer.dither]);
  const min = run?.minOverscan ?? null;
  // the speed the laser runs the layer at (the % is of this)
  const speed = Math.max(0.1, run?.speed ?? layer.speed);
  const pct = layer.overscanPct ?? (layer.overscan / speed) * 100;
  const minPct = min != null ? Math.ceil((min / speed) * 100 * 10) / 10 : 0;
  const su = useSpeedUnit("layer.speed");
  const units = useStore((s) => s.units);
  const shown = Math.max(Math.round(pct * 10) / 10, minPct);
  const mm = (speed * shown) / 100;
  return (
    <Num
      spin
      label={t("Overscan")}
      unit="%"
      value={shown}
      min={minPct}
      step={0.5}
      onChange={(overscanPct) => up({ overscanPct, overscanAuto: false })}
      hint={min != null
        ? t("{len} at {speed} · this laser needs at least {min}", { len: fmtLen(mm, units), speed: fmtSpeed(speed, su), min: fmtLen(min, units) })
        : t("{len} at {speed}: laser-off run-out so the head is at speed", { len: fmtLen(mm, units), speed: fmtSpeed(speed, su) })}
    />
  );
}

export function LayersPanel() {
  const layers = useStore((s) => s.doc.layers);
  const items = useStore((s) => s.doc.items);
  const active = useStore((s) => s.activeLayerId);
  const sel = useStore((s) => s.selection);
  const machine = useStore((s) => s.machine);
  const units = useStore((s) => s.units);
  // which laser-specific fields show, and their ranges: from the laser's driver and device file (pidev/layerFields.ts)
  const fields = useMemo(() => layerFieldsFor(machine), [machine]);
  const has = fields.has;
  const rng = fields.range;
  /** JCZ (EZCAD) cards: frequency and Q-pulse sit with speed, before Scan angle */
  const sourceFirst = fields.sourceFirst;
  // lasers with two sources (xTool F2 Ultra: MOPA + diode) pick one per layer; the diode has no frequency
  const sources = useMemo(() => laserSources(machine), [machine]);
  const isDualTube = twoTubes(machine);
  const [editTube, setEditTube] = useState<1 | 2>(1);
  // plasma and blade cutters only cut lines: no laser settings, no air, Cut and Tool only
  const plasma = isCutter(machine);
  const blade = isBlade(machine);
  // the layer or sub-layer being edited (a sub-layer as a layer, keyed "<layer>~<sub>": src/lib/subLayers.ts)
  const layer = findLayer(layers, active) ?? layers[0];
  const isSub = !!layer && isSubKey(layer.id);
  // automatic holding tabs: every shape gets some, so none has a lead-in or an overcut (0 per shape: only those placed by hand)
  const tabbed = !!layer?.tabs && layer.tabCount > 0;
  const tool = useStore((s) => s.tool);
  const doc = useStore((s) => s.doc);
  const placed = useMemo(() => (layer?.tabs ? byHand(doc, splitKey(layer.id)[0]) : 0), [doc, layer?.tabs, layer?.id]);
  // keep the selected tube tab pointing at an active tube when switching layers
  useEffect(() => {
    if (!isDualTube || !layer) return;
    const src = layer.laserSource === "2" ? "2" : layer.laserSource === "both" ? "both" : "";
    if (src === "2") setEditTube(2);
    else if (src === "") setEditTube(1);
  }, [isDualTube, layer?.id]);
  const parentId = layer ? splitKey(layer.id)[0] : undefined;
  const counts = new Map<string, number>();
  items.forEach((i) => counts.set(i.layerId, (counts.get(i.layerId) ?? 0) + 1));

  const colorDefaults = useColorDefaults();
  const savedColorDefault = layer && !isSub && layer.mode !== "tool" ? colorDefaults[normColor(layer.color)] : undefined;
  const hasColorDefault = !!savedColorDefault;

  const addLayer = () => {
    const color = freeLayerColor(layers);
    const saved = getColorDefault(color);
    const l = ofMaterial(makeLayer(layers.length, { ...(saved ? structuredClone(saved) : {}), name: layerName(layers.length), color }));
    commit({ ...getState().doc, layers: [...layers, l] }, { activeLayerId: l.id });
  };
  // the − button deletes the selected layer: never the last one, nor one that has objects on it
  const cantRemove = (id: string | undefined) =>
    !id ? t("No layer selected")
    : isSubKey(id) ? null
    : layers.length < 2 ? t("A design needs at least one layer")
    : counts.get(id) ? t("This layer has objects on it: move or delete them first")
    : null;
  const removeLayer = (id: string) => {
    if (cantRemove(id)) return;
    if (isSubKey(id)) return removeSubLayer(id);
    const at = layers.findIndex((l) => l.id === id);
    const rest = layers.filter((l) => l.id !== id);
    // the layer below takes its place as the selected one (or the one above, at the bottom)
    commit({ ...getState().doc, layers: rest }, { activeLayerId: rest[Math.min(at, rest.length - 1)]?.id ?? "" });
  };
  // remove every layer with nothing on it, with its sub-layers (PiLight adds layers as you pick settings, so
  // empty ones pile up; the user, 2026-12-10). A design keeps at least one layer.
  const unused = layers.filter((l) => !counts.get(l.id));
  const removable = unused.length === layers.length ? unused.slice(1) : unused;
  const removeUnused = () => {
    if (!removable.length) return;
    const gone = new Set(removable.map((l) => l.id));
    const rest = layers.filter((l) => !gone.has(l.id));
    const keep = rest.some((l) => l.id === active || active.startsWith(l.id + "~"));
    commit({ ...getState().doc, layers: rest }, keep ? {} : { activeLayerId: rest[0]?.id ?? "" });
    toast(removable.length === 1 ? t("Removed 1 unused layer") : t("Removed {n} unused layers", { n: removable.length }));
  };
  const invertLayerOutput = () => {
    if (!layers.length) return;
    const nextLayers = layers.map((l) => ({ ...l, enabled: !l.enabled }));
    commit({ ...getState().doc, layers: nextLayers });
  };
  const invertLayerHidden = () => {
    if (!layers.length) return;
    const nextLayers = layers.map((l) => ({ ...l, hidden: !l.hidden }));
    const nowHidden = new Set(nextLayers.filter((l) => l.hidden).map((l) => l.id));
    const st = getState();
    const nextSel = withGroups(st.selection.filter((sid) => {
      const it = st.doc.items.find((i) => i.id === sid);
      return !it || !nowHidden.has(it.layerId);
    }));
    commit({ ...st.doc, layers: nextLayers }, { selection: nextSel });
  };
  const showAllLayers = () => {
    if (!layers.some((l) => l.hidden)) return;
    commit({ ...getState().doc, layers: layers.map((l) => (l.hidden ? { ...l, hidden: false } : l)) });
  };
  const outputAllLayers = () => {
    if (!layers.some((l) => !l.enabled)) return;
    commit({ ...getState().doc, layers: layers.map((l) => (l.enabled ? l : { ...l, enabled: true })) });
  };
  const [bulkMenuPos, setBulkMenuPos] = useState<{ left: number; top: number } | null>(null);
  const bulkBtnRef = useRef<HTMLButtonElement>(null);
  const bulkMenuRef = useRef<HTMLDivElement>(null);
  // drag a layer up or down to change the order layers run in (top first); a short press is a click
  const listRef = useRef<HTMLDivElement>(null);
  const parent = layers.find((l) => l.id === parentId);
  // the active sub-layer, when it can clean between its layer's slices
  const cleaner = isSub && parent ? parent.subs?.find((s) => subKey(parent.id, s.id) === layer!.id && canClean(parent, s)) : undefined;
  const activeLast = runLastSubs(layers).some((x) => subKey(x.layer.id, x.sub.id) === active); // its row moves to the bottom
  // the list scrolls past six layers: keep the active one in view
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(active)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, layers.length, activeLast]);
  const [dropAt, setDropAt] = useState<number | null>(null); // insertion index while dragging
  const win = useWin();
  useEffect(() => {
    if (!bulkMenuPos) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (bulkMenuRef.current?.contains(target) || bulkBtnRef.current?.contains(target)) return;
      setBulkMenuPos(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setBulkMenuPos(null); };
    win.addEventListener("mousedown", onDown, true);
    win.addEventListener("keydown", onKey);
    return () => {
      win.removeEventListener("mousedown", onDown, true);
      win.removeEventListener("keydown", onKey);
    };
  }, [bulkMenuPos, win]);
  const dragging = useRef<{ id: string; y0: number; moved: boolean; at: number | null } | null>(null);
  const swallowClick = useRef(false);
  const rowDown = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input")) return;
    dragging.current = { id, y0: e.clientY, moved: false, at: null };
    const onMove = (ev: PointerEvent) => {
      const d = dragging.current;
      if (!d) return;
      if (!d.moved && Math.abs(ev.clientY - d.y0) < 5) return;
      d.moved = true;
      win.document.body.classList.add("dragging-layer");
      const rows = [...(listRef.current?.querySelectorAll<HTMLElement>(".layer-row:not(.sub)") ?? [])];
      let at = rows.length;
      for (let k = 0; k < rows.length; k++) {
        const r = rows[k].getBoundingClientRect();
        if (ev.clientY < r.top + r.height / 2) { at = k; break; }
      }
      d.at = at;
      setDropAt(at);
    };
    const onUp = () => {
      win.removeEventListener("pointermove", onMove);
      win.removeEventListener("pointerup", onUp);
      win.document.body.classList.remove("dragging-layer");
      const d = dragging.current;
      dragging.current = null;
      setDropAt(null);
      if (!d?.moved || d.at == null) return;
      swallowClick.current = true; // the click that ends a drag isn't a click on a layer
      setTimeout(() => (swallowClick.current = false), 0);
      const ls = [...getState().doc.layers];
      const from = ls.findIndex((l) => l.id === d.id);
      const to = d.at > from ? d.at - 1 : d.at;
      if (from < 0 || to === from) return;
      const [l] = ls.splice(from, 1);
      ls.splice(to, 0, l);
      commit({ ...getState().doc, layers: ls });
    };
    win.addEventListener("pointermove", onMove);
    win.addEventListener("pointerup", onUp);
  };
  // drag a sub-layer up or down among its layer's sub-layers (the order they run in); a short press is a click
  const [subDrop, setSubDrop] = useState<{ parent: string; last: boolean; at: number } | null>(null);
  const subDown = (e: React.PointerEvent, parentId: string, sub: SubLayer) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input")) return;
    e.stopPropagation();
    const y0 = e.clientY;
    let moved = false, at: number | null = null;
    const rowsOf = () => [...(listRef.current?.querySelectorAll<HTMLElement>(`.layer-row.sub[data-parent="${CSS.escape(parentId)}"][data-last="${sub.runLast ? 1 : 0}"]`) ?? [])];
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientY - y0) < 5) return;
      moved = true;
      win.document.body.classList.add("dragging-layer");
      const rows = rowsOf();
      at = rows.length;
      for (let k = 0; k < rows.length; k++) {
        const r = rows[k].getBoundingClientRect();
        if (ev.clientY < r.top + r.height / 2) { at = k; break; }
      }
      setSubDrop({ parent: parentId, last: !!sub.runLast, at });
    };
    const onUp = () => {
      win.removeEventListener("pointermove", onMove);
      win.removeEventListener("pointerup", onUp);
      win.document.body.classList.remove("dragging-layer");
      setSubDrop(null);
      if (!moved || at == null) return;
      swallowClick.current = true;
      setTimeout(() => (swallowClick.current = false), 0);
      const doc = getState().doc;
      const l = doc.layers.find((x) => x.id === parentId);
      const subs = moveSub(l?.subs ?? [], sub.id, at);
      if (!subs) return;
      commit({ ...doc, layers: doc.layers.map((x) => (x.id === parentId ? { ...x, subs } : x)) });
    };
    win.addEventListener("pointermove", onMove);
    win.addEventListener("pointerup", onUp);
  };
  // layers that hold something selected (marked in the list)
  const chosen = new Set(sel);
  const picked = items.filter((it) => chosen.has(it.id));
  const selLayers = new Set(picked.map((it) => it.layerId));
  // selecting something brings up its layer's settings (however it was selected)
  const selKey = sel.join(",");
  useEffect(() => {
    if (!selLayers.size || selLayers.has(splitKey(getState().activeLayerId)[0])) return;
    setState({ activeLayerId: picked[0].layerId });
  }, [selKey]);
  // pictures go only on Image layers; shapes and text on any other kind
  const fits = fitsLayer;
  // clicking a layer moves the selected shapes there, never pictures: each has a layer of its own, and one still selected
  // after importing went along unnoticed with a click meant to look at a layer (PiLight#125). Command-click (Ctrl-click)
  // moves everything selected that suits the layer, images too (the user, 2027-01-02), and so does Move to Layer.
  const pickedShapes = picked.filter((it) => it.kind !== "image");
  /** Shift-click: select what's on layer `l`, so it shows on the design (PiLight#178). */
  const selectLayer = (l: Layer) => {
    if (l.hidden || l.locked) return toast(t("“{name}” is hidden or locked, so nothing on it can be selected.", { name: l.name }));
    const on = items.filter((it) => it.layerId === l.id).map((it) => it.id);
    if (!on.length) return toast(t("There's nothing on “{name}”.", { name: l.name }));
    setState({ selection: on, tool: "select", nodeSel: [], inGroup: null, activeLayerId: l.id });
  };
  /** Move the selected shapes and text (or `what`) onto layer `l`, and say so. */
  const assign = (l: Layer, what: Item[] = pickedShapes) => {
    const set = new Set(what.filter((it) => fits(it, l) && it.layerId !== l.id).map((it) => it.id));
    if (!set.size) return;
    commit({ ...getState().doc, items: items.map((it) => (set.has(it.id) ? { ...it, layerId: l.id } : it)) });
    toast(set.size === 1 ? t("Moved 1 object to “{name}”", { name: l.name }) : t("Moved {n} objects to “{name}”", { n: set.size, name: l.name }));
  };

  const su = useSpeedUnit("layer.speed");
  const plasmaSu = useSpeedUnit("plasma.speed", "mm/min");
  const up = (p: Partial<Layer>) => layer && updateLayer(layer.id, p);
  const passesField = () => layer && (
    <Num
      label={layer.mode === "image" && layer.dither === "slices" ? t("Slices") : t("Passes")}
      value={layer.passes}
      min={1}
      max={layer.mode === "image" && layer.dither === "slices" ? 256 : 100}
      step={1}
      onChange={(passes) => up({ passes: Math.round(passes) })}
      hint={layer.mode === "image" && layer.dither === "slices" ? t("One pass per depth step: each pass burns only what is darker than the one before, so black is burned deepest and white not at all") : undefined}
    />
  );
  const frequencyField = () => {
    const r = rng("frequency");
    return (
      <Num label={t("Frequency")} unit="kHz" value={layer.frequencyKhz} min={r.min ?? 1} max={r.max} step={r.step ?? 5} onChange={(frequencyKhz) => up({ frequencyKhz })}
        hint={r.hint ?? (r.max !== undefined && sourceFirst ? t("This laser takes {min}–{max} kHz", { min: r.min ?? 1, max: r.max }) : undefined)} />
    );
  };
  // hiding / locking a layer also lets go of anything selected on it, but not of half a group: it stays one object
  const setLayerFlag = (id: string, p: Partial<Layer>) => {
    updateLayer(id, p);
    if (p.hidden || p.locked) setState({ selection: withGroups(getState().selection.filter((sid) => getState().doc.items.find((i) => i.id === sid)?.layerId !== id)) });
  };

  /** Another type for a layer or a sub-layer, picked in its row or at the top of its settings */
  const setMode = (key: string, c: ModeChoice) => {
    const l = findLayer(layers, key)!, next = { ...l, ...modePatch(c) };
    // keep pictures on Image layers and everything else off them
    // a sub-layer burns what suits its type of its layer's objects (src/lib/subLayers.ts): any type will do
    if (!isSubKey(key) && items.some((it) => it.layerId === key && !fitsLayer(it, next)))
      return toast(next.mode === "image" ? t("This layer has shapes or text on it, so it can't become an Image layer.") : t("This layer has images on it, so it has to stay an Image layer."), "error");
    const st = getState();
    updateLayer(key, typePatch(l, c, st.doc.material, st.library.entries, st.machine));
    setState({ activeLayerId: key });
  };
  /** A layer's type as the lists show it, and the types it can change to */
  const typesFor = (l: Pick<Layer, "mode" | "cut">) => {
    // a torch cuts a Line layer just as it cuts a Cut one, so a plasma cutter shows it as Cut (no Line in its list)
    const shown: ModeChoice = plasma && modeChoice(l) === "line" ? "cut" : modeChoice(l);
    const options = MODE_CHOICES.map(([v]) => v).filter((v) => (v === "inner") === (shown === "inner") && (!plasma || v === "cut" || v === "tool" || v === shown));
    return { shown, options };
  };
  /** What a row says about its layer: its type, to pick another, and then `text` without the type it starts with */
  const rowText = (key: string, l: Pick<Layer, "mode" | "cut">, text: string) => {
    const { shown, options } = typesFor(l);
    return (
      <>
        {/* clicks here, and in the list, aren't clicks on the row */}
        <span className="row-mode" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
          {options.length > 1 ? <PopSelect className="unit" value={shown} hint={`${t("Layer type: click to change it")}\n${modeHint(shown)}`} options={options.map((v) => ({ value: v, label: modeText(v) }))} onChange={(c) => setMode(key, c as ModeChoice)} /> : modeText(shown)}
        </span>
        <div className="layer-sub">{text.replace(/^[^·•]*[·•]\s*/, "")}</div>
      </>
    );
  };

  const lastSubs = runLastSubs(layers);
  /** A sub-layer's row: the `si`th of the `n` its layer has in that place (under it, or at the bottom of the list) */
  const subRow = (l: Layer, sl: SubLayer, si: number, n: number) => {
    const key = subKey(l.id, sl.id);
    // off with its layer too: its own setting stays for when the layer is back on
    const out = l.enabled && sl.enabled;
    const drop = subDrop?.parent === l.id && subDrop.last === !!sl.runLast ? (subDrop.at === si ? "drop-above" : subDrop.at === n && si === n - 1 ? "drop-below" : "") : "";
    return (
      <div
        key={key}
        data-key={key}
        data-parent={l.id}
        data-last={sl.runLast ? 1 : 0}
        onPointerDown={(e) => subDown(e, l.id, sl)}
        className={`layer-row sub ${sl.runLast ? "last" : ""} ${drop} ${key === layer?.id ? "active" : ""} ${out ? "" : "off"}`}
        title={sl.runLast ? t("Sub-layer of “{name}”, set to run last: burns after every layer. Click to show its settings", { name: l.name }) : t("Sub-layer of “{name}”: runs over its objects after it, in this order. Click to show its settings; drag to change the order", { name: l.name })}
        onClick={() => { if (!swallowClick.current) setState({ activeLayerId: key }); }}
        onContextMenu={(e) => { e.preventDefault(); showLayerMenu(key).catch(() => {}); }}
      >
        {/* its own remove button, where a tree's branch would be: plain to see which sub-layer goes */}
        <button
          className="sub-remove"
          title={t("Remove sub-layer “{name}”", { name: sl.name })}
          aria-label={t("Remove sub-layer “{name}”", { name: sl.name })}
          onClick={(e) => { e.stopPropagation(); removeSubLayer(key); }}
        >
          <MenuIcon id="layer.removeSub" size={10} />
        </button>
        {sl.runLast && <span className="swatch" style={{ background: l.color }} />}
        <div className="layer-main">
          <div className="layer-name">{sl.runLast ? `${l.name} ▸ ${sl.name}` : sl.name}</div>
          {rowText(key, sl, sl.mode === "tool" ? t("tool · not engraved") : t("{mode} · {speed} · {power}{passes}", { mode: modeName(sl).toLowerCase(), speed: fmtSpeed(sl.speed, su), power: !has("power") ? `${sl.frequencyKhz} kHz` : `${sl.powerMax}%`, passes: sl.passes > 1 ? ` · ×${sl.passes}` : "" }))}
        </div>
        {!(sl.cleanEvery && canClean(l, sl)) && <RowMaterial layer={subAsLayer(l, sl)} />}
        {/* a sub-layer is shown and locked with its layer: keep the space so the output dots line up */}
        <button className="layer-flag" style={{ visibility: "hidden" }} tabIndex={-1} aria-hidden>◉</button>
        <button className="layer-flag" style={{ visibility: "hidden" }} tabIndex={-1} aria-hidden>🔓</button>
        <button
          className={`eye ${out ? "on" : ""}`}
          disabled={!l.enabled}
          title={!l.enabled ? t("Output off with its layer “{name}”", { name: l.name }) : sl.enabled ? t("Output on — click to skip this sub-layer") : t("Output off")}
          onClick={(e) => { e.stopPropagation(); updateLayer(key, { enabled: !sl.enabled }); }}
        >
          {out ? "●" : "○"}
        </button>
        {sl.mode !== "tool" ? (
          <button
            className={`air ${sl.airAssist ? "on" : ""}`}
            title={sl.airAssist ? t("Air assist on — click to turn it off for this layer") : t("Air assist off — click to turn it on")}
            onClick={(e) => { e.stopPropagation(); updateLayer(key, { airAssist: !sl.airAssist }); }}
          >
            <MenuIcon id="layer.air" size={16} />
          </button>
        ) : <span className="air" style={{ visibility: "hidden" }}><svg width="16" height="16" /></span>}
      </div>
    );
  };

  return (
    <Section
      className="layers-section"
      right={<div style={{ marginLeft: 0, marginRight: "auto", display: "flex", alignItems: "center", gap: 2 }}>
        {/* on the left, in the order + − sub-layer, remove unused (the user, 2026-12-08 / 12-10) */}
        <button className="icon-btn" title={t("Add layer")} aria-label={t("Add layer")} onClick={addLayer} style={{ display: "inline-flex", alignItems: "center", padding: "3px 6px" }}>
          {/* drawn, so it's the size of the panel's other icons (the ＋ character came out small) */}
          <MenuIcon id="layer.add" size={16} />
        </button>
        <button
          className="icon-btn"
          title={isSub ? t("Delete the selected sub-layer") : cantRemove(layer?.id) ? t("Delete the selected layer ({reason})", { reason: cantRemove(layer?.id)!.toLowerCase() }) : t("Delete the selected layer")}
          aria-label={t("Delete layer")}
          disabled={!!cantRemove(layer?.id)}
          onClick={() => layer && removeLayer(layer.id)}
          style={{ display: "inline-flex", alignItems: "center", padding: "3px 6px" }}
        >
          <MenuIcon id="layer.delete" size={16} />
        </button>
        <button
          className="icon-btn"
          title={t("Add a sub-layer to the selected layer: another pass over its objects with its own settings, run after it")}
          aria-label={t("Add sub-layer")}
          disabled={!parentId || layer?.mode === "inner"}
          onClick={() => parentId && addSubLayer(parentId)}
          style={{ display: "inline-flex", alignItems: "center", padding: "3px 6px" }}
        >
          {/* a branch with a plus: a child row under the layer */}
          <MenuIcon id="layer.addSub" size={16} />
        </button>
        <button
          className="icon-btn"
          title={removable.length ? t("Remove unused layers: the {n} with nothing on them", { n: removable.length }) : t("Remove unused layers (none now: every layer has something on it)")}
          aria-label={t("Remove unused layers")}
          disabled={!removable.length}
          onClick={removeUnused}
          style={{ display: "inline-flex", alignItems: "center", padding: "3px 6px" }}
        >
          {/* two layer rows and a cross: empty layers cleared away */}
          <MenuIcon id="layer.removeUnused" size={16} />
        </button>
        <button
          ref={bulkBtnRef}
          className={`icon-btn${bulkMenuPos ? " on" : ""}`}
          title={t("Layer visibility & output actions")}
          aria-label={t("Layer visibility & output actions")}
          aria-expanded={!!bulkMenuPos}
          disabled={!layers.length}
          onClick={() => {
            if (bulkMenuPos) return setBulkMenuPos(null);
            const r = bulkBtnRef.current?.getBoundingClientRect();
            if (!r) return;
            setBulkMenuPos({ left: Math.min(r.left, win.innerWidth - 190), top: r.bottom + 4 });
          }}
          style={{ display: "inline-flex", alignItems: "center", gap: 2, padding: "3px 5px" }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <circle cx="4.5" cy="5.2" r="2.2" fill="currentColor" />
            <circle cx="11.5" cy="10.8" r="2.2" />
            <path d="M8.2 4.8h4m-1.5-1.5 1.5 1.5-1.5 1.5M7.8 11.2h-4m1.5-1.5-1.5 1.5 1.5 1.5" />
          </svg>
          <span style={{ fontSize: 9, opacity: 0.75, lineHeight: 1 }}>▾</span>
        </button>
        {bulkMenuPos && createPortal(
          <div
            ref={bulkMenuRef}
            className="layer-bulk-menu"
            style={{ position: "fixed", left: bulkMenuPos.left, top: bulkMenuPos.top, zIndex: 1200 }}
            role="menu"
          >
            <button type="button" role="menuitem" onClick={() => { invertLayerHidden(); setBulkMenuPos(null); }}>
              <span>◉⇄◌</span> {t("Invert Visible")}
            </button>
            <button type="button" role="menuitem" onClick={() => { invertLayerOutput(); setBulkMenuPos(null); }}>
              <span>●⇄○</span> {t("Invert Output")}
            </button>
            <div className="layer-bulk-sep" />
            <button type="button" role="menuitem" disabled={!layers.some((l) => l.hidden)} onClick={() => { showAllLayers(); setBulkMenuPos(null); }}>
              <span>◉</span> {t("All Visible")}
            </button>
            <button type="button" role="menuitem" disabled={!layers.some((l) => !l.enabled)} onClick={() => { outputAllLayers(); setBulkMenuPos(null); }}>
              <span>●</span> {t("All Output")}
            </button>
          </div>,
          win.document.body,
        )}
      </div>}
    >
      <JobMaterialPicker />
      <div className="layer-list" ref={listRef} title={t("Layers run from the top down. Drag a layer to change the order")}>
        {layers.map((l, i) => (
          <Fragment key={l.id}>
          <div
            data-key={l.id}
            onPointerDown={(e) => rowDown(e, l.id)}
            onContextMenu={(e) => { e.preventDefault(); showLayerMenu(l.id, () => selectLayer(l)).catch(() => {}); }}
            className={`layer-row ${dropAt === i ? "drop-above" : ""} ${dropAt === layers.length && i === layers.length - 1 ? "drop-below" : ""} ${l.id === layer?.id ? "active" : ""} ${l.enabled ? "" : "off"} ${selLayers.has(l.id) ? "has-sel" : ""} ${pickedShapes.length && !picked.some((it) => fits(it, l)) ? "no-fit" : ""}`}
            title={
              (pickedShapes.length && !picked.some((it) => fits(it, l)) ? t("Only images can go on an Image layer")
              : pickedShapes.some((it) => fits(it, l)) ? t("Move the selected objects to “{name}”", { name: l.name })
              : t("Show “{name}” settings", { name: l.name })) + (picked.some((it) => it.kind === "image" && it.layerId !== l.id && fits(it, l)) ? "\n" + t("{key}-click: move the selected image here", { key: isMac ? "⌘" : "Ctrl" }) : "") + "\n" + t("Shift-click: select everything on it")
            }
            onClick={(e) => {
              if (swallowClick.current) return;
              if (e.shiftKey) return selectLayer(l);
              if ((isMac ? e.metaKey : e.ctrlKey) && picked.length) {
                if (!picked.some((it) => fits(it, l))) return toast(t("Only images can go on an Image layer"));
                assign(l, picked);
              } else if (pickedShapes.length) {
                // with shapes selected, clicking a layer puts them there; a layer that suits nothing selected does nothing
                if (!picked.some((it) => fits(it, l))) return;
                assign(l);
              }
              setState({ activeLayerId: l.id });
            }}
          >
            <span className="swatch" style={{ background: l.color }} />
            <div className="layer-main">
              <div className="layer-name">{l.name}</div>
              {rowText(l.id, l, blade && l.mode === "line" ? t("cut · {speed} · blade {offset} mm · {n} obj", { speed: fmtSpeed(l.speed, su), offset: bladeOf(l).offset, n: counts.get(l.id) ?? 0 }) : plasma && l.mode === "line" ? t("cut · {speed} · kerf {kerf} mm · {n} obj", { speed: fmtSpeed(l.speed, plasmaSu), kerf: plasmaOf(l, machine).kerf, n: counts.get(l.id) ?? 0 }) : l.mode === "inner" ? t("{mode} · {power} · {time} µs a dot", { mode: modeName(l).toLowerCase(), power: `${l.powerMax}%`, time: l.dotTime ?? INNER.dotTime }) : l.mode === "tool" ? t("tool · framed, not engraved · {n} obj", { n: counts.get(l.id) ?? 0 }) : t("{mode} · {speed} · {power}{passes} · {n} obj", { mode: modeName(l).toLowerCase(), speed: fmtSpeed(l.speed, su), power: !has("power") ? `${l.frequencyKhz} kHz` : `${l.powerMax}%`, passes: l.passes > 1 ? ` · ×${l.passes}` : "", n: counts.get(l.id) ?? 0 }))}
            </div>
            <RowMaterial layer={l} />
            <button
              className={`layer-flag ${l.hidden ? "set" : ""}`}
              title={l.hidden ? t("Hidden on the canvas — click to show (output is separate)") : t("Hide on the canvas (still cuts if output is on)")}
              onClick={(e) => { e.stopPropagation(); setLayerFlag(l.id, { hidden: !l.hidden }); }}
            >
              {l.hidden ? "◌" : "◉"}
            </button>
            <button
              className={`layer-flag ${l.locked ? "set" : ""}`}
              title={l.locked ? t("Locked — can't be selected or moved. Click to unlock") : t("Lock: keep visible but unselectable (jigs, templates)")}
              onClick={(e) => { e.stopPropagation(); setLayerFlag(l.id, { locked: !l.locked }); }}
            >
              {l.locked ? "🔒" : "🔓"}
            </button>
            <button
              className={`eye ${l.enabled ? "on" : ""}`}
              title={l.enabled ? t("Output on — click to skip this layer") : t("Output off")}
              onClick={(e) => { e.stopPropagation(); updateLayer(l.id, { enabled: !l.enabled }); }}
            >
              {l.enabled ? "●" : "○"}
            </button>
            {l.mode !== "tool" && !plasma && (
              <button
                className={`air ${l.airAssist ? "on" : ""}`}
                title={l.airAssist ? t("Air assist on — click to turn it off for this layer") : t("Air assist off — click to turn it on")}
                onClick={(e) => { e.stopPropagation(); updateLayer(l.id, { airAssist: !l.airAssist }); }}
              >
                {/* a fan: four blades round a hub */}
                <MenuIcon id="layer.air" size={16} />
              </button>
            )}
            {/* tool layers aren't burned: keep the space so the output dots line up */}
            {l.mode === "tool" && <span className="air" style={{ visibility: "hidden" }}><svg width="16" height="16" /></span>}
          </div>
          {/* its sub-layers, as child rows: run after it, in this order */}
          {(() => { const own = (l.subs ?? []).filter((x) => !x.runLast); return own.map((sl, si) => subRow(l, sl, si, own.length)); })()}
          </Fragment>
        ))}
        {/* sub-layers that wait for every layer: at the bottom, so the list still reads in the order things burn */}
        {lastSubs.length > 0 && <div className="layer-last-head">{t("Run last")}</div>}
        {lastSubs.map(({ layer: l, sub: sl }) => {
          const own = lastSubs.filter((x) => x.layer === l);
          return subRow(l, sl, own.findIndex((x) => x.sub === sl), own.length);
        })}
      </div>

      {layer && (
        <div className="layer-settings">
          <div className="field">
            <span className="field-label">{isSub ? t("Sub-layer of “{name}”", { name: layers.find((l) => l.id === parentId)?.name ?? "" }) : t("Layer")}</span>
            <div className="row name-row">
              {isSub ? <span className="swatch" style={{ background: layer.color }} title={t("A sub-layer uses its layer's color")} /> : <LayerColorPicker layer={layer} layers={layers} onPick={(color) => up({ color })} />}
              <input className="name-input" value={layer.name} placeholder={t("Layer Name")} onChange={(e) => up({ name: e.target.value })} />
            {!isSub && layer.mode !== "tool" && layer.mode !== "inner" && (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    title={`${t("Make Default")}\n${t("Save this layer's mode, speed, power and settings as the default for this layer color")}`}
                    aria-label={t("Make Default")}
                    onClick={() => {
                      saveColorDefault(layer);
                      toast(t("Saved default settings for “{name}” ({color})", { name: layer.name, color: layer.color }));
                    }}
                  >
                    <MenuIcon id="layer.makeDefault" />
                  </button>
                  {hasColorDefault && savedColorDefault && (
                    <>
                      <button
                        type="button"
                        className="icon-btn"
                        title={`${t("To Default")}\n${t("Apply the saved default settings for this layer color to this layer")}`}
                        aria-label={t("To Default")}
                        onClick={() => {
                          const patch = structuredClone(savedColorDefault);
                          const next = { ...layer, ...patch };
                          if (items.some((it) => it.layerId === layer.id && !fitsLayer(it, next))) {
                            return toast(next.mode === "image"
                              ? t("This layer has shapes or text on it, so it can't become an Image layer.")
                              : t("This layer has images on it, so it has to stay an Image layer."), "error");
                          }
                          up(patch);
                          toast(t("Applied default settings for “{name}” ({color})", { name: layer.name, color: layer.color }));
                        }}
                      >
                        <MenuIcon id="layer.toDefault" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title={t("Clear saved default settings for this layer color")}
                        aria-label={t("Clear saved default settings for this layer color")}
                        onClick={() => {
                          clearColorDefault(layer.color);
                          toast(t("Cleared saved default for {color}", { color: layer.color }));
                        }}
                      >
                        <MenuIcon id="layer.clearDefault" />
                      </button>
                    </>
                  )}
                </>
            )}
            </div>
          </div>
          {/* lasers with two sources: Ruida dual-tube gets compact ON/OFF pills sharing Power/Min fields; others keep dropdown */}
          {sources && layer.mode !== "tool" && (isDualTube ? (() => {
            const src = layer.laserSource === "2" ? "2" : layer.laserSource === "both" ? "both" : "";
            const t1On = src !== "2";
            const t2On = src === "2" || src === "both";
            const cur = editTube === 2 ? 2 : 1;
            const toggleTube = (which: 1 | 2, on: boolean) => {
              const next1 = which === 1 ? on : t1On;
              const next2 = which === 2 ? on : t2On;
              if (!next1 && !next2) return; // keep at least one tube enabled
              const nextSrc = next1 && next2 ? "both" : next2 ? "2" : "";
              const patch: Partial<Layer> = { laserSource: nextSrc };
              if (which === 2 && on && layer.power2 === undefined) {
                patch.power2 = layer.powerMax;
                patch.cornerPower2 = layer.cornerPower;
              }
              up(patch);
              if (on) setEditTube(which);
              else setEditTube(which === 1 ? 2 : 1);
            };
            return (
              <div className="tube-bar" role="group" aria-label={t("Laser tubes")}>
                {([1, 2] as const).map((n) => {
                  const on = n === 1 ? t1On : t2On;
                  const active = cur === n;
                  return (
                    <div key={n} className={`tube-pill${active ? " active" : ""}${on ? "" : " off"}`}>
                      <button type="button" className="tube-select" onClick={() => setEditTube(n)} title={t("Edit Laser {n} power settings", { n })}>
                        <span className={`tube-radio${active ? " on" : ""}`} />
                        <span>{t("Laser {n}", { n })}</span>
                      </button>
                      <label className="tube-switch" title={on ? t("Turn Laser {n} off", { n }) : t("Turn Laser {n} on", { n })}>
                        <input type="checkbox" checked={on} disabled={on && (n === 1 ? !t2On : !t1On)} onChange={(e) => toggleTube(n, e.target.checked)} />
                        <span>{on ? t("ON") : t("OFF")}</span>
                      </label>
                    </div>
                  );
                })}
              </div>
            );
          })() : (
            <Select<string> label={sources.label} value={sources.of(layer.laserSource)} options={sources.options} onChange={(laserSource) => up({ laserSource })} hint={sources.hint} />
          ))}
          {/* the layer's type: here as well as in its row (the user, 2027-01-02) */}
          {(() => {
            const { shown, options } = typesFor(layer);
            const pick = <Select<ModeChoice> label={t("Mode")} value={shown} options={options.map((v) => [v, modeText(v)] as [ModeChoice, string])} hint={modeHint(shown)} onChange={(c) => setMode(layer.id, c)} />;
            return layer.mode === "inner" && !plasma ? <div className="grid2">{pick}{passesField()}</div> : pick;
          })()}
          {plasma && layer.mode !== "tool" ? (
            <>
              {layer.mode !== "line" ? <div className="warning">{blade ? t("A blade cutter only cuts lines. Set this layer to Cut, or turn its output off.") : t("A plasma cutter only cuts lines. Set this layer to Cut, or turn its output off.")}</div> : blade ? <BladeLayerFields layer={layer} up={up} /> : <PlasmaLayerFields layer={layer} up={up} />}
              <MaterialPicker layerId={layer.id} />
            </>
          ) : layer.mode === "inner" ? (
            <InnerSettings layer={layer} up={up} rng={rng} frequency={frequencyField()} pulse={has("qPulse") && fields.pulseUnit} />
          ) : layer.mode !== "tool" ? (
          <>
          {/* speed, power and passes on one line, with the corner power under the power (the user, 2027-01-01) */}
          <div className={has("power") ? "speed-row" : "grid2"}>
            <Num label={t("Speed")} unit="mm/s" pick="layer.speed" value={layer.speed} min={Math.max(0.1, rng("speed").min ?? 0)} max={rng("speed").max} step={rng("speed").step ?? 1} onChange={(speed) => up({ speed })} />
            {has("power") && (() => {
              const pMinLim = rng("power").min ?? 0;
              const pMaxLim = rng("power").max ?? 100;
              const pStep = rng("power").step ?? 1;
              const editingT2 = isDualTube && editTube === 2;
              const corners = has("cornerPower") && (layer.mode === "line" || (layer.mode === "fill" && layer.offsetFill));
              const curMax = editingT2 ? (layer.power2 ?? layer.powerMax) : layer.powerMax;
              const curCorner = editingT2 ? layer.cornerPower2 : layer.cornerPower;
              const curMin = curCorner ?? curMax;
              const snapT2 = (): Partial<Layer> =>
                isDualTube && layer.power2 === undefined
                  ? { power2: layer.powerMax, cornerPower2: layer.cornerPower }
                  : {};
              const setMax = (v: number) => {
                const nextMax = Math.max(pMinLim, Math.min(pMaxLim, v));
                // Leave Min unset so it follows Power until the user explicitly types a Min power
                const nextCorner = curCorner !== undefined ? Math.min(curCorner, nextMax) : undefined;
                if (editingT2) {
                  up(corners && curCorner !== undefined ? { power2: nextMax, cornerPower2: nextCorner } : { power2: nextMax });
                } else {
                  up(corners && curCorner !== undefined ? { powerMax: nextMax, cornerPower: nextCorner, ...snapT2() } : { powerMax: nextMax, ...snapT2() });
                }
              };
              const setMin = (v: number) => {
                const nextMin = Math.max(0, Math.min(pMaxLim, v));
                const nextMax = Math.max(curMax, nextMin);
                if (editingT2) {
                  up({ power2: nextMax, cornerPower2: nextMin });
                } else {
                  up({ powerMax: nextMax, cornerPower: nextMin, ...snapT2() });
                }
              };
              return (
                <>
                  <Num
                    label={isDualTube ? t("Laser {n} max", { n: editTube }) : t("Power")}
                    unit="%"
                    value={curMax}
                    min={pMinLim}
                    max={pMaxLim}
                    step={pStep}
                    onChange={setMax}
                  />
                  {corners && (
                    <div className="under-power">
                      <Num
                        label={isDualTube ? t("Laser {n} min", { n: editTube }) : t("Min power")}
                        unit="%"
                        value={curMin}
                        min={0}
                        max={pMaxLim}
                        step={pStep}
                        onChange={setMin}
                        hint={t("Power in corners, where the head slows down; it rises to Power at full speed. Lowering Max below Min pulls Min down; raising Min above Max pulls Max up.")}
                      />
                    </div>
                  )}
                </>
              );
            })()}
            {passesField()}
          </div>
          <div className="grid2">
            {/* galvos and xTool lasers: the frequency and pulse width come right after speed and power, above DPI
                (the user, 2026-12-10: they matter most) */}
            {has("frequency") && sources?.of(layer.laserSource) !== "diode" && (
              <>
                {frequencyField()}
                {/* the xTool F2 Ultra UV takes a frequency only (no pulse width in xTool Studio's jobs) */}
                {has("qPulse") && (
                  <Num label={sourceFirst ? t("Q-Pulse") : t("Pulse width")} unit={fields.pulseUnit} value={layer.pulseNs} min={rng("qPulse").min ?? 1} max={rng("qPulse").max} step={rng("qPulse").step ?? 1} onChange={(pulseNs) => up({ pulseNs })}
                    hint={rng("qPulse").hint ?? (machine?.kind === "uv" ? t("Pulse length. Frequency and speed matter far more on a UV laser") : sourceFirst ? t("Pulse length (MOPA: shorter pulses for color marking)") : t("MOPA only — shorter pulses for color marking"))} />
                )}
              </>
            )}
            {layer.mode !== "line" && (
              /* a row of their own. DPI is the same setting the other way round: DPI = 25.4 ÷ line interval (mm) */
              <div className="grid2 grid-row">
                <Num label={t("DPI")} value={Math.round((25.4 / layer.interval) * 10) / 10} min={1} max={25400} step={1}
                  onChange={(d) => d > 0 && up({ interval: Math.round((25.4 / d) * 100000) / 100000 })} hint={t("Lines (and dots) per inch: the same setting as the line interval")} />
                <Num label={t("Line interval")} unit="mm" pick="layer.interval" value={layer.interval} min={0.001} step={0.01} onChange={(interval) => up({ interval })} hint={t("Distance between engraved lines (the same setting as DPI)")} />
              </div>
            )}
            {/* Overscan starts its own line, on the left, with Scan angle beside it (the user, 2026-12-04) */}
            {layer.mode !== "line" && !(layer.mode === "fill" && layer.offsetFill) && fields.has("overscan") && (
              <div className="grid-left">
                <OverscanField layer={layer} up={up} />
              </div>
            )}
            {/* Scan angle on fills; on pictures this spot holds Dot width correction (or Min power) and Scan angle is
                beside Image mode (the user, 2026-12-10). "Rotate scan every pass" goes right under it on fills, and
                beside Bi-directional on pictures */}
            {layer.mode === "fill" && !layer.offsetFill && (
              <Num
                label={t("Scan angle")}
                unit="°"
                value={layer.scanAngle}
                step={15}
                onChange={(scanAngle) => up(layer.angleStep ? { scanAngle, angleStep: scanAngle } : { scanAngle })}
              />
            )}
            {/* a Fill under 3D slices can clean between them, beside Scan angle (the user, 2026-12-30); waiting until every
                layer is done rules that out */}
            {cleaner && !activeLast && (
              <Num
                spin
                label={t("Clean every")}
                unit={t("slices")}
                value={cleaner.cleanEvery ?? 0}
                min={0}
                max={256}
                step={1}
                onChange={(v) => updateLayer(layer.id, { cleanEvery: Math.max(0, Math.round(v)) })}
                hint={t("Run this sub-layer after every so many slices, and once more after the last, to clear the debris as the relief gets deeper. 0 = only after the last slice")}
              />
            )}
            {!!cleaner?.cleanEvery && !activeLast && (
              <div className="grid-right">
                <Toggle label={t("Clean the whole image")} value={!!cleaner.cleanWhole} onChange={(cleanWhole) => updateLayer(layer.id, { cleanWhole })}
                  hint={t("Go over the whole image each time. Off: only where the slices since the last cleaning burned, so finished high parts aren't dulled")} />
              </div>
            )}
            {layer.mode === "image" && (layer.dither === "grayscale" ? (
              <Num label={t("Min power")} unit="%" value={layer.powerMin} min={0} max={100} onChange={(powerMin) => up({ powerMin })} hint={t("Power used for the lightest gray")} />
            ) : (
              <Num
                spin
                label={t("Dot width correction")}
                unit="mm" pick="layer.dotWidth"
                value={layer.dotWidth}
                min={0}
                step={0.01}
                onChange={(dotWidth) => up({ dotWidth })}
                hint={t("If photos come out too dark or muddy, your beam burns wider than the line interval. Each burned run is fired this much shorter. Start around half your spot size; 0 = off")}
              />
            ))}
            {layer.mode === "fill" && !layer.offsetFill && layer.passes > 1 && (
              <div className="grid-right">
                <Toggle
                  label={t("Rotate scan every pass")}
                  value={layer.angleStep !== 0}
                  onChange={(on) => up(turnPasses(layer, on))}
                  hint={t("Each pass scans at the scan angle turned once more, so deep engravings come out smooth instead of ridged")}
                />
              </div>
            )}
          </div>
          {layer.mode === "image" && (
            /* Image mode beside Scan angle */
            <div className="grid2">
              <Select
                label={t("Image mode")}
                value={layer.dither}
                onChange={(dither) => up(chooseDither(layer, dither))}
                options={[
                  ["jarvis", t("Jarvis (photos)")], ["stucki", t("Stucki")], ["floyd", t("Floyd–Steinberg")], ["atkinson", t("Atkinson (contrast)")],
                  ["ordered", t("Ordered / Bayer")], ["halftone", t("Halftone")], ["threshold", t("Threshold (B&W)")], ["grayscale", t("Grayscale (variable power)")],
                  // 3D slices are a galvo technique (the user, 2026-12-10); a layer already set to it keeps it
                  ...(machine?.motion === "galvo" || layer.dither === "slices" ? [["slices", t("3D slices (relief)")] as [Dither, string]] : []),
                ]}
              />
              {/* Scan angle here, beside Image mode; Dot width / Min power went up beside Overscan (the user, 2026-12-10) */}
              {/* 3D slices always turn by it (`Layer::turn` in model.rs; the user, 2027-01-02) */}
              <Num
                label={layer.dither === "slices" ? t("Rotate scan by") : t("Scan angle")}
                unit="°"
                value={layer.scanAngle}
                step={15}
                onChange={(scanAngle) => up(layer.angleStep ? { scanAngle, angleStep: scanAngle } : { scanAngle })}
                hint={layer.dither === "slices" ? t("The first slice scans at this angle, and each one after it turns by as much again: 17° gives 17°, 34°, 51°… 0 = every slice straight across") : undefined}
              />
            </div>
          )}
          {layer.mode === "image" && layer.dither === "halftone" && (
            <div className="grid2">
              <Num
                label={t("Dot size")}
                unit="mm" pick="layer.halftoneCell"
                value={layer.halftoneCell}
                min={Math.max(0.05, layer.interval * 2)}
                step={0.1}
                onChange={(halftoneCell) => up({ halftoneCell })}
                hint={t("{lpi} lines per inch · {n} scan lines per dot", { lpi: Math.round(25.4 / layer.halftoneCell), n: Math.round(layer.halftoneCell / layer.interval) })}
              />
              <Num label={t("Screen angle")} unit="°" value={layer.halftoneAngle} step={15} onChange={(halftoneAngle) => up({ halftoneAngle })} hint={t("45° hides the grid best")} />
            </div>
          )}
          {layer.mode === "line" && (
            <>
              {/* how far out closed cuts run, and how each starts and ends, on one row */}
              {(layer.cut || (!layer.perforate && !tabbed)) && (
                <div className={!layer.cut ? "grid2" : layer.perforate || tabbed ? undefined : "grid-cut"}>
                  {!layer.perforate && !tabbed && (
                    <>
                      <Num label={t("Overcut")} unit="mm" pick="layer.overcut" value={layer.overcut} min={0} step={0.5} onChange={(overcut) => up({ overcut })} hint={t("Carry closed cuts past where they started, so the last bit is sure to be through")} />
                      <Num label={t("Lead-in")} unit="mm" pick="layer.leadIn" value={layer.leadIn} min={0} step={0.5} onChange={(leadIn) => up({ leadIn })} hint={t("Start each closed cut this far out in the scrap (outside a part, inside a hole), so the start mark stays off the part. 0 = off")} />
                    </>
                  )}
                  {layer.cut && (
                    <Num label={t("Kerf offset")} unit="mm" pick="layer.kerfOffset" value={layer.kerfOffset ?? 0} step={0.01} onChange={(kerfOffset) => up({ kerfOffset })} hint={t("How far the cut moves outward, to make up for the width the beam burns away: enter half of that width. Outlines get bigger and holes smaller. A negative number moves it inward; 0 cuts right on the line")} />
                  )}
                </div>
              )}
              {!layer.perforate && !tabbed && layer.leadIn > 0 && (
                <Toggle label={t("Lead-out too")} value={layer.leadOut} onChange={(leadOut) => up({ leadOut })} hint={t("Leave the cut the same way, into the scrap")} />
              )}
              <Select<"any" | "clockwise" | "anticlockwise">
                label={t("Cut direction")}
                value={layer.cutDirection}
                onChange={(cutDirection) => up({ cutDirection })}
                options={[["any", t("As drawn")], ["clockwise", t("Clockwise ↻")], ["anticlockwise", t("Counterclockwise ↺")]]}
              />
              <div className="row toggle-pair">
                <Toggle label={t("Perforate")} value={layer.perforate} onChange={(perforate) => up({ perforate })} hint={t("Dashed cut — for fold lines and tear-off edges")} />
                {!layer.perforate && <Toggle label={t("Holding tabs")} value={layer.tabs} onChange={(tabs) => up({ tabs })} hint={t("Leave small uncut bridges so parts stay in the sheet")} />}
                <Toggle label={t("Start at corners")} value={layer.startAtCorners} onChange={(startAtCorners) => up({ startAtCorners })} hint={t("Begin each closed cut at a sharp corner, where the small start / stop mark hides, instead of the nearest point")} />
              </div>
              {layer.perforate && (
                <div className="grid2">
                  <Num label={t("Cut||perforation: length of each burned dash")} unit="mm" pick="layer.perfCut" value={layer.perfCut} min={0.05} step={0.5} onChange={(perfCut) => up({ perfCut })} hint={t("Length of each burned dash")} />
                  <Num label={t("Skip||perforation: length of each gap")} unit="mm" pick="layer.perfSkip" value={layer.perfSkip} min={0.05} step={0.5} onChange={(perfSkip) => up({ perfSkip })} hint={t("Uncut gap between dashes")} />
                </div>
              )}
              {layer.tabs && !layer.perforate && (
                <>
                  <div className="grid2">
                    <Num label={t("Tabs per shape")} value={layer.tabCount} min={0} max={50} step={1} onChange={(v) => up({ tabCount: Math.max(0, Math.round(v)) })} hint={t("Spread evenly round each shape. 0 = only the ones you place by hand")} />
                    <Num label={t("Tab width")} unit="mm" pick="layer.tabSize" value={layer.tabSize} min={0.05} step={0.1} onChange={(tabSize) => up({ tabSize })} />
                  </div>
                  <Toggle label={t("Skip inner shapes")} value={layer.tabsSkipInner} onChange={(tabsSkipInner) => up({ tabsSkipInner })} hint={t("Holes and cut-outs inside a part drop free")} />
                  <div className="row">
                    <button className={`btn small ${tool === "tabs" ? "on" : ""}`} title={t("Click a cut on the design to add a tab, drag a tab to move it, click it to remove it")} onClick={() => setState({ tool: tool === "tabs" ? "select" : "tabs" })}>{t("Place by Hand")}</button>
                    <HoldingTabsVisBtn />
                    {placed > 0 && <button className="link-btn" title={layer.tabCount > 0 ? t("Shapes on this layer have tabs placed by hand. This gives them the layer's automatic ones again") : t("Remove every tab placed by hand on this layer")} onClick={() => commit(automatic(getState().doc, splitKey(layer.id)[0]))}>{layer.tabCount > 0 ? t("Make automatic ({n})", { n: placed }) : t("Remove all")}</button>}
                  </div>
                </>
              )}
            </>
          )}
          {/* 3D slices have Step Z down by / Every N passes below instead, and no Focus offset (the user, 2026-12-10) */}
          {(has("zOffset") || has("zStep")) && !(layer.mode === "image" && layer.dither === "slices") && (
            <div className="grid2">
              {has("zOffset") && <Num label={t("Focus offset")} unit="mm" pick="layer.zOffset" value={layer.zOffset} step={0.5} onChange={(zOffset) => up({ zOffset })} hint={t("Move the focus this far into the material (negative = above it, to defocus)")} />}
              {has("zStep") && layer.passes > 1 && (
                <Num label={t("Z step per pass")} unit="mm" pick="layer.zStep" value={layer.zStep} min={0} step={0.5} onChange={(zStep) => up({ zStep })} hint={t("Lower the focus this much after each pass — for cutting thick material. The head returns to focus at the end of the job (not on galvo lasers)")} />
              )}
            </div>
          )}
          {/* 3D slices on a galvo with a motorized Z: step the focus down every few slices, so it follows the relief as
              it deepens (the user, 2026-12-10: Z movement here is only for galvos) */}
          {has("zStep") && machine?.motion === "galvo" && layer.mode === "image" && layer.dither === "slices" && (
            <div className="grid2">
              <Num
                spin
                label={t("Step Z down by")}
                unit="mm" pick="layer.zStep"
                value={layer.zStep}
                min={0}
                step={0.05}
                onChange={(zStep) => up({ zStep })}
                hint={t("Lower the focus this much each time, to keep it on the bottom of the relief as it gets deeper. If the laser can't raise its head by itself, PiLight says so when the job ends")}
              />
              <Num
                spin
                label={t("Every")}
                unit={t("passes")}
                value={layer.zEvery ?? 1}
                min={1}
                max={Math.max(1, layer.passes)}
                step={1}
                onChange={(v) => up({ zEvery: Math.max(1, Math.round(v)) })}
                hint={t("How many slices to burn before each step down")}
              />
            </div>
          )}
          {!has("zStep") && machine?.motion === "galvo" && layer.mode === "image" && layer.dither === "slices" && (
            <div className="muted-text layer-tool-note">
              {capsFor(machine).jobZ
                ? t("To step the focus down as the relief gets deeper, turn on Motorized Z in Device Settings.")
                : t("PiLight can't step this laser's focus down during a job yet. For a deep relief, lower it by hand between runs.")}
            </div>
          )}
          {/* Bi-directional and Ramp on one line (the user, 2026-12-04), under Focus offset with the other
              checkboxes (the user, 2026-12-30) */}
          {layer.mode !== "line" && !(layer.mode === "fill" && layer.offsetFill) && (
            <div className="grid2 toggle-pair">
              <Toggle label={t("Bi-directional")} value={layer.bidir} onChange={(bidir) => up({ bidir })} />
              {layer.mode === "image" && layer.dither !== "slices" && layer.passes > 1 && (
                <Toggle
                  label={t("Rotate scan every pass")}
                  value={layer.angleStep !== 0}
                  onChange={(on) => up(turnPasses(layer, on))}
                  hint={t("Each pass scans at the scan angle turned once more, so deep engravings come out smooth instead of ridged")}
                />
              )}
              {layer.mode === "fill" && <Toggle label={t("Ramp")} value={layer.ramp} onChange={(ramp) => up({ ramp })} hint={t("Power fades in from the edges — sloped walls for rubber stamps and stronger raised detail")} />}
            </div>
          )}
          {layer.mode === "fill" && !layer.offsetFill && (
            <>
              {layer.ramp && (
                <div className="grid2">
                  <Num label={t("Ramp length")} unit="mm" pick="layer.rampLength" value={layer.rampLength} min={0.1} step={0.25} onChange={(rampLength) => up({ rampLength })} hint={t("How far in from the edge power reaches full")} />
                  <Num label={t("Edge power")} unit="%" value={layer.rampMin} min={0} max={100} step={1} onChange={(rampMin) => up({ rampMin })} hint={t("Power right at the edge")} />
                </div>
              )}
            </>
          )}
          {/* two columns, so Outline after fill lines up under Ramp */}
          <div className={layer.mode === "fill" ? "grid2 toggle-pair" : "toggles"}>
            {layer.mode === "fill" && <Toggle label={t("Fill shapes individually")} value={layer.fillIndividually} onChange={(fillIndividually) => up(fillIndividually ? { fillIndividually: true, fillGroupsTogether: false } : { fillIndividually: false })} hint={t("Finish each shape before moving to the nearest next one, instead of scanning across all of them at once — much faster when shapes are spread out")} />}
            {layer.mode === "fill" && <Toggle label={t("Fill groups together")} value={!!layer.fillGroupsTogether} onChange={(fillGroupsTogether) => up(fillGroupsTogether ? { fillGroupsTogether: true, fillIndividually: false } : { fillGroupsTogether: false })} hint={t("Finish each group of shapes together before moving to the nearest next group (leave both off to engrave the whole layer at once)")} />}
            {layer.mode === "fill" && <Toggle label={t("Outline after engraving")} value={layer.outline} onChange={(outline) => up({ outline })} hint={t("Trace the shapes' edges after engraving them, for a crisp border")} />}
            {layer.mode === "fill" && <Toggle label={t("Use offset pattern")} value={layer.offsetFill} onChange={(offsetFill) => up({ offsetFill })} hint={t("Trace each shape's outline inward ring by ring instead of scanning back and forth: crisp edges, and fast on galvos")} />}
            {layer.mode === "fill" && !layer.offsetFill && <Toggle label={t("Crosshatch")} value={layer.crosshatch} onChange={(crosshatch) => up({ crosshatch })} />}
            {layer.mode === "fill" && layer.offsetFill && <Toggle label={t("Start from the middle")} value={!!layer.offsetFromInside} onChange={(offsetFromInside) => up({ offsetFromInside })} hint={t("Burn the innermost ring first and work out to the edge, instead of from the edge in")} />}
          </div>
          {layer.mode === "fill" && layer.outline && (
            <div className="grid2">
              <Num label={t("Outline speed")} unit="mm/s" pick="layer.speed" value={layer.outlineSpeed} min={0.1} step={1} onChange={(outlineSpeed) => up({ outlineSpeed })} />
              {has("power") && <Num label={t("Outline power")} unit="%" value={layer.outlinePower} min={rng("power").min ?? 0} max={rng("power").max ?? 100} step={1} onChange={(outlinePower) => up({ outlinePower })} />}
            </div>
          )}
          {isSub && !(cleaner?.cleanEvery && !activeLast) && (
            <Toggle label={t("Run last")} value={activeLast} onChange={(runLast) => layer && updateLayer(layer.id, { runLast })}
              hint={t("Burn this sub-layer after every other layer instead of right after its own, for example a cut that has to wait until everything is engraved")} />
          )}
          {fields.custom.length > 0 && (
            <div className="grid2">
              {fields.custom.map((cf) => {
                const v = layer.custom?.[cf.key] ?? cf.default;
                const set = (x: number) => up({ custom: { ...(layer.custom ?? {}), [cf.key]: x } });
                return cf.kind === "boolean"
                  ? <Toggle key={cf.key} label={cf.label} value={!!v} onChange={(on) => set(on ? 1 : 0)} hint={cf.hint} />
                  : <Num key={cf.key} label={cf.label} unit={cf.unit} value={v} min={cf.min} max={cf.max} step={cf.step ?? 1} onChange={set} hint={cf.hint} />;
              })}
            </div>
          )}
          <LayerPlugins layer={layer} up={up} />
          {has("airLevel") && layer.airAssist && (
            <Num label={t("Air strength")} unit="%" value={layer.airLevel ?? 100} min={1} max={100} step={5} onChange={(airLevel) => up({ airLevel: Math.max(1, Math.min(100, airLevel)) })} hint={t("How hard the air assist blows for this layer. Lower it if light pieces get blown around")} />
          )}
          {has("wobble") && (
            <>
              {layer.mode === "line" && (
                <>
                  <Toggle label={t("Wobble")} value={layer.wobble} onChange={(wobble) => up({ wobble })} hint={t("Spiral along cut lines to widen the kerf")} />
                  {layer.wobble && (
                    <div className="grid2">
                      <Num label={t("Wobble size")} unit="mm" pick="layer.wobbleSize" value={layer.wobbleSize} min={0.01} step={0.05} onChange={(wobbleSize) => up({ wobbleSize })} />
                      <Num label={t("Wobble step")} unit="mm" pick="layer.wobbleStep" value={layer.wobbleStep} min={0.01} step={0.05} onChange={(wobbleStep) => up({ wobbleStep })} />
                    </div>
                  )}
                </>
              )}
            </>
          )}
          {/* favorites, the material library and saving to it, under the settings (the user, 2026-12-09) */}
          <MaterialPicker layerId={layer.id} />
          </>
          ) : (
            <div className="muted-text layer-tool-note">
              {t("A tool layer is never engraved and isn't counted in the time estimate. Use it for guides, jigs and notes. With its output on, Frame traces it, so you can see where the work goes on the bed.")}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

const LABELS: Record<string, string> = {
  mode: t("type"), speed: t("speed"), powerMax: t("power"), powerMin: t("min power"), cornerPower: t("min power"), power2: t("laser 2 power"), cornerPower2: t("laser 2 min power"), laserSource: t("laser source"), passes: t("passes"), interval: t("interval"), scanAngle: t("angle"),
  dither: t("image mode"), bidir: t("bi-directional"), overscan: t("overscan"), airAssist: t("air"), frequencyKhz: t("frequency"), pulseNs: t("pulse"),
  wobble: t("wobble"), wobbleSize: t("wobble size"), wobbleStep: t("wobble step"),
  tabs: t("tabs"), tabCount: t("tab count"), tabSize: t("tab width"), tabsSkipInner: t("skip inner tabs"), crosshatch: t("crosshatch"),
  startAtCorners: t("start at corners"), cutDirection: t("cut direction"), leadIn: t("lead-in"), leadOut: t("lead-out"), angleStep: t("angle per pass"), fillIndividually: t("fill individually"), fillGroupsTogether: t("fill groups together"), zOffset: t("focus offset"), zStep: t("Z step"), outline: t("outline"), outlineSpeed: t("outline speed"), outlinePower: t("outline power"), ramp: t("ramp"), rampLength: t("ramp length"), rampMin: t("ramp start power"), dotWidth: t("dot width"), halftoneCell: t("dot size"), halftoneAngle: t("screen angle"), kerfOffset: t("kerf offset"), overcut: t("overcut"), perforate: t("perforation"), perfCut: t("dash"), perfSkip: t("dash gap"),
};

/** The material for every layer, above the list (the user, 2026-12-30): src/lib/jobMaterial.ts. */
function JobMaterialPicker() {
  const tip = useKeyTip();
  const units = useStore((s) => s.units);
  const entries = useStore((s) => s.library.entries);
  const machine = useStore((s) => s.machine);
  const mat = useStore((s) => s.doc.material);
  const mats = useMemo(() => {
    const all = jobMaterials(entries, machine);
    if (mat && !all.some((m) => sameMaterial(m, mat))) all.unshift({ ...mat, fav: false });
    // the starred ones first, under a heading of their own
    const favs = all.filter((m) => m.fav);
    return favs.length ? [...favs.map((m) => ({ ...m, group: t("Favorites") })), ...all.filter((m) => !m.fav).map((m) => ({ ...m, group: t("Other materials") }))] : all.map((m) => ({ ...m, group: undefined }));
  }, [entries, machine, mat]);
  const at = mat ? mats.findIndex((m) => sameMaterial(m, mat)) : -1;
  return (
    <div className="row job-material">
      <PopSelect
        className="preset grow"
        value={at < 0 ? "" : String(at)}
        disabled={!mats.length}
        placeholder={t("Material for All Layers")}
        hint={mats.length ? t("The material you're working on: sets every layer from the material library, by its type (Cut, Line, Fill or Image)") : t("The material library has no settings for this laser yet")}
        onChange={(v) => setJobMaterial(v === "none" ? undefined : mats[+v])}
        options={[
          ...(mat ? [{ value: "none", label: t("No material (layers keep their settings)") }] : []),
          ...mats.map((m, i) => ({ value: String(i), label: materialLabel(m, units), group: m.group })),
        ]}
      />
      <button className="icon-btn" title={tip("tools.library", t("Open the material library"))} aria-label={t("Open the material library")} onClick={() => setState({ libraryOpen: true })}><MenuIcon id="tools.library" size={22} /></button>
    </div>
  );
}

/** On a layer's row: which of the material's settings it has, with a list when there are several that fit. */
function RowMaterial({ layer }: { layer: Layer }) {
  const units = useStore((s) => s.units);
  const su = useSpeedUnit("layer.speed");
  const machine = useStore((s) => s.machine);
  const mat = useStore((s) => s.doc.material);
  const all = useStore((s) => s.library.entries);
  const entries = useMemo(() => (mat ? entriesOf(mat, all, machine) : []), [mat, all, machine]);
  if (!mat || layer.mode === "tool") return null;
  const { choices, has, changed } = materialState(layer, mat, entries, machine);
  if (!choices.length)
    return (
      <button className="row-material none" onClick={(e) => { e.stopPropagation(); saveForJobMaterial(layer.id); }}
        title={t("“{material}” has no setting for this type of layer in the library, so the layer keeps its own. Once they work, click to save this layer's settings for the material", { material: materialLabel(mat, units) })}>{t("No setting")}</button>
    );
  if (choices.length === 1 && has && !changed) return <span className="row-material" title={`${materialLabel(mat, units)} · ${typeAndNameText(has)}`}>✓</span>;
  const name = !has ? t("Own||settings") : changed ? t("Changed||settings") : has.name || "✓";
  return (
    // clicks here, and in the list, aren't clicks on the row
    <span className="row-material" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <PopSelect
        className="unit"
        value=""
        placeholder={`${name} ▾`}
        hint={t("Pick which of the material's settings this layer uses")}
        onChange={(id) => { const e = choices.find((x) => x.id === id); if (e) applyEntry(layer.id, e); }}
        options={choices.map((e) => ({ value: e.id, label: `${e.thickness ? `${thicknessLabel(e.thickness, units)} · ` : ""}${typeAndNameText(e)} — ${summary(e.settings, units, su)}` }))}
      />
    </span>
  );
}

/** Pick settings from the material library, save to it, and show drift from the linked entry. */
/** `cuts`: only settings that cut or mark lines, for the Print & Cut line. */
export function MaterialPicker({ layerId, cuts }: { layerId: string; cuts?: boolean }) {
  const tip = useKeyTip();
  const units = useStore((s) => s.units);
  const su = useSpeedUnit("layer.speed");
  const layer = useStore((s) => findLayer(s.doc.layers, layerId))!;
  const entries = useStore((s) => s.library.entries);
  const machine = useStore((s) => s.machine);
  const [saving, setSaving] = useState(false);
  // only the materials starred for this laser in the material library
  const favs = entries.filter((e) => isFavorite(e, machine?.id) && (!cuts || ["cut", "line"].includes(libraryType(e))));
  const linked = layer.material ? entries.find((e) => e.id === layer.material!.entryId) : undefined;
  const diff = linked ? differences(layer, linked, machine) : [];
  const byMaterial = (list: typeof entries) => {
    const m = new Map<string, typeof entries>();
    [...list].sort((a, b) => a.material.localeCompare(b.material) || (a.thickness ?? 0) - (b.thickness ?? 0)).forEach((e) => m.set(e.material, [...(m.get(e.material) ?? []), e]));
    return [...m.entries()];
  };
  const pick = (id: string) => {
    const e = favs.find((x) => x.id === id);
    if (e) applyEntry(layerId, e);
  };
  return (
    <div className="mat-picker">
      <div className="row">
        <PopSelect
          className="preset grow"
          value=""
          disabled={!favs.length}
          placeholder={t("Favorite Materials")}
          hint={favs.length ? t("Apply one of this laser's favorite settings to the layer") : t("No favorites for this laser yet: star materials in the material library to list them here")}
          onChange={pick}
          options={byMaterial(favs).flatMap(([mat, es]) => es.map((e) => ({ value: e.id, group: mat, label: `${e.thickness != null ? `${thicknessLabel(e.thickness, units)} · ` : ""}${typeAndNameText(e)} — ${summary(e.settings, units, su)}` })))}
        />
        <button className="icon-btn" title={tip("tools.library", t("Open the material library"))} onClick={() => setState({ libraryOpen: true })}><MenuIcon id="tools.library" size={22} /></button>
        <button className={`icon-btn ${saving ? "on" : ""}`} title={t("Save these settings to the library…")} onClick={() => setSaving(!saving)}><MenuIcon id="file.save" size={22} /></button>
      </div>
      {layer.material && (
        <div className={`mat-link ${diff.length ? "changed" : ""}`}>
          <span className="mat-link-label" title={t("Settings came from this library entry")}><MenuIcon id="tools.library" size={14} /> {layer.material.label}</span>
          {!linked ? (
            <em>{t("(entry deleted)")}</em>
          ) : diff.length ? (
            <>
              <em title={[...new Set(diff.map((k) => LABELS[k] ?? k))].join(", ")}>{t("changed: {list}", { list: [...new Set(diff.map((k) => LABELS[k] ?? k))].slice(0, 3).join(", ") + (new Set(diff.map((k) => LABELS[k] ?? k)).size > 3 ? "…" : "") })}</em>
              <button className="link-btn" onClick={() => updateEntryFromLayer(linked.id, layerId)}>{t("Update entry")}</button>
              <button className="link-btn" onClick={() => applyEntry(layerId, linked)}>{t("Revert")}</button>
            </>
          ) : (
            <em>{t("✓ matches")}</em>
          )}
          <button className="icon-btn mat-unlink" title={t("Remove the link to this library entry (the layer keeps its settings)")} aria-label={t("Remove link")} onClick={() => updateLayer(layerId, { material: undefined })}>
            <MenuIcon id="layer.unlink" size={12} />
          </button>
        </div>
      )}
      {saving && <SaveForm layerId={layerId} onDone={() => setSaving(false)} />}
    </div>
  );
}

function SaveForm({ layerId, onDone }: { layerId: string; onDone: () => void }) {
  const entries = useStore((s) => s.library.entries);
  const layer = useStore((s) => findLayer(s.doc.layers, layerId))!;
  const machine = useStore((s) => s.machine);
  const [material, setMaterial] = useState("");
  // starts by the layer's mode, and follows it while the form is open until one is typed
  const [typed, setThickness] = useState<number | null>(null);
  const thickness = typed ?? (layer.mode === "line" ? 3 : 0);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const materials = [...new Set(entries.map((e) => e.material))].sort();
  // in a short panel it would open below the fold: bring all of it into view, down to Save
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: "nearest" }); }, []);
  return (
    <div className="sub-box" ref={box}>
      <div className="mini-title">{t("Save to library · {laser} · {mode}", { laser: machine?.name ?? "", mode: modeName(layer) }).replace(" ·  · ", " · ")}</div>
      <div className="grid2">
        <label className="field"><span className="field-label">{t("Material")}</span><input list="lib-mats" autoFocus value={material} placeholder={t("e.g. Birch plywood")} onChange={(e) => setMaterial(e.target.value)} /></label>
        <label className="field"><span className="field-label">{t("Name (optional)")}</span><input value={name} placeholder={t("e.g. Deep, Blue")} onChange={(e) => setName(e.target.value)} /></label>
        <Num label={t("Thickness")} unit="mm" pick="layer.thickness" value={thickness} min={0} step={0.5} onChange={setThickness} hint={t("0 = doesn't matter (engraving)")} />
      </div>
      <input placeholder={t("Notes (optional) — focus, air, supplier…")} value={notes} onChange={(e) => setNotes(e.target.value)} />
      <datalist id="lib-mats">{materials.map((m) => <option key={m} value={m} />)}</datalist>
      <div className="row">
        <button className="btn small" onClick={onDone}>{t("Cancel")}</button>
        <span className="spacer" />
        <button
          className="btn small primary"
          disabled={!material.trim()}
          onClick={() => {
            saveLayerAsEntry(layerId, { material: material.trim(), thickness: thickness > 0 ? thickness : null, name: name.trim(), notes });
            onDone();
          }}
        >
          {t("Save")}
        </button>
      </div>
    </div>
  );
}

/** Inner Engraving: what each dot gets. Where the dots are is the plugin's. */
function InnerSettings({ layer, up, rng, frequency, pulse }: { layer: Layer; up: (p: Partial<Layer>) => void; rng: ReturnType<typeof layerFieldsFor>["range"]; frequency: React.ReactNode; pulse: false | "ns" | "µs" }) {
  const c = useStore((s) => crystalOn(s.doc))?.crystal, n = (v: number) => v.toLocaleString();
  return (
    <>
      <div className="grid2">
        <Num label={t("Power")} unit="%" value={layer.powerMax} min={rng("power").min ?? 0} max={rng("power").max ?? 100} step={rng("power").step ?? 1} onChange={(powerMax) => up({ powerMax })} hint={t("Too much cracks the crystal. Try a small model in a spare one first")} />
        <Num label={t("Speed")} unit="mm/s" value={layer.speed} min={Math.max(1, rng("speed").min ?? 0)} max={rng("speed").max} step={rng("speed").step ?? 10} onChange={(speed) => up({ speed })} hint={t("How fast the laser goes from one dot to the next")} />
        <Num label={t("Dot time")} unit="µs" value={layer.dotTime ?? INNER.dotTime} min={10} max={5000} step={10} onChange={(dotTime) => up({ dotTime })} hint={t("How long the laser fires for each dot. Longer makes brighter dots; too long makes the crystal milky or cracks it")} />
        {frequency}
        {pulse && <Num label={t("Pulse width")} unit={pulse} value={layer.pulseNs} min={rng("qPulse").min ?? 1} max={rng("qPulse").max} step={rng("qPulse").step ?? 1} onChange={(pulseNs) => up({ pulseNs })} />}
      </div>
      {c && <div className="muted-text">{t("{w} × {d} × {h} mm, {dots} dots in {layers} layers, engraved from the bottom up", { w: c.width, d: c.depth, h: c.height, dots: n(c.dots), layers: n(c.layers) })}</div>}
    </>
  );
}
