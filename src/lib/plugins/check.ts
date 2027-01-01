// Checks shared by everything that reads what a plugin sends.
export type Args = Record<string, unknown>;

/** Text to show: one line, no invisible or direction-changing characters */
export const plain = (v: unknown, most: number) => (typeof v === "string" ? v.replace(/[\p{C}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, most) : "");

/** Something the plugin did wrong: the message goes back to it. For its author, so in English like the API. */
export class No extends Error {}

const misfits = new Set<string>();
/** The plugin asked for something this PiLight doesn't have: it's made for another version, or has a mistake. Nothing
 *  its user did, so they're told only that (`isMisfit`); the message itself is for its author. */
export class Misfit extends No {
  constructor(message: string) {
    super(message);
    if (misfits.size >= 200) misfits.clear();
    misfits.add(message);
  }
}
/** An error's text, back from a plugin: one of those? */
export const isMisfit = (text: string) => misfits.has(text);

export const FAR = 100_000; // mm
export const num = (v: unknown, what: string, min = -FAR, max = FAR): number => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new No(`${what} must be a number from ${min} to ${max}.`);
  return v;
};
export const optional = <T>(v: unknown, f: (v: unknown) => T): T | undefined => (v === undefined || v === null ? undefined : f(v));
export const object = (v: unknown, what: string, keys: string[]): Args => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new No(`${what} must be an object.`);
  const odd = Object.keys(v).find((k) => !keys.includes(k));
  if (odd) throw new Misfit(`${what} has no setting “${odd.slice(0, 40)}”. It can have: ${keys.join(", ")}.`);
  return v as Args;
};
export const oneOf = <T extends string>(v: unknown, what: string, all: readonly T[]): T => {
  if (!all.includes(v as T)) throw new Misfit(`${what} must be ${all.join(", ")}.`);
  return v as T;
};
/** the longest side of a picture that goes to a plugin or comes from one, pixels */
export const MOST_SIDE = 2048;
