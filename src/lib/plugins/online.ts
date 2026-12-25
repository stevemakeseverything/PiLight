// PiLight's list of plugins (the Plugins window ▸ Browse), after plugin_key.rs has checked its signature: what's in it, and
// which plugins PiLight has turned off.
import { newer } from "../pidev/load";
import { cleanIcon, type PluginIcon } from "./icon";
import { PERMISSIONS, type Permission } from "./manifest";

export interface Listed {
  id: string;
  name: string;
  version: string;
  api: number;
  publisher: string;
  description: string;
  permissions: Permission[];
  icon: PluginIcon | null;
  size: number;
}
/** A plugin PiLight has turned off: up to and with a version, or every one */
export interface Block { id: string; upTo: string | null; why: string }
/** `number` goes up with each list, so an older one can't bring a blocked plugin back */
export interface PluginList { number: number; plugins: Listed[]; blocked: Block[] }

/* eslint-disable @typescript-eslint/no-explicit-any */
const text = (v: any, most: number) => (typeof v === "string" ? v.slice(0, most) : "");
export function readBlocked(v: unknown): Block[] {
  return (Array.isArray(v) ? v : []).filter((b) => typeof b?.id === "string").map((b) => ({ id: b.id, upTo: typeof b.upTo === "string" ? b.upTo : null, why: text(b.why, 200) }));
}
export function readList(v: any): PluginList {
  return {
    number: Number(v?.number) || 0,
    blocked: readBlocked(v?.blocked),
    plugins: (Array.isArray(v?.plugins) ? v.plugins : []).filter((p: any) => typeof p?.id === "string" && typeof p.version === "string").map((p: any): Listed => {
      const icon = typeof p.icon === "string" ? cleanIcon(p.icon) : null;
      return {
        id: p.id, name: text(p.name, 40), version: p.version, api: Number(p.api) || 0, publisher: text(p.publisher, 60), description: text(p.description, 300), size: Number(p.size) || 0,
        permissions: (Array.isArray(p.permissions) ? p.permissions : []).filter((x: any) => Object.prototype.hasOwnProperty.call(PERMISSIONS, x)), icon: typeof icon === "string" ? null : icon,
      };
    }),
  };
}

/** Why PiLight has turned this version off, or null */
export function blockOf(blocked: Block[], id: string, version: string): Block | null {
  return blocked.find((b) => b.id === id && (b.upTo === null || newer(version, b.upTo) <= 0)) ?? null;
}
/** The listed plugin that's newer than the one the user has */
export const updateFor = (list: PluginList | null, id: string, version: string): Listed | null => list?.plugins.find((p) => p.id === id && newer(p.version, version) > 0) ?? null;
