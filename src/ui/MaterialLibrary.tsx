import { t as tr } from "../lib/i18n";
import { findLayer } from "../lib/subLayers";
import { LaserTree } from "./LaserTree";
import { useEffect, useMemo, useState } from "react";
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { getState, setState, toast, useStore } from "../lib/store";
import { isPlasma, plasmaOf } from "../lib/plasma";
import { PlasmaLayerFields } from "./PlasmaFields";
import { DEFAULT_SETTINGS, entryId, entryLabelText, exportJson, forModel, importJson, importLightBurn, isFavorite, LIBRARY_TYPES, libraryType, libraryTypePatch, suitsLaser, summary, thicknessLabel, typeAndName, typeAndNameText, type LibraryType, type MaterialEntry } from "../lib/library";
import { isMac } from "../lib/shortcuts";
import { catalogWith, type CatalogMaker } from "../lib/laserCatalog";
import { loadVendors } from "../lib/lbvendor";
import { addEntries, applyEntry, deleteEntries, duplicateEntry, forgetDeleted, mergeLightBurnEntries, setJobMaterial, toggleFavorite, undoDelete, updateEntry } from "../lib/libraryActions";
import { materialOf } from "../lib/jobMaterial";
import { packPhotos, unpackPhotos } from "../lib/materialPhotos";
import { MaterialPhotos, PhotoImg } from "./MaterialPhotos";
import type { Dither } from "../lib/types";
import { Num, Segmented, Select, Toggle, useSpeedUnit, PopSelect } from "./fields";
import { laserSources, layerFieldsFor } from "../lib/pidev/layerFields";
import { addMakerMaterials, makerMaterialsFor } from "../lib/makerMaterials";
import { modeHint, modeText } from "../lib/layerMode";
import { MenuIcon } from "./MenuIcon";

const ORDER = LIBRARY_TYPES.map(([c]) => c);

type Scope = "machine" | "all";

export function MaterialLibrary() {
  const openState = useStore((s) => s.libraryOpen);
  const entries = useStore((s) => s.library.entries);
  const units = useStore((s) => s.units);
  const su = useSpeedUnit();
  const plasmaSu = useSpeedUnit("plasma.speed", "mm/min");
  const machine = useStore((s) => s.machine);
  const activeLayer = useStore((s) => findLayer(s.doc.layers, s.activeLayerId));
  const [scope, setScope] = useState<Scope>("machine");
  const [q, setQ] = useState("");
  /** the selected settings; the last one clicked is where a Shift-click starts from */
  const [picked, setPicked] = useState<string[]>([]);
  const setSel = (id: string | null) => setPicked(id ? [id] : []);
  const [canUndo, setCanUndo] = useState(false);
  const [justAdded, setJustAdded] = useState<string | null>(null);
  /** settings read from a file, waiting for the laser model they're for */
  const [pending, setPending] = useState<{ entries: MaterialEntry[]; skipped: number; lightburn: boolean; file: string } | null>(null);
  const machines = useStore((s) => s.machines);

  const list = useMemo(() => {
    const src = scope === "machine" ? entries.filter((e) => suitsLaser(e, machine)) : entries;
    const needle = q.trim().toLowerCase();
    return src
      .filter((e) => !needle || `${e.material} ${typeAndName(e)} ${typeAndNameText(e)} ${e.notes} ${e.machineName}`.toLowerCase().includes(needle))
      .sort((a, b) =>
        a.material.localeCompare(b.material) || ORDER.indexOf(libraryType(a)) - ORDER.indexOf(libraryType(b)) ||
        (a.thickness ?? 0) - (b.thickness ?? 0) || a.name.localeCompare(b.name));
  }, [entries, scope, q, machine]);
  /** The laser a setting is filed under: one laser (by its current name), a laser model, or any laser. */
  const laserOf = (e: MaterialEntry) =>
    e.model ? `${e.maker} ${e.model}` : e.machineId ? machines.find((x) => x.id === e.machineId)?.name ?? (e.machineName || "Unknown laser") : "Any laser";
  /** The tree: laser ▸ material ▸ type (Cut, Line, Fill, Image) ▸ settings (the user, 2026-12-05). Lasers A–Z,
   *  the current one first and Any laser last. */
  const groups = useMemo(() => {
    const m = new Map<string, Map<string, Map<LibraryType, MaterialEntry[]>>>();
    list.forEach((e) => {
      const l = laserOf(e);
      const byMat = m.get(l) ?? new Map<string, Map<LibraryType, MaterialEntry[]>>();
      const byType = byMat.get(e.material) ?? new Map<LibraryType, MaterialEntry[]>();
      const t = libraryType(e);
      byType.set(t, [...(byType.get(t) ?? []), e]);
      byMat.set(e.material, byType);
      m.set(l, byMat);
    });
    const rank = (l: string) => (l === machine?.name || (machine?.model && l === `${machine.maker} ${machine.model}`) ? 0 : l === "Any laser" ? 2 : 1);
    return [...m.entries()]
      .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }))
      .map(([l, byMat]) => [l, [...byMat.entries()].map(([mat, byType]) => [mat, [...byType.entries()]] as const)] as const);
  }, [list, machines, machine]);
  /** Collapsed branches ("laser", "laser\tmaterial" or "laser\tmaterial\ttype"); a search shows everything. */
  // Opening the library: "All lasers" starts folded up; "This laser" shows the lasers' materials (the first level open).
  // `flipped` holds the branches opened or closed by hand since then.
  const [flipped, setFlipped] = useState<Set<string>>(new Set());
  useEffect(() => setFlipped(new Set()), [openState, scope]);
  // once it's closed, a delete is final
  useEffect(() => { if (!openState) { forgetDeleted(); setCanUndo(false); } }, [openState]);
  const openByDefault = (key: string) => scope === "machine" && !key.includes("\t");
  const isOpen = (key: string) => !!q.trim() || flipped.has(key) !== openByDefault(key);
  const flip = (key: string) => setFlipped((c) => { const n = new Set(c); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  /** open these branches (a new setting shows where it went) */
  const reveal = (keys: string[]) => setFlipped((c) => { const n = new Set(c); keys.forEach((k) => (openByDefault(k) ? n.delete(k) : n.add(k))); return n; });
  if (!openState) return null;
  const chosen = list.filter((e) => picked.includes(e.id));
  const current = chosen.length === 1 ? chosen[0] : null;
  /** the settings on show, from top to bottom */
  const rows = groups.flatMap(([l, mats]) => !isOpen(l) ? [] : mats.flatMap(([mat, types]) => !isOpen(`${l}\t${mat}`) ? [] : types.flatMap(([ty, es]) => isOpen(`${l}\t${mat}\t${ty}`) ? es.map((e) => e.id) : [])));
  /** ⌘ (Ctrl) adds or takes off one, Shift takes the ones between, as in the Finder and Explorer */
  const pick = (id: string, ev: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) => {
    const shown = picked.filter((x) => list.some((e) => e.id === x)), from = rows.indexOf(shown[shown.length - 1] ?? ""), to = rows.indexOf(id);
    if (ev.shiftKey && from >= 0) {
      const between = rows.slice(Math.min(from, to), Math.max(from, to) + 1), start = rows[from];
      return setPicked([...(ev.metaKey || ev.ctrlKey ? shown.filter((x) => !between.includes(x)) : []), ...between.filter((x) => x !== start), start]);
    }
    if (ev.metaKey || ev.ctrlKey) return setPicked(shown.includes(id) ? shown.filter((x) => x !== id) : [...shown, id]);
    setSel(id);
  };
  /** Ask, then delete these. `what`: the branch they are, or nothing for the selected ones. */
  const remove = async (es: MaterialEntry[], what?: string) => {
    if (!es.length) return;
    const text = es.length === 1 ? tr("Delete “{v}” from the library?", { v: String(entryLabelText(es[0])) })
      : what ? tr("Delete the {n} settings under “{what}” from the library?", { n: String(es.length), what }) + (q.trim() ? " " + tr("Only those your search shows are deleted.") : "")
      : tr("Delete the {n} selected settings from the library?", { n: String(es.length) });
    if (!(await ask(text, { title: es.length === 1 ? tr("Delete setting") : tr("Delete settings"), kind: "warning" }))) return;
    deleteEntries(es.map((e) => e.id));
    setPicked([]);
    setCanUndo(true);
  };
  /** the delete button at the end of a branch's row */
  const bin = (es: MaterialEntry[], what: string) => (
    <button className="icon-btn lib-bin" title={es.length === 1 ? tr("Delete this setting") : tr("Delete these {n} settings", { n: String(es.length) })} onClick={() => void remove(es, what)}><MenuIcon id="edit.delete" size={14} /></button>
  );
  const close = () => setState({ libraryOpen: false });

  const doImport = async () => {
    const path = await open({ filters: [{ name: "Material library", extensions: ["json", "clb"] }] });
    if (!path || Array.isArray(path)) return;
    try {
      const text = await api.readText(path);
      const isClb = path.toLowerCase().endsWith(".clb") || text.includes("<LightBurnLibrary");
      const res = isClb ? importLightBurn(text, getState().machine) : { entries: importJson(text), skipped: 0 };
      if (!res.entries.length) return toast(tr("No usable settings found in that file."), "error");
      setPending({ ...res, lightburn: isClb, file: path.split(/[\\/]/).pop() ?? path });
    } catch (e) {
      toast(tr("Import failed: {e}", { e: String(e) }), "error");
    }
  };
  /** the laser model picked for the file: tag its settings for it and add them (a LightBurn re-import updates ones already there) */
  const finishImport = (maker: string, model: string) => {
    if (!pending) return;
    const tagged = unpackPhotos(forModel(pending.entries, maker, model), (e) => toast(e, "error"));
    if (pending.lightburn) {
      const { added, updated, kept } = mergeLightBurnEntries(tagged);
      toast(tr("Imported {added} new setting{s} for {maker} {model}, updated {updated}{v}.", { added: String(added), s: String(added === 1 ? "" : "s"), maker: String(maker), model: String(model), updated: String(updated), v: " " + tr("from LightBurn; check speeds before use") }) + (kept ? " " + tr("Settings you changed in PiLight stay as they are: {n}.", { n: String(kept) }) : ""));
    } else {
      addEntries(tagged);
      toast(tr("Imported {length} setting{s} for {maker} {model}{v}.", { length: String(pending.entries.length), s: String(pending.entries.length === 1 ? "" : "s"), maker: String(maker), model: String(model), v: "" }));
    }
    setPending(null);
  };

  const doExport = async () => {
    const out = list;
    if (!out.length) return toast(tr("Nothing to export in this view."));
    const path = await save({ filters: [{ name: "PiLight materials", extensions: ["json"] }], defaultPath: "PiLight materials.json" });
    if (!path) return;
    await api.writeText(path, exportJson(await packPhotos(out)));
    toast(tr("Exported {length} setting(s).", { length: String(out.length) }));
  };

  /** the manufacturer's settings for this laser (its device file), for a laser set up before they shipped */
  const maker = makerMaterialsFor(machine);
  const addMaker = () => {
    if (!machine) return;
    const r = addMakerMaterials(machine);
    if (!r) return;
    if (!r.added) return toast(tr("“{name}” already has all {had} of the manufacturer's settings.", { name: String(machine.name), had: String(r.had) }));
    setScope("machine");
    toast(tr("Added {added} of the manufacturer's setting{s} for “{name}”{v}. Check each on a scrap first.", { added: String(r.added), s: String(r.added === 1 ? "" : "s"), name: String(machine.name), v: String(r.had ? (" " + tr("(it had the other {had})", { had: String(r.had) })) : "") }));
  };

  /** A blank setting for this laser, selected and ready to name. */
  const addNew = () => {
    const now = new Date().toISOString();
    const e: MaterialEntry = {
      id: entryId(), material: tr("New material"), thickness: null, name: "",
      machineId: machine?.id ?? "", machineName: machine?.name ?? "",
      settings: { ...DEFAULT_SETTINGS, ...(isPlasma(machine) ? { plasma: plasmaOf({}, machine) } : {}) }, ...(isPlasma(machine) ? { cut: true } : {}), notes: "", tested: false,
      favoriteFor: [], source: "user", created: now, updated: now,
    };
    addEntries([e]);
    const l = laserOf(e);
    reveal([l, `${l}\t${e.material}`, `${l}\t${e.material}\t${libraryType(e)}`]);
    setQ("");
    setSel(e.id);
    setJustAdded(e.id);
  };

  const up = (patch: Partial<MaterialEntry>) => current && updateEntry(current.id, patch);
  // a plasma cutter's setting has a kerf, heights and a pierce, and no power
  const owner = current && machines.find((m) => m.id === current.machineId);
  // the source's settings, as the layers of the setting's own laser show them (PiLight#295: the Q-pulse was missing here)
  const fields = layerFieldsFor(owner ?? machine);
  const pulsed = !!current && fields.has("frequency") && fields.has("qPulse") && laserSources(owner ?? machine)?.of(current.settings.laserSource) !== "diode";
  const plasma = !!current && (owner ? isPlasma(owner) : !!current.settings.plasma);
  const upS = (patch: Partial<MaterialEntry["settings"]>) => current && up({ settings: { ...current.settings, ...patch } });

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      {pending && <ImportFor file={pending.file} count={pending.entries.length} skipped={pending.skipped} onImport={finishImport} onCancel={() => setPending(null)} />}
      <div className="modal library">
        <header>
          <h2>{tr("Material Library")}</h2>
          <Segmented<Scope> value={scope} onChange={(s) => { setScope(s); setSel(null); }} options={[["machine", tr("This laser")], ["all", tr("All lasers")]]} />
          <button className="btn small primary" onClick={addNew} title={tr("Add a material setting by hand")}>{tr("＋ New")}</button>
          <input className="lib-search" placeholder={tr("Search materials…")} value={q} onChange={(e) => setQ(e.target.value)} />
          {maker && (
            <button className="btn small" onClick={addMaker} title={tr("{source}, {watts} W: {length} settings for “{name}”. Any it already has are skipped.", { source: String(maker.source), watts: String(machine!.watts), length: String(maker.list.length), name: String(machine!.name) })}>{tr("Manufacturer's Settings")}</button>
          )}
          {canUndo && <button className="icon-btn" title={tr("Undo the last delete")} onClick={() => setCanUndo(undoDelete())}><MenuIcon id="edit.undo" size={16} /></button>}
          <button className="btn small" onClick={doImport} title={tr("PiLight JSON or LightBurn .clb")}>{tr("Import…")}</button>
          <button className="btn small" onClick={doExport}>{tr("Export…")}</button>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="lib-body">
          <div className="lib-list">
            {!groups.length && (
              <div className="muted-text lib-empty">
                {scope === "machine"
                  ? tr("No saved settings for this laser yet. Use “Save to library” on a layer after a good test cut, or import a LightBurn .clb.")
                  : tr("Nothing here.")}
              </div>
            )}
            {groups.map(([laser, mats]) => (
              <div key={laser} className="lib-laser-group">
                <div className="lib-head"><button className="lib-laser" onClick={() => flip(laser)} aria-expanded={isOpen(laser)}>
                  <span className="lib-chev">{isOpen(laser) ? "▾" : "▸"}</span>{laser}
                  {!isOpen(laser) && <span className="lib-count">{mats.reduce((n, [, ts]) => n + ts.reduce((k, [, es]) => k + es.length, 0), 0)}</span>}
                </button>{bin(mats.flatMap(([, ts]) => ts.flatMap(([, es]) => es)), laser)}</div>
                {isOpen(laser) && (
                  <div className="lib-laser-body">
                {mats.map(([mat, types]) => (
                  <div key={mat} className="lib-group">
                    <div className="lib-head"><button className="lib-mat" onClick={() => flip(`${laser}\t${mat}`)} aria-expanded={isOpen(`${laser}\t${mat}`)}>
                      <span className="lib-chev">{isOpen(`${laser}\t${mat}`) ? "▾" : "▸"}</span>{mat}
                      {!isOpen(`${laser}\t${mat}`) && <span className="lib-count">{types.reduce((n, [, es]) => n + es.length, 0)}</span>}
                    </button>{bin(types.flatMap(([, es]) => es), `${laser} ▸ ${mat}`)}</div>
                    {isOpen(`${laser}\t${mat}`) && types.map(([t, es]) => {
                      const key = `${laser}\t${mat}\t${t}`;
                      return (
                        <div key={t} className="lib-branch">
                          <div className="lib-head"><button className="lib-type" onClick={() => flip(key)} aria-expanded={isOpen(key)}>
                            <span className="lib-chev">{isOpen(key) ? "▾" : "▸"}</span>{modeText(t)}
                            <span className="lib-count">{es.length}</span>
                          </button>{bin(es, `${laser} ▸ ${mat} ▸ ${modeText(t)}`)}</div>
                          {isOpen(key) && es.map((e) => (
                            <div key={e.id} role="button" className={`lib-row ${picked.includes(e.id) ? "on" : ""} ${isFavorite(e, machine?.id) ? "fav" : ""} ${e.photos?.length ? "has-photo" : ""}`} onClick={(ev) => pick(e.id, ev)} onDoubleClick={() => activeLayer && applyEntry(activeLayer.id, e)}>
                              <button
                                className="lib-star"
                                title={isFavorite(e, machine?.id) ? tr("Favorite on {name}: click to remove it from the layer pulldown", { name: String(machine?.name) }) : tr("Add to {v}'s Favorite Materials", { v: String(machine?.name ?? tr("this laser")) })}
                                onClick={(ev) => { ev.stopPropagation(); toggleFavorite(e.id); }}
                                onDoubleClick={(ev) => ev.stopPropagation()}
                              >
                                {isFavorite(e, machine?.id) ? "★" : "☆"}
                              </button>
                              <span className="lib-op">
                                {[e.thickness != null ? thicknessLabel(e.thickness, units) : "", e.name].filter(Boolean).join(" · ") || tr("Any thickness")}
                              </span>
                              <span className="lib-sum">{summary(e.settings, units, e.settings.plasma ? plasmaSu : su)}</span>
                              {!!e.photos?.length && <PhotoImg className="lib-thumb" id={e.photos[e.photos.length - 1].id} />}
                            </div>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                ))}
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="lib-detail">
            {chosen.length > 1 ? (
              <>
                <div className="lib-title">{tr("{n} settings selected", { n: String(chosen.length) })}</div>
                <div className="row"><button className="btn danger" onClick={() => void remove(chosen)}>{tr("Delete")}</button></div>
              </>
            ) : !current ? (
              <div className="muted-text">{tr("Select a setting to see or edit it. Double-click applies it to the active layer")}{activeLayer ? ` (“${activeLayer.name}”)` : ""}.<br />{isMac ? tr("⌘-click or Shift-click selects several.") : tr("Ctrl-click or Shift-click selects several.")}</div>
            ) : (
              <>
                <div className="lib-title">
                  <button className={`lib-star ${isFavorite(current, machine?.id) ? "on" : ""}`} title={tr("Favorite for this laser")} onClick={() => toggleFavorite(current.id)}>{isFavorite(current, machine?.id) ? "★" : "☆"}</button>
                  {entryLabelText(current, units)}
                </div>
                <div className="muted-text">
                  {current.source === "lightburn" ? (" " + tr("· imported from LightBurn")) : current.source === "shared" ? (" " + tr("· came with a shared laser")) : current.source === "import" ? (" " + tr("· imported")) : ""}
                  {current.updated ? (" " + tr("· updated {v}", { v: String(new Date(current.updated).toLocaleDateString()) })) : ""}
                </div>
                <fieldset className="lib-fields">
                  <div className="grid2">
                    <label className="field">
                      <span className="field-label">{tr("Laser")}</span>
                      <PopSelect
                        value={current.model ? "model:" : current.machineId}
                        onChange={(v) => {
                          if (v === "model:") return;
                          const m = machines.find((x) => x.id === v);
                          up({ machineId: m?.id ?? "", machineName: m?.name ?? "", maker: undefined, model: undefined });
                        }}
                        hint={tr("The laser these settings were tuned on (Any laser = they suit every laser)")}
                        options={[
                          { value: "", label: tr("Any laser") },
                          ...(current.model ? [{ value: "model:", label: tr("Every {maker} {model}", { maker: String(current.maker), model: String(current.model) }) }] : []),
                          ...[...machines].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })).map((m) => ({ value: m.id, label: m.name })),
                          ...(current.machineId && !machines.some((m) => m.id === current.machineId) ? [{ value: current.machineId, label: current.machineName || tr("Unknown laser") }] : []),
                        ]}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">{tr("Material")}</span>
                      <input list="mat-names" value={current.material} autoFocus={current.id === justAdded} onFocus={(e) => current.id === justAdded && e.target.select()} onChange={(e) => up({ material: e.target.value })} placeholder={tr("e.g. Birch plywood")} />
                    </label>
                  </div>
                  <datalist id="mat-names">{[...new Set(entries.map((e) => e.material).filter(Boolean))].sort().map((n) => <option key={n} value={n} />)}</datalist>
                  <div className="grid2">
                    <Num label={tr("Thickness")} unit="mm" value={current.thickness ?? 0} min={0} step={0.5} onChange={(v) => up({ thickness: v > 0 ? v : null })} hint={tr("0 = doesn't matter")} />
                    {!plasma && <Select<LibraryType>
                      label={tr("Type")}
                      value={libraryType(current)}
                      onChange={(c) => up(libraryTypePatch(current, c))}
                      options={LIBRARY_TYPES.map(([v]) => [v, modeText(v)] as [LibraryType, string])}
                      hint={modeHint(libraryType(current))}
                    />}
                  </div>
                  <label className="field">
                    <span className="field-label">{tr("Name (optional)")}</span>
                    <input value={current.name} onChange={(e) => up({ name: e.target.value })} placeholder={tr("Tells apart settings of the same type, e.g. Deep, Blue, Fast")} />
                  </label>
                  {plasma && <PlasmaLayerFields layer={current.settings} machine={owner ?? machine} up={(p) => upS(p)} />}
                  {!plasma && <div className="grid3">
                    <Num label={tr("Speed")} unit="mm/s" value={current.settings.speed} min={0.1} onChange={(speed) => upS({ speed })} />
                    <Num label={tr("Power")} unit="%" value={current.settings.powerMax} min={0} max={100} onChange={(powerMax) => upS({ powerMax })} />
                    <Num label={tr("Passes")} value={current.settings.passes} min={1} onChange={(v) => upS({ passes: Math.round(v) })} />
                    {libraryType(current) === "cut" && <Num label={tr("Kerf offset")} unit="mm" value={current.settings.kerfOffset ?? 0} step={0.01} onChange={(kerfOffset) => upS({ kerfOffset })} hint={tr("How far the cut moves outward: half the width the beam burns away (negative = inward, 0 = on the line)")} />}
                    {current.settings.mode !== "line" && <Num label={tr("Interval")} unit="mm" value={current.settings.interval} min={0.001} step={0.01} onChange={(interval) => upS({ interval })} />}
                    {current.settings.mode === "image" && (
                      <Select<Dither> label={tr("Image mode")} value={current.settings.dither} onChange={(dither) => upS({ dither })}
                        options={[["jarvis", tr("Jarvis")], ["stucki", tr("Stucki")], ["floyd", tr("Floyd–Steinberg")], ["atkinson", tr("Atkinson")], ["ordered", tr("Ordered")], ["threshold", tr("Threshold")], ["grayscale", tr("Grayscale")], ["slices", "3D slices"]]} />
                    )}
                    {(fields.has("frequency") || current.settings.frequencyKhz !== 30) && (
                      <Num label={tr("Frequency")} unit="kHz" value={current.settings.frequencyKhz} min={1} onChange={(frequencyKhz) => upS({ frequencyKhz })} />
                    )}
                    {pulsed && (
                      <Num label={fields.sourceFirst ? tr("Q-Pulse") : tr("Pulse width")} unit={fields.pulseUnit} value={current.settings.pulseNs} min={fields.range("qPulse").min ?? 1} max={fields.range("qPulse").max} step={fields.range("qPulse").step ?? 1} onChange={(pulseNs) => upS({ pulseNs })} />
                    )}
                  </div>}
                  {!plasma && <div className="toggles">
                    <Toggle label={tr("Air assist")} value={current.settings.airAssist} onChange={(airAssist) => upS({ airAssist })} />
                  </div>}
                  <label className="field"><span className="field-label">{tr("Notes")}</span>
                    <textarea rows={2} value={current.notes} onChange={(e) => up({ notes: e.target.value })} placeholder={tr("Focus, air, supplier, what to watch for…")} />
                  </label>
                  <MaterialPhotos key={current.id} entry={current} />
                </fieldset>
                <div className="row lib-actions">
                  {(
                    <>
                      <button className="btn" onClick={() => duplicateEntry(current.id)}>{tr("Duplicate")}</button>
                      {machine && current.machineId !== machine.id && !suitsLaser(current, machine) && (
                        <button className="btn" onClick={() => up({ machineId: machine.id, machineName: machine.name })} title={tr("Re-tag this setting for the selected machine")}>{tr("Use for this machine")}</button>
                      )}
                      <button className="btn danger" onClick={() => void remove([current])}>{tr("Delete")}</button>
                    </>
                  )}
                  <span className="spacer" />
                  <button
                    className="btn" disabled={!suitsLaser(current, machine)} onClick={() => setJobMaterial(materialOf(current), current.id)}
                    title={suitsLaser(current, machine) ? tr("Set every layer for this material: this setting on the layers of its type, and the material's other settings on the rest") : tr("This setting is for another laser")}
                  >{tr("Apply to All Layers")}</button>
                  <button className="btn go" disabled={!activeLayer} onClick={() => { applyEntry(activeLayer!.id, current); toast(tr("Applied to layer “{name}”.", { name: String(activeLayer!.name) })); }}>{tr("Apply to “")}{activeLayer?.name ?? tr("layer")}”
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Which laser a material file is for: the Add Laser wizard's Manufacturer / Model lists, starting at the current laser. */
function ImportFor({ file, count, skipped, onImport, onCancel }: { file: string; count: number; skipped: number; onImport: (maker: string, model: string) => void; onCancel: () => void }) {
  const machine = useStore((s) => s.machine);
  const [makers, setMakers] = useState<CatalogMaker[]>(() => catalogWith([]));
  useEffect(() => { loadVendors().then((v) => setMakers(catalogWith(v))).catch(() => {}); }, []);
  const start = makers.find((c) => c.maker === machine?.maker) ?? makers[0];
  const [maker, setMaker] = useState(start.maker);
  const models = (makers.find((c) => c.maker === maker) ?? makers[0]).models;
  const [mi, setMi] = useState(() => Math.max(0, start.models.findIndex((x) => x.model === machine?.model)));
  const cur = models[Math.min(mi, models.length - 1)];
  return (
    <div className="modal-back" style={{ zIndex: 60 }} onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal gs-dialog" role="dialog" aria-label={tr("Import materials")}>
        <header><h2>{tr("Import Materials")}</h2></header>
        <div className="gs-body">
          <p className="wiz-lead">{count === 1 ? tr("Which laser is the setting in {file} for?", { file: String(file) }) : tr("Which laser are the {count} settings in {file} for?", { count: String(count), file: String(file) })}{skipped ? (" " + tr("({skipped} skipped)", { skipped: String(skipped) })) : ""}</p>
          <LaserTree makers={makers} maker={maker} mi={Math.min(mi, models.length - 1)} onPick={(mk, i) => { setMaker(mk); setMi(i); }} height={240} />
          <div className="muted-text">{tr("Every laser you have of this model lists them, including ones you add later.")}</div>
          <div className="row">
            <span className="spacer" />
            <button className="btn" data-modal-cancel onClick={onCancel}>{tr("Cancel")}</button>
            <button className="btn primary" onClick={() => onImport(maker, cur.model)}>{tr("Import")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
