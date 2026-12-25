import { driverById, driverOptions } from "./pidev/drivers";
import type { Controller, Machine } from "./types";

/** Another controller. Marlin's is kept as a family of the G-code lasers, with its own power scale: S 0-255 where GRBL's is
 *  mostly 0-1000, so a power meant for one isn't sent to the other. */
export function controllerPatch(m: Machine, c: Controller | "marlin" | "smoothie"): Partial<Machine> {
  if (c === "marlin") return { controller: "grbl", family: "marlin", sMax: 255, dynamicPower: false, arcFitting: false, options: driverOptions(driverById("marlin")!, undefined) };
  // kept at 0-1000: its G-code is written on the board's own scale (the driver's fullPower)
  if (c === "smoothie") return { controller: "grbl", family: "smoothie", sMax: 1000, dynamicPower: true, arcFitting: false, options: driverOptions(driverById("smoothie")!, undefined) };
  return { controller: c, ...(m.family === "marlin" || m.family === "smoothie" ? { family: "" } : {}) };
}
