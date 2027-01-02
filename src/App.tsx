import { dropTaker, isPluginFile } from "./lib/dropTarget";
import { enableResizableModals } from "./lib/resizableModals";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { api, events, inTauri } from "./lib/api";
import { accelFromEvent, commandForKey, effectiveKeys, isWindows, menuMisses, oncePerPress, plainZoom, tipKey, toolKeyLabel } from "./lib/shortcuts";
import { runKey } from "./lib/runOnly";
import "./lib/plugins/jobShapes";
import { getState, inBackground, inTab, isCanvasInteracting, log, onCanvasInteracting, setState, tabOfSession, toast as showToast, useStore, type Tool } from "./lib/store";
import { Toast } from "./ui/Toast";
import {
  copySelection, cutSelection, generateNow, refreshVariableText, initSeries, watchCutLine, autosaveTick, offerRecovery, openWaitingFiles, requestClose, handleMenu, runCommand, importFile, paste as pasteHere,
} from "./lib/actions";
import { DesignCanvas } from "./ui/DesignCanvas";
import { LaserTabs } from "./ui/LaserTabs";
import { nextTab } from "./lib/tabs";
import { DockPlace, FloatingPanes, PanelsWindow } from "./ui/Dock";
import { activeDoc, onPanelsPage, panelsWin } from "./lib/panelsWindow";
import { PluginButtons, Toolbars } from "./ui/Toolbars";
import { DiscordButton } from "./ui/DiscordButton";
import { CoffeeButton } from "./ui/CoffeeButton";
import { MenuIcon } from "./ui/MenuIcon";
import { useFlyout } from "./ui/flyout";
import { MacroEditorHost } from "./ui/Macros";
import { PreferencesDialog } from "./ui/PreferencesDialog";
import { ThemeEditor } from "./ui/ThemeEditor";
import { AboutDialog } from "./ui/AboutDialog";
import { IconsDialog } from "./ui/IconsDialog";
import { UpdateDialog, checkAtStart } from "./ui/UpdateDialog";
import { ModelDialog } from "./ui/ModelDialog";
import { initMcp } from "./lib/mcp";
import { loadPlugins } from "./lib/plugins/host";
import { PluginForm } from "./ui/PluginForm";
import { PluginsDialog } from "./ui/PluginsDialog";
import { AddLaserWizard } from "./ui/AddLaserWizard";
import { usePrefs } from "./lib/prefs";
import { ArrayButton } from "./ui/ArrayTool";
import { NodeToolsButton } from "./ui/NodeTools";
import { capsFor } from "./lib/caps";
import { t } from "./lib/i18n";
import { GcodeView } from "./ui/GcodeView";
import { BoxMaker } from "./ui/BoxMaker";
import { BarcodeDialog } from "./ui/BarcodeTool";
import { ShortcutsEditor } from "./ui/ShortcutsEditor";
import { jobProgress, loadJobs, onJobEnd } from "./lib/jobLog";
import { sound } from "./lib/eventSounds";
import { systemFonts } from "./ui/FontPicker";
import { MachineDialog } from "./ui/MachineDialog";
import { SetupChecklist } from "./ui/SetupChecklist";
import { DeviceOnlineWindow, LaserDeviceEditorWindow, LaserDevicesWindow } from "./ui/LaserDeviceEditor";
import { MaterialTestDialog } from "./ui/MaterialTestDialog";
import { OffsetDialog } from "./ui/OffsetDialog";
import { SelectBySizeDialog } from "./ui/SelectBySizeDialog";
import { CutOptimizeDialog } from "./ui/CutOptimizeDialog";
import { ArtLibrary } from "./ui/ArtLibrary";
import { ImageAdjustDialog } from "./ui/ImageAdjustDialog";
import { ImportSettingsDialog } from "./ui/ImportSettings";
import { RestoreLaserDialog } from "./ui/RestoreLaser";
import { EditItemDialog } from "./ui/EditItemDialog";
import { LaserTestWizard } from "./ui/LaserTestWizard";
import { ConnectFailed } from "./ui/ConnectFailed";
import { PairingPrompt } from "./ui/PairingPrompt";
import { GettingStarted, shouldWelcome } from "./ui/HelpDialogs";
import { AssistantHelp } from "./ui/AssistantHelp";
import { FeedbackDialog } from "./ui/FeedbackDialog";
import { MaterialLibrary } from "./ui/MaterialLibrary";
import { CameraAlign } from "./ui/CameraAlign";
import { CalibrateDialog } from "./ui/CalibrateDialog";
import { HeadCamera } from "./ui/HeadCamera";
import { XTOOL_FIELD, headCamPhoto, refreshXtoolField } from "./lib/cameraRuntime";
import { PdfPagePicker } from "./ui/PdfPagePicker";
import { loadCalibs } from "./lib/cameraRuntime";
import { initLibrary } from "./lib/libraryActions";
import { catalog, lastMachineId, loadMachineSettings, machineList, patchMachine, rememberChoice } from "./lib/machineSettings";
import { reportedModelPatch } from "./lib/pidev/deviceUpdates";
import { LIBRARY, iconPath, libInfo } from "./lib/shapeLibrary";
import { initSimLink } from "./lib/simLink";
import { watchFirstJobs } from "./lib/verifyLaser";
import { cantMoveLaser, reopenLaserTest, autoConnect, connectionClosed, setMaterialHeight } from "./lib/actions";
import { measured as pluginsMeasured } from "./lib/plugins/steps";
import { getPlugins, toolsFrom, usePlugins } from "./lib/plugins/host";
import { PluginIcon } from "./ui/PluginsDialog";
import { showFieldMenu } from "./ui/contextMenu";
import { enableDraggableModals } from "./lib/draggableModals";
import { enableRangeWheel } from "./lib/wheelInputs";

/** Select: the classic Windows arrow pointer, white with a dark outline. */
const POINTER_ICON = <MenuIcon id="tools.select" size={20} />;

/** Pan: an open hand, drawn in the text color like the other tools. */
const PAN_ICON = <MenuIcon id="tools.pan" size={20} />;

// a pen whose tip trails a freeform line
const FREEHAND_ICON = <MenuIcon id="tools.pen" size={20} />;

// a fountain pen's nib: curves placed point by point
const CURVES_ICON = <MenuIcon id="tools.curves" size={20} />;

// a sharpened pencil whose lead draws a straight line
const LINE_ICON = <MenuIcon id="tools.line" size={20} />;

// a large serif T
const TEXT_ICON = <MenuIcon id="tools.text" size={20} />;

// a ruler, tilted, with tick marks along one edge
const MEASURE_ICON = <MenuIcon id="tools.measure" size={20} />;

// Rectangle, ellipse, polygon and star live in the Shapes flyout (BASIC_SHAPES); the rail's order is set where it's
// drawn (ToolGroupButton)
const TOOLS: { id: Tool; icon: ReactNode; label: string }[] = [
  { id: "select", icon: POINTER_ICON, label: t("Select & move") },
  { id: "eraser", icon: <MenuIcon id="tools.eraser" size={20} />, label: t("Eraser — swipe over shapes to erase them") },
  { id: "text", icon: TEXT_ICON, label: t("Text") },
  { id: "freehand", icon: FREEHAND_ICON, label: t("Freehand pen — press and draw") },
  { id: "pen", icon: CURVES_ICON, label: t("Curves — click for corners, drag for curves") },
  { id: "line", icon: LINE_ICON, label: t("Line / polyline") },
  { id: "measure", icon: MEASURE_ICON, label: t("Measure — drag between two points") },
  { id: "size", icon: <MenuIcon id="tools.size" size={20} />, label: t("Parameters: drag one onto a side or a circle, or click a side and type its size") },
  { id: "nodeCut", icon: <MenuIcon id="tools.nodeCut" size={20} />, label: t("Scissors: click a line to cut it out, from one crossing to the next") },
  { id: "tabs", icon: <MenuIcon id="tools.tabs" size={20} />, label: t("Holding tabs: click a cut to leave a small bridge there") },
  { id: "pan", icon: PAN_ICON, label: t("Pan") },
];

/** a shortcut the page and the menu bar both report runs once */
const first = oncePerPress();

function inField() {
  const a = activeDoc().activeElement as HTMLElement | null;
  return !!a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA");
}

/** Text highlighted on the page (the console, the G-code view…): Copy copies that, not the design. */
function textSelected() {
  const sel = activeDoc().getSelection();
  return !!sel && !sel.isCollapsed && sel.toString().length > 0;
}

export default function App() {
  const view = useStore((s) => s.view);
  const tool = useStore((s) => s.tool);
  const machine = useStore((s) => s.machine);
  const outFor = useStore((s) => s.outputFor);
  const doc = useStore((s) => s.doc);
  const key = useStore(runKey);

  // an unverified laser's first finished job asks whether it works (verifyLaser.ts)
  useEffect(() => watchFirstJobs(), []);

  // bootstrap + backend events
  useEffect(() => {
    if (!inTauri) return;
    loadMachineSettings().then(() =>
      api.presets().then((list) => {
        const ms = machineList(list);
        setState({ machines: ms, machine: getState().machine ?? ms.find((m) => m.id === lastMachineId()) ?? ms[0] ?? null });
        import("@tauri-apps/api/app").then((a) => Promise.all([a.getVersion(), a.getIdentifier()])).then(([version, id]) => loadPlugins(version, id)).catch((e) => console.warn("plugins", e));
        // laser devices the user installed join the list; then lasers set up from devices take newer versions' values
        import("./lib/pidev/installed").then(async (d) => { await d.loadInstalledDevices(); d.updateLasersFromDevices(); }).catch(() => {});
        // machines are known now, so a recovered project can pick its own
        // then the files PiLight was opened with, and any double-clicked later
        offerRecovery().catch(() => {}).then(() => {
          tabsBack = true;
          return openWaitingFiles();
        }).then(() => {
          // and connect the laser, if that's switched on: the tab in front's, now that it's known which that is
          if (ms.length) return autoConnect();
        });
        // a laser test that waited for a restart comes back; no lasers yet: set one up first; otherwise the welcome, if it's due
        reopenLaserTest().then((back) => {
          if (back) return;
          if (!ms.length) setState({ addLaserOpen: true });
          else if (shouldWelcome()) setState({ helpOpen: "start" });
        });
      }),
    );
    let tabsBack = false;
    const unOpen = events.openFiles(() => { if (tabsBack) openWaitingFiles(); });
    // the close button asks before throwing unsaved work away
    const unClose = getCurrentWindow().onCloseRequested((e) => {
      e.preventDefault();
      requestClose();
    });
    api.drivers().then((drivers) => setState({ drivers }));
    checkAtStart();
    // AI assistants (Preferences ▸ Assistant)
    const unMcp = initMcp();
    initLibrary();
    loadJobs();
    const unSeries = initSeries();
    const unCut = watchCutLine();
    // the Virtual Laser window, when open, shows the tabs' virtual lasers
    const unSim = initSimLink(generateNow);
    systemFonts(); // read the installed fonts in the background, ready for the text tool
    loadCalibs();
    // Each laser's events go to its tab (laser tabs): the front tab's as before tabs, a background tab's on its state
    // put in place for a moment (`inTab`; only what's done at once). Session 0 isn't a connection's (the laser test's
    // pairing): the front tab's. A connection no tab has (an old one closing) is ignored.
    const route = (sid: number, f: () => void, frontOnly = false) => {
      const tab = sid === 0 ? getState().tabId : tabOfSession(sid);
      if (!tab) return;
      if (tab === getState().tabId) f();
      else if (!frontOnly) inTab(tab, f);
    };
    // the laser (or file) of the background tab whose state is in place, for its toasts
    const backgroundName = () => getState().machine?.name || t("Another tab");
    // a background tab's job ends: say how, with which laser
    const unEnd = onJobEnd((r) => {
      // every tab's job, front or not
      sound(r === "finished" ? "done" : r === "errors" ? "error" : "stop");
      if (!inBackground()) return;
      const name = backgroundName();
      if (r === "finished") showToast(t("{laser}: the job is done.", { laser: name }));
      else if (r === "stopped") showToast(t("{laser}: the job stopped.", { laser: name }), "error");
      else if (r === "errors") showToast(t("{laser}: the job ended with errors.", { laser: name }), "error");
    });
    // when sending a job last failed: the Console's next error says why
    let sendFailed = 0;
    const subs = [
      events.console((m, sid) =>
        route(sid, () => {
          log(m);
          // a background tab's laser reports a problem: say so, with which laser
          if (m.dir === "error" && inBackground()) showToast(`${backgroundName()}: ${m.text}`, "error");
          // a job that never got as far as uploading (laser busy, pairing refused…), or broke off on the way: say why in
          // a window that stays. In the Console alone it went unseen, and the laser's button did nothing (the user, 2027-01-02)
          if (m.dir === "error" && (getState().upload?.state === "preparing" || Date.now() - sendFailed < 1500)) {
            sendFailed = 0;
            setState({ upload: null, sendError: m.text });
          }
          // the laser has the job and waits for its button: say so where people look
          if (m.dir === "info" && (m.text.startsWith("Ready ✓") || m.text.startsWith("Frame ready ✓"))) showToast(m.text, "info");
        }),
      ),
      // a looping frame ends when the laser goes idle again (stopped, or it ended by itself)
      events.status((status, sid) => route(sid, () => {
        const was = getState().status?.state ?? "";
        const now = status?.state ?? "";
        // paused at the laser (its button, a key) or by PiLight; an alarm
        if (now === "Hold" && was !== "Hold" && getState().progress?.running) sound("pause");
        if (now.startsWith("Alarm") && !was.startsWith("Alarm")) sound("error");
        setState({
        status,
        // (not one only the Virtual Laser window draws: its laser stands still)
        ...(status?.state === "Idle" && !getState().simFrame?.loops ? { framing: false } : {}),
        // Pause / Resume follows the laser, whoever paused it (its own button, a key, PiLight)
        ...(status?.state === "Hold" ? { paused: true } : status?.state === "Run" ? { paused: false } : {}),
        });
      })),
      events.progress((progress, sid) =>
        route(sid, () => {
          setState(progress.running ? { progress } : { progress, paused: false, simFrame: null });
          jobProgress(progress);
        }),
      ),
      events.closed((sid) =>
        route(sid, () =>
          connectionClosed(),
        ),
      ),
      // a Stop that didn't get through: over the app, not only in the Console (a background tab's error already is)
      events.alert((text, sid) => route(sid, () => { if (!inBackground() && getState().sendError !== text) showToast(text, "error"); })),
      events.allClear((text, sid) => route(sid, () => { if (!inBackground()) showToast(text); })),
      events.upload((u, sid) =>
        route(sid, () => {
          setState({ upload: u.state === "sending" ? { state: "sending", kb: u.kb, sentKb: u.sentKb, ms: u.ms, since: getState().upload?.since ?? Date.now() } : null });
          if (u.state === "failed") sendFailed = Date.now();
          if (u.state === "done" && capsFor(getState().machine).panelStart)
            showToast(t("The job is on the laser. Choose it under File on the laser's panel and press Start there."), "info");
        }),
      ),
      events.model((laserModel, sid) =>
        route(sid, () => {
          setState({ laserModel });
          // an xTool added by hand: take the driver profile and options of the model it says it is
          const m = getState().machine;
          const p = m && reportedModelPatch(catalog(), m, laserModel);
          if (p) {
            const changed = JSON.stringify(p.options) !== JSON.stringify(m!.options ?? {});
            patchMachine(p);
            if (changed) log({ dir: "info", text: t("This laser says it's a {laserModel}: PiLight now uses that model's settings. Reconnect for its camera and Measure.", { laserModel: String(laserModel) }) });
          }
        }),
      ),
      // photos are asked for from the tab in front
      events.photo((m, sid) => route(sid, () => void headCamPhoto(m), true)),
      events.height(({ height }, sid) =>
        route(sid, () => {
          // the target is only shown while measuring
          setState({ measuring: false, heightPicking: false });
          if (height != null) {
            setMaterialHeight(height, "measured");
            if (tabOfSession(sid) === getState().tabId) void pluginsMeasured();
          }
          // xTool galvos (F2 Ultra): the camera rides on the lift, so its photo is right for the surface
          // it just focused on: take a fresh one, as xTool Studio does after measuring (in front only: it waits)
          const st = getState();
          if (height != null && tabOfSession(sid) === st.tabId && st.machine?.motion === "galvo" && st.cameraCalibs[st.machine.id]?.source === XTOOL_FIELD)
            refreshXtoolField().catch(() => {});
        }),
      ),
      events.menu((id) => {
        if (id === "edit.pasteInPlace") pasteInPlaceAt = performance.now();
        if (first(id, "menu", performance.now())) handleMenu(id);
      }),
    ];
    const dd = getCurrentWebview().onDragDropEvent(async (e) => {
      if (e.payload.type !== "drop") return;
      // a dialog that takes files (the galvo calibration photo) gets them instead of the design
      const take = dropTaker();
      if (take) return take(e.payload.paths);
      // a plugin file goes to the Plugins window, which asks before anything is installed
      const plugins = e.payload.paths.filter(isPluginFile);
      if (plugins.length) {
        if (!getPlugins().developer) showToast(t("Plugin files can only be loaded in Developer Mode, which is for writing and testing plugins."), "error");
        else if (!getState().pluginsOpen && document.querySelector(".modal-back")) showToast(t("Close the open window first, then drop the plugin again."), "error");
        else setState((s) => ({ pluginsOpen: true, pluginFiles: [...s.pluginFiles, ...plugins] }));
      }
      for (const p of e.payload.paths) if (!isPluginFile(p)) await importFile(p);
    });
    // laser shortcuts (no menu for them; see LASER_KEYS)
    const laserKeys = (e: KeyboardEvent) => {
      // ⌃Tab / ⌃⇧Tab: the next or previous laser tab
      if (e.key === "Tab" && e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        nextTab(e.shiftKey ? -1 : 1);
        return;
      }
      // a ⌘ / Ctrl / Alt shortcut the menus don't have (the laser's, the zooms, the user's own for toolbar-only
      // commands): anywhere but behind the Customize Shortcuts window, which is listening for keys
      if (getState().shortcutsOpen) return;
      // ⌥ + a key types a character in a field on a Mac
      if (!e.metaKey && !e.ctrlKey && inField()) return;
      const a = accelFromEvent(e);
      const st = getState();
      const zoom = plainZoom(e);
      if (zoom && st.view !== "sim" && !document.querySelector(".modal-back") && !panelsWin()?.document.querySelector(".modal-back") && !(a && commandForKey(st.keyMap, new Set(), a, false))) {
        e.preventDefault();
        return handleMenu(zoom);
      }
      if (!a) return;
      // AltGr types a character (ć is AltGr + C) and Windows calls it Ctrl + Alt
      if (inField() && e.getModifierState("AltGraph")) return;
      // the menus' keys are taken here too on Windows, where the page gets them and the menus don't, and in the
      // panels' own window, which has no menu bar on Windows and Linux; and the ones Linux's menus miss
      const noMenu = isWindows || menuMisses(a) || (!!e.view && e.view === panelsWin() && !/Mac/.test(navigator.platform));
      const id = commandForKey(st.keyMap, new Set(noMenu ? [] : st.menuItems.map(([i]) => i)), a, true);
      // Linux's web view pastes on this key by itself, whichever command has it (Flip Vertical with LightBurn's keys)
      if (a === "CmdOrCtrl+Shift+V" && !inField()) pasteInPlaceAt = performance.now();
      if (!id) return;
      if (id === "edit.pasteInPlace") pasteInPlaceAt = performance.now();
      e.preventDefault();
      if (first(id, "key", performance.now())) runCommand(id);
    };
    let pasteInPlaceAt = 0;
    let middleClickAt = 0;
    const noteMiddle = (e: MouseEvent) => {
      if (e.button !== 1 || inField()) return;
      middleClickAt = performance.now();
      e.preventDefault();
    };
    const copy = (e: ClipboardEvent) => { if (!inField() && !textSelected()) { copySelection(); e.preventDefault(); } };
    const cut = (e: ClipboardEvent) => { if (!inField()) { cutSelection(); e.preventDefault(); } };
    const paste = (e: ClipboardEvent) => {
      if (inField()) return;
      const now = performance.now();
      if (now - pasteInPlaceAt < 250 || now - middleClickAt < 400) { e.preventDefault(); return; }
      void pasteHere(undefined, e);
      e.preventDefault();
    };
    // no browser menu (Reload, Inspect, Look Up…) anywhere; text fields get PiLight's own edit menu
    const noBrowserMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return; // a menu of PiLight's own is already showing
      const t = e.target as HTMLElement | null;
      e.preventDefault();
      if (t?.closest("input, textarea, [contenteditable='true']")) showFieldMenu().catch(() => {});
    };
    const listenOn = (w: Window) => {
      const d = w.document;
      w.addEventListener("keydown", laserKeys);
      d.addEventListener("copy", copy);
      d.addEventListener("cut", cut);
      d.addEventListener("paste", paste);
      d.addEventListener("mousedown", noteMiddle, true);
      d.addEventListener("mouseup", noteMiddle, true);
      d.addEventListener("auxclick", noteMiddle, true);
      d.addEventListener("contextmenu", noBrowserMenu);
      const offModals = enableDraggableModals(w);
      const offWheel = enableRangeWheel(w);
      const unResize = enableResizableModals(w);
      return () => {
        w.removeEventListener("keydown", laserKeys);
        d.removeEventListener("copy", copy);
        d.removeEventListener("cut", cut);
        d.removeEventListener("paste", paste);
        d.removeEventListener("mousedown", noteMiddle, true);
        d.removeEventListener("mouseup", noteMiddle, true);
        d.removeEventListener("auxclick", noteMiddle, true);
        d.removeEventListener("contextmenu", noBrowserMenu);
        offModals();
        offWheel();
        unResize();
      };
    };
    const unListen = listenOn(window);
    const unPanels = onPanelsPage(listenOn);
    return () => {
      subs.forEach((p) => p.then((u) => u()));
      dd.then((u) => u());
      unSeries();
      unCut();
      unEnd();
      unSim();
      unMcp();
      unClose.then((u) => u());
      unOpen.then((u) => u());
      unListen();
      unPanels();
    };
  }, []);

  // PiLight's or LightBurn's keyboard shortcuts, and the user's own (Customize Shortcuts): the menus are built with
  // them, then every command's keys (`keyMap`) are worked out for the tooltips, the canvas and the editor
  const { lightburnKeys, customKeys } = usePrefs();
  const keyMap = useStore((s) => s.keyMap);
  useEffect(() => {
    const done = (items: [string, string, string][]) =>
      setState({ menuItems: items, keyMap: effectiveKeys(items, lightburnKeys, customKeys) });
    if (!inTauri) return void done([]);
    api.setShortcutStyle(lightburnKeys)
      .then(() => invoke("set_custom_keys", { keys: customKeys }))
      .then(() => Promise.all([invoke<[string, string, string][]>("menu_shortcuts"), invoke<[string, string, string][]>("menu_items")]))
      .then(([l, items]) => {
        setState({ menuKeys: Object.fromEntries(l.map(([id, , a]) => [id, a])) });
        done(items);
      })
      .catch(() => {});
  }, [lightburnKeys, customKeys]);

  // autosave unsaved work, as often as Preferences says (0 = off)
  const autosaveMin = usePrefs().autosaveMinutes;
  useEffect(() => {
    if (!inTauri || autosaveMin <= 0) return;
    const t = setInterval(autosaveTick, autosaveMin * 60_000);
    return () => clearInterval(t);
  }, [autosaveMin]);

  // variable text follows its values (serial / CSV row), including after undo
  const vars = doc.vars;
  const firstVars = useRef(true);
  useEffect(() => {
    if (firstVars.current) { firstVars.current = false; return; }
    refreshVariableText();
  }, [vars]);

  // pick the same machine next launch
  useEffect(() => {
    if (machine) rememberChoice(machine.id);
  }, [machine?.id]);

  // keep the estimate fresh (debounced), paused while dragging on the canvas so IPC serialization never stalls mid-drag
  useEffect(() => {
    if (!machine) return;
    if (outFor === doc && getState().outputKey === key) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(t);
      if (!isCanvasInteracting()) t = setTimeout(() => generateNow(true), 600);
    };
    schedule();
    const off = onCanvasInteracting((on) => {
      if (on) clearTimeout(t);
      else schedule();
    });
    return () => { clearTimeout(t); off(); };
  }, [doc, machine, key]);

  // window title: PiLight and its version (the user, 2026-12-08); each tab says its file and laser (laser tabs, 2026-12-07)
  useEffect(() => {
    document.title = "PiLight";
    if (!inTauri) return;
    import("@tauri-apps/api/app")
      .then((a) => a.getVersion())
      .then((v) => {
        const title = v ? `PiLight ${v}` : "PiLight";
        document.title = title;
        return getCurrentWindow().setTitle(title);
      })
      .catch(() => {});
  }, []);

  if (!inTauri) {
    return <div className="no-tauri">{t("PiLight runs as a desktop app. Start it with")}{" "}<code>npm run app</code>.</div>;
  }

  return (
    <div className="app">
      {/* the logo leads the first toolbar row (it doesn't move) */}
      <Toolbars lead={<div className="brand brand-click" title={t("About PiLight")} onClick={() => setState({ aboutOpen: true })}><span className="brand-pi">Pi</span><span className="brand-light">Light</span></div>} trail={<><DiscordButton /><CoffeeButton /></>} />

      <div className="body">
        {view === "design" && (
          <aside className="toolrail">
            <ToolGroupButton ids={SELECT_TOOLS} />
            <ShapesButton />
            {(["text", "freehand", "node", "measure"] as Tool[]).map((id) => {
              if (id === "freehand") return <ToolGroupButton key={id} ids={LINE_TOOLS} />;
              if (id === "node") return <NodeToolsButton key={id} />;
              if (id === "measure") return <ToolGroupButton key={id} ids={MEASURE_TOOLS} />;
              const x = TOOLS.find((o) => o.id === id)!;
              return (
                <button key={id} className={tool === id ? "on" : ""} title={tipKey(x.label, toolKeyLabel(id, keyMap))} onClick={() => setState({ tool: id })}>
                  {x.icon}
                </button>
              );
            })}
            <ArrayButton />
            <AppsButton />
            <PluginTools />
            <MoveLaserButton />
          </aside>
        )}
        {/* a tab per laser: the work area and the right-hand panels are the tab's; the toolbars and the tool rail
            act on the tab in front */}
        <div className="tabbed">
          <LaserTabs />
          <div className="tab-body">
            <main className="main">
              {view === "design" && <DesignCanvas />}
              {view === "gcode" && <GcodeView />}
            </main>
            <DockPlace />
          </div>
        </div>
      </div>
      <FloatingPanes />
      <PanelsWindow />
      <BoxMaker />
      <BarcodeDialog />
      <PluginsDialog />
      <PluginForm />
      <ShortcutsEditor />
      <MachineDialog />
      <SetupChecklist />
      <MaterialTestDialog />
      <OffsetDialog />
      <SelectBySizeDialog />
      <CutOptimizeDialog />
      <ArtLibrary />
      <ImageAdjustDialog />
      <EditItemDialog />
      <LaserTestWizard />
      <PreferencesDialog />
      <MacroEditorHost />
      <AboutDialog />
      <IconsDialog />
      <UpdateDialog />
      <ModelDialog />
      <AddLaserWizard />
      <RestoreLaserDialog />
      <ImportSettingsDialog />
      <LaserDeviceEditorWindow />
      <LaserDevicesWindow />
      <DeviceOnlineWindow />
      <PairingPrompt />
      <ConnectFailed />
      <ThemeEditor />
      <GettingStarted />
      <AssistantHelp />
      <FeedbackDialog />
      <MaterialLibrary />
      <CalibrateDialog />
      {/* over the Calibrate dialog: its Camera tab and the X1's line-up open this */}
      <CameraAlign />
      <HeadCamera />
      <PdfPagePicker />
      <Toast />
    </div>
  );
}


/** Click on the design to move the laser head there (the user, 2026-12-31). Where it can't, the button says why. */
function MoveLaserButton() {
  const on = useStore((s) => s.tool === "moveLaser"), why = useStore((s) => cantMoveLaser(s)), gone = useStore((s) => !s.connected || s.machine?.motion === "galvo");
  useEffect(() => { if (on && gone) setState({ tool: "select" }); }, [on, gone]);
  const name = t("Move Laser: click on the design and the head goes there, with the beam off");
  return (
    <button className={on ? "on" : ""} aria-pressed={on} disabled={!on && !!why} title={why ? `${name}\n${why}` : name} onClick={() => setState({ tool: on ? "select" : "moveLaser" })}>
      <MenuIcon id="tools.moveLaser" size={20} />
    </button>
  );
}

type ShapeTool = "rect" | "ellipse" | "polygon" | "star";
/** Plugins' drawing tools, under PiLight's own */
function PluginTools() {
  const tools = toolsFrom(usePlugins()), tool = useStore((s) => s.tool);
  return <>{tools.map((x) => <button key={x.tool} className={tool === x.tool ? "on" : ""} title={`${x.title} (${x.plugin})`} onClick={() => setState({ tool: x.tool })}><PluginIcon icon={x.icon} size={27} /></button>)}</>;
}

const BASIC_SHAPES: { tool: ShapeTool; name: string; d: string }[] = [
  { tool: "rect", name: t("Rectangle"), d: "M4 6.5h16v11H4z" },
  { tool: "ellipse", name: t("Ellipse"), d: "M3 12a9 7 0 1 0 18 0a9 7 0 1 0 -18 0z" },
  { tool: "polygon", name: t("Polygon"), d: "M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z" },
  { tool: "star", name: t("Star"), d: "M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z" },
];
const isShapeTool = (t: Tool) => t === "shape" || BASIC_SHAPES.some((b) => b.tool === t);
const svgIcon = (d: string, size = 20) => (
  <svg width={size} height={size} viewBox="0 0 24 24"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" fillRule="evenodd" /></svg>
);

/**
 * Shapes: one toolbar button standing for the current shape (rectangle to
 * start with). Click it to draw that shape; click again for the flyout with
 * the basic shapes first, then the shape library.
 */
function ShapesButton() {
  const tool = useStore((s) => s.tool);
  const lightburnTips = useStore((s) => s.keyMap);
  const lib = useStore((s) => s.libShape);
  const [last, setLast] = useState<ShapeTool | "shape">("rect");
  const { open, shown, setOpen, ref, rest } = useFlyout();
  // the button follows whichever shape was picked last (also by keyboard: R, E, P, S)
  useEffect(() => {
    if (isShapeTool(tool)) setLast(tool as ShapeTool | "shape");
  }, [tool]);
  const libIcon = (t: (typeof LIBRARY)[number]["type"], size = 20) => svgIcon(iconPath(t), size);
  const basic = BASIC_SHAPES.find((b) => b.tool === last);
  const active = isShapeTool(tool);
  const name = basic ? basic.name : libInfo(lib)?.name ?? t("Shape");
  const pick = (patch: Partial<{ tool: Tool; libShape: string }>) => setState(patch as never);
  return (
    <div className="shapes-btn" ref={ref} {...rest}>
      <button
        className={active ? "on" : ""}
        title={active ? t("{name} — click for more shapes", { name }) : t("{name} (click again for more shapes)", { name })}
        onClick={() => (active ? setOpen(!open) : setState({ tool: last }))}
      >
        {basic ? <MenuIcon id={`shape.${basic.tool}`} size={20} /> : libIcon(lib)}
        <span className="corner-tick" onClick={(e) => { e.stopPropagation(); setOpen(!open); }} />
      </button>
      {shown && (
        <div className="shapes-pop" onPointerDownCapture={() => setOpen(true)} title={t("Drag on the canvas to draw · Shift keeps it 1:1")}>
          <div className="shapes-grid">
            {BASIC_SHAPES.map((b) => (
              <button key={b.tool} className={tool === b.tool ? "on" : ""} title={tipKey(b.name, toolKeyLabel(b.tool, lightburnTips))} onClick={() => pick({ tool: b.tool })}>
                <MenuIcon id={`shape.${b.tool}`} size={24} />
              </button>
            ))}
          </div>
          <div className="shapes-sep" />
          <div className="shapes-grid">
            {LIBRARY.map((l) => (
              <button
                key={l.type}
                className={tool === "shape" && l.type === lib ? "on" : ""}
                title={l.roundable ? t("{name} — corners can be rounded", { name: l.name }) : l.name}
                onClick={() => pick({ libShape: l.type, tool: "shape" })}
              >
                {libIcon(l.type, 24)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// Tools that share a rail button, a flyout like Shapes (the user, 2026-12-10): Select / Pan at the top, then Shapes,
// Text, then Freehand / Line / Curves. Node editing has its own (ui/NodeTools.tsx); after it Parameters / Measure / Scissors /
// Eraser (the user, 2026-12-18 and 2026-12-29). The button shows whichever of its tools was picked last; click it again (or its
// corner) for the others.
const SELECT_TOOLS: Tool[] = ["select", "pan"];
const LINE_TOOLS: Tool[] = ["freehand", "line", "pen"];
const MEASURE_TOOLS: Tool[] = ["size", "measure", "nodeCut", "tabs", "eraser"];
function ToolGroupButton({ ids }: { ids: Tool[] }) {
  const tool = useStore((s) => s.tool);
  const toolKeys = useStore((s) => s.keyMap);
  const { open, shown, setOpen, ref, rest } = useFlyout();
  const [last, setLast] = useState<Tool>(ids[0]);
  // the button follows the tool of its group picked last (also by keyboard)
  useEffect(() => {
    if (ids.includes(tool)) setLast(tool);
  }, [tool, ids]);
  const items = ids.map((id) => TOOLS.find((x) => x.id === id)!);
  const cur = items.find((x) => x.id === last) ?? items[0];
  const active = ids.includes(tool);
  const tip = (x: (typeof items)[number]) => tipKey(x.label, toolKeyLabel(x.id, toolKeys));
  return (
    <div className="shapes-btn" ref={ref} {...rest}>
      <button
        className={active ? "on" : ""}
        title={active ? t("{name} — click for more", { name: tip(cur) }) : tip(cur)}
        onClick={() => (active ? setOpen(!open) : setState({ tool: last }))}
      >
        {cur.icon}
        <span className="corner-tick" onClick={(e) => { e.stopPropagation(); setOpen(!open); }} />
      </button>
      {shown && (
        <div className="shapes-pop pointer-pop" onPointerDownCapture={() => setOpen(true)}>
          <div className="shapes-grid" style={{ gridTemplateColumns: `repeat(${items.length}, 40px)` }}>
            {items.map((x) => (
              <button key={x.id} className={tool === x.id ? "on" : ""} title={tip(x)} onClick={() => setState({ tool: x.id })}>
                {x.icon}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const APPS: { name: string; title: string; open: () => void; icon: ReactNode }[] = [
  {
    name: "barcode",
    title: t("QR code / barcode — make a scannable code from text or a link"),
    open: () => setState({ barcodeOpen: true }),
    icon: <MenuIcon id="tools.barcode" size={24} />,
  },
  {
    name: "boxMaker",
    title: t("Box Maker — boxes with finger joints, tabs & slots"),
    open: () => setState({ boxMakerOpen: true }),
    icon: <MenuIcon id="tools.boxMaker" size={24} />,
  },
  {
    name: "artLibrary",
    title: t("My art library — saved designs to reuse"),
    open: () => setState({ artLibraryOpen: true }),
    icon: <MenuIcon id="tools.artLibrary" size={24} />,
  },
];

/** Apps: the built-in generators and libraries, in one flyout. */
function AppsButton() {
  const { open, shown, setOpen, ref, rest } = useFlyout();
  return (
    <div className="shapes-btn" ref={ref} {...rest}>
      <button className={open ? "on" : ""} title={t("Apps — QR code / barcode, Box Maker, Art library")} onClick={() => setOpen(!open)}>
        <MenuIcon id="tools.apps" size={20} />
        <span className="corner-tick" />
      </button>
      {shown && (
        <div className="shapes-pop apps-pop">
          <div className="shapes-grid">
            <PluginButtons bar="apps" at="start" size={24} pressed={() => setOpen(false)} />
            {APPS.map((a) => (
              <button key={a.name} title={a.title} onClick={() => { setOpen(false); a.open(); }}>
                {a.icon}
              </button>
            ))}
            <PluginButtons bar="apps" size={24} pressed={() => setOpen(false)} />
          </div>
        </div>
      )}
    </div>
  );
}
