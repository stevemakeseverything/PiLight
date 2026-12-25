// Plasma cutters: a torch on a GRBL board, or a Langmuir table. PiLight plans the cuts and saves the G-code file (crates/core/src/plasma.rs,
// whose defaults these are); it never runs the job itself.
import type { Layer, Machine } from "./types";
import { t } from "./i18n";

export type PlasmaSide = "auto" | "outside" | "inside" | "on";

/** A layer's plasma settings; its speed is the layer's own. */
export interface PlasmaCut {
  /** the full width the arc cuts away, mm */
  kerf: number;
  side: PlasmaSide;
  pierceHeight: number;
  /** seconds */
  pierceDelay: number;
  cutHeight: number;
  leadIn: number;
  overcut: number;
  /** square to the edge, or already going the cut's way when it gets there */
  leadShape: "straight" | "along";
  /** round the other way: outlines counter-clockwise, holes clockwise */
  reverse: boolean;
  /** what the cutter is set to, a note only (0 = not said) */
  amps: number;
}

/** The cutter's own settings, the same for every layer. */
export interface PlasmaMachine {
  /** the program that runs the file: any GRBL board's, or Langmuir's */
  runsOn: "grbl" | "firecontrol";
  /** FireControl: the torch height control holds the height while it cuts */
  heightControl: boolean;
  safeZ: number;
  /** mm/min */
  plungeFeed: number;
  probe: boolean;
  probeOffset: number;
  probeFeed: number;
  probeDepth: number;
  /** what switches the torch (both empty: M3 and M5) */
  torchOn: string;
  torchOff: string;
  /** seconds it stays put once the torch is off, before it goes up */
  offDelay: number;
}

export const PLASMA_CUT: PlasmaCut = { kerf: 1.8, side: "auto", pierceHeight: 1, pierceDelay: 1, cutHeight: 0.1, leadIn: 2, overcut: 0, leadShape: "straight", reverse: false, amps: 0 };
export const PLASMA_MACHINE: PlasmaMachine = { runsOn: "grbl", heightControl: true, safeZ: 8, plungeFeed: 60, probe: false, probeOffset: 3, probeFeed: 500, probeDepth: 30, torchOn: "", torchOff: "", offDelay: 0 };

/** On a Langmuir table, from files that cut 11 gauge steel well on one (`cut_for` in crates/core/src/plasma.rs has the same) */
const FIRECONTROL_CUT: PlasmaCut = { ...PLASMA_CUT, kerf: 1.5, pierceHeight: 3.8, pierceDelay: 0.5, cutHeight: 1.5, leadIn: 3 };
/** 1 in up between cuts, down at 50 in/min; finds the sheet at 100 in/min, up to 5 in down, and rises 0.02 in after it.
 *  The torch waits 0.1 s once it's off before it goes up */
export const FIRECONTROL: PlasmaMachine = { runsOn: "firecontrol", heightControl: true, safeZ: 25.4, plungeFeed: 1270, probe: true, probeOffset: 0.508, probeFeed: 2540, probeDepth: 127, torchOn: "", torchOff: "", offDelay: 0.1 };

export const isPlasma = (m: Pick<Machine, "kind"> | null | undefined) => m?.kind === "plasma";
export const usesFireControl = (m: Pick<Machine, "kind" | "plasma"> | null | undefined) => isPlasma(m) && m!.plasma?.runsOn === "firecontrol";
/** A layer's settings; one without its own gets what suits the cutter. */
export const plasmaOf = (l: Pick<Layer, "plasma">, m?: Pick<Machine, "kind" | "plasma"> | null): PlasmaCut => ({ ...(usesFireControl(m) ? FIRECONTROL_CUT : PLASMA_CUT), ...l.plasma });
export const plasmaMachineOf = (m: Pick<Machine, "plasma">): PlasmaMachine => ({ ...PLASMA_MACHINE, ...m.plasma });

/** What a machine needs to be a plasma cutter: GRBL, a file as its only way out, and plain lines. */
export const plasmaPatch = (m: Machine): Partial<Machine> => ({
  kind: "plasma", motion: "gantry", controller: "grbl", family: "", fileOnly: true, connKind: "file", address: "", link: undefined,
  arcFitting: false, plasma: plasmaMachineOf(m),
});

/** A new plasma cutter, its zero at the front left. */
export const newPlasmaCutter = (base: Machine): Machine => ({
  ...base, ...plasmaPatch(base), name: t("Plasma cutter"), bedW: 740, bedH: 830, origin: "frontLeft", maxRate: 6000, zAxis: false,
  gcode: { ...base.gcode!, start: "G54" },
});

/** The tables PiLight knows by name, for Add Device (sizes from the maker, mm). */
export const PLASMA_TABLES = [{ maker: "Langmuir Systems", model: "CrossFire PRO", bedW: 1225.55, bedH: 845.82 }] as const;

export const newPlasmaTable = (base: Machine, x: (typeof PLASMA_TABLES)[number]): Machine => ({
  ...newPlasmaCutter(base), name: `${x.maker.split(" ")[0]} ${x.model}`, maker: x.maker, model: x.model, bedW: x.bedW, bedH: x.bedH, plasma: { ...FIRECONTROL },
  // the files that cut well on one have them
  arcFitting: true,
  gcode: { ...base.gcode!, header: "", start: "", end: "" },
});
