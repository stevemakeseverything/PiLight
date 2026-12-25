// Checks shared by everything that reads what a plugin sends.
export type Args = Record<string, unknown>;

/** Text to show: one line, no invisible or direction-changing characters */
export const plain = (v: unknown, most: number) => (typeof v === "string" ? v.replace(/[\p{C}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, most) : "");

/** Something the plugin did wrong: the message goes back to it. For its author, so in English like the API. */
export class No extends Error {}

export const FAR = 100_000; // mm
export const num = (v: unknown, what: string, min = -FAR, max = FAR): number => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new No(`${what} must be a number from ${min} to ${max}.`);
  return v;
};
export const optional = <T>(v: unknown, f: (v: unknown) => T): T | undefined => (v === undefined || v === null ? undefined : f(v));
export const object = (v: unknown, what: string, keys: string[]): Args => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new No(`${what} must be an object.`);
  const odd = Object.keys(v).find((k) => !keys.includes(k));
  if (odd) throw new No(`${what} has no setting “${odd.slice(0, 40)}”. It can have: ${keys.join(", ")}.`);
  return v as Args;
};
export const oneOf = <T extends string>(v: unknown, what: string, all: readonly T[]): T => {
  if (!all.includes(v as T)) throw new No(`${what} must be ${all.join(", ")}.`);
  return v as T;
};
