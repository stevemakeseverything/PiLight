// What a plugin may send to a device on the local network (the permission network.local): the request is checked here,
// and where it goes in src-tauri/src/plugin_net.rs, which also sends it. The user allows each device (host.ts).
import { No, num, object, oneOf, optional } from "./check";

export interface NetRequest { url: string; method: string; headers: [string, string][]; body: string | null; timeout: number }

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
/** the ones that say where a request goes or how long it is */
const OURS = /^(host|content-length|transfer-encoding|connection|upgrade|te|trailer|expect|proxy-.*)$/i;
export const MOST_BODY = 200_000;

/** `pilight.network.request(address, { method, headers, body, timeout })`; `timeout` in seconds */
export function readRequest(url: unknown, options: unknown): NetRequest {
  if (typeof url !== "string" || !url || url.length > 4000 || /[^\x21-\x7e]/.test(url)) throw new No("Give the address as text, such as \"http://192.168.1.50/on\", without spaces.");
  const o = object(options ?? {}, "The settings", ["method", "headers", "body", "timeout"]);
  const method = optional(o.method, (v) => oneOf(v, "method", METHODS)) ?? "GET";
  if (o.headers != null && (typeof o.headers !== "object" || Array.isArray(o.headers))) throw new No("headers must be an object.");
  const headers = Object.entries(o.headers ?? {}).map(([k, v]): [string, string] => {
    if (!/^[A-Za-z0-9-]{1,60}$/.test(k) || OURS.test(k)) throw new No(`The header ${k.replace(/[^\x21-\x7e]/g, "?").slice(0, 40)} can't be set.`);
    if (typeof v !== "string" || v.length > 4000 || /[^\x20-\x7e]/.test(v)) throw new No(`The header ${k} must be one line of plain text.`);
    return [k, v];
  });
  if (headers.length > 20) throw new No("A request can have 20 headers at most.");
  if (o.body != null && typeof o.body !== "string") throw new No("body must be text. For JSON, use JSON.stringify.");
  if (o.body != null && method === "GET") throw new No("A GET request can't have a body.");
  if (typeof o.body === "string" && o.body.length > MOST_BODY) throw new No(`body can have ${MOST_BODY} characters at most.`);
  return { url, method, headers, body: (o.body as string | undefined) ?? null, timeout: Math.round((optional(o.timeout, (v) => num(v, "timeout", 0.1, 30)) ?? 10) * 1000) };
}
/** The devices the user allowed, from the plugins' file */
export const readDevices = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && /^[\w.\-[\]:]{1,300}$/.test(x)))].slice(0, 100) : []);
