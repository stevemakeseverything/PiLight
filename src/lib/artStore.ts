// Imported art libraries, each in a file of its own (artlib-<id>.json) with a small list of them (artlib-index.json),
// so only the library being looked at is ever read. The user's own saved art stays in artlib.json.
import { invoke } from "@tauri-apps/api/core";
import type { ArtEntry } from "./artLibrary";

export interface ArtLib {
  id: string;
  name: string;
  count: number;
}

const INDEX = "artlib-index.json";
export const fileOf = (id: string) => `artlib-${id}.json`;

let index: ArtLib[] | null = null;
/** the library read last: going back to it costs nothing */
let last: { id: string; entries: ArtEntry[] } | null = null;

/** What's in a file, or undefined if there's none. A damaged one throws, so that nothing is ever saved over it. */
async function read<T>(name: string, list: string): Promise<T | undefined> {
  const raw = await invoke<string>("appdata_load", { name });
  if (!raw.trim()) return undefined;
  const v = JSON.parse(raw);
  if (!Array.isArray(v?.[list])) throw new Error(`${name} is damaged`);
  return v[list] as T;
}
const write = (name: string, v: object) => invoke("appdata_save", { name, json: JSON.stringify(v) });

export async function libraries(): Promise<ArtLib[]> {
  return (index ??= (await read<ArtLib[]>(INDEX, "libraries")) ?? []);
}

export async function libraryEntries(id: string): Promise<ArtEntry[]> {
  if (last?.id === id) return last.entries;
  const entries = (await read<ArtEntry[]>(fileOf(id), "entries")) ?? [];
  last = { id, entries };
  return entries;
}

async function storeIndex(libs: ArtLib[]) {
  await write(INDEX, { version: 1, libraries: libs });
  index = libs;
}

/** Write a library's designs, adding it to the list if it's new. */
export async function storeLibrary(lib: Omit<ArtLib, "count">, entries: ArtEntry[]) {
  await write(fileOf(lib.id), { version: 1, entries });
  last = { id: lib.id, entries };
  const libs = await libraries();
  const next = { ...lib, count: entries.length };
  await storeIndex(libs.some((l) => l.id === lib.id) ? libs.map((l) => (l.id === lib.id ? next : l)) : [...libs, next]);
}

export async function renameLibrary(id: string, name: string) {
  await storeIndex((await libraries()).map((l) => (l.id === id ? { ...l, name } : l)));
}

/** The whole list at once, when a settings file is put back. */
export async function setLibraries(libs: ArtLib[]) {
  await write(INDEX, { version: 1, libraries: libs });
  index = libs;
}

export async function removeLibrary(id: string) {
  await storeIndex((await libraries()).filter((l) => l.id !== id));
  if (last?.id === id) last = null;
  // off the list already: a file left behind does no harm
  await invoke("appdata_remove", { name: fileOf(id) }).catch(() => {});
}

export const newLibraryId = () => `lb${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** For tests, and after the files were changed by something else. */
export const forgetLibraries = () => { index = null; last = null; };
