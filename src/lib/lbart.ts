// Read a LightBurn art library (.lbart). The format is binary: a header, then for each design a PNG
// thumbnail and zlib-packed LightBurnShapes XML, then a directory of names. Worked out from files
// LightBurn saved; nothing else.
import { t } from "./i18n";
import { inflateRaw } from "./inflate";

export interface LbartItem {
  name: string;
  xml: string;
  /** LightBurn's preview (a PNG), and the XML as it's packed in the file: what the art library keeps */
  png: Uint8Array;
  packed: Uint8Array;
}

const u32 = (b: Uint8Array, o: number) => {
  if (o + 4 > b.length) throw new Error(t("That doesn't look like a LightBurn art library (.lbart)."));
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
};

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Byte after a PNG that starts at `off`. */
function pngEnd(b: Uint8Array, off: number): number {
  if (off + 8 > b.length || PNG.some((v, i) => b[off + i] !== v)) throw new Error(t("That doesn't look like a LightBurn art library (.lbart)."));
  let p = off + 8;
  while (p + 12 <= b.length) {
    const n = u32(b, p);
    const iend = b[p + 4] === 0x49 && b[p + 5] === 0x45 && b[p + 6] === 0x4e && b[p + 7] === 0x44;
    p += 12 + n;
    if (p > b.length) break;
    if (iend) return p;
  }
  throw new Error(t("That doesn't look like a LightBurn art library (.lbart)."));
}

function utf16be(b: Uint8Array, off: number, len: number): string {
  let s = "";
  for (let i = 0; i + 1 < len; i += 2) {
    const c = (b[off + i] << 8) | b[off + i + 1];
    if (!c) break;
    s += String.fromCharCode(c);
  }
  return s;
}

/** zlib (RFC 1950): 2-byte header, raw deflate, 4-byte checksum. */
async function inflateZlib(data: Uint8Array, most: number): Promise<Uint8Array> {
  if (data.length < 6) throw new Error(t("That doesn't look like a LightBurn art library (.lbart)."));
  const raw = data.subarray(2, data.length - 4);
  if (typeof DecompressionStream === "undefined") {
    const out = inflateRaw(raw, most);
    if (!out) throw new Error(t("it unpacks to too much"));
    return out;
  }
  const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const buf = new Uint8Array(await new Response(stream).arrayBuffer());
  if (buf.length > most) throw new Error(t("it unpacks to too much"));
  return buf;
}

/** A design's XML from how the file packs it (`LbartItem.packed`). */
export const unpackLbart = async (packed: Uint8Array) => new TextDecoder().decode(await inflateZlib(packed, 1 << 30));

/**
 * Designs in a .lbart file. Each item's XML is a LightBurnShapes document that `parseLbrn` can read.
 * Throws with a readable message if the file isn't one.
 */
export async function parseLbart(bytes: Uint8Array): Promise<LbartItem[]> {
  if (bytes.length < 8) throw new Error(t("That doesn't look like a LightBurn art library (.lbart)."));
  const dirOff = u32(bytes, 0), count = u32(bytes, 4);
  // a library with nothing in it: only its header
  if (!count && dirOff === 8 && bytes.length === 8) return [];
  if (!count || count > 10_000 || dirOff < 8 || dirOff > bytes.length) throw new Error(t("That doesn't look like a LightBurn art library (.lbart)."));
  const rec = (bytes.length - dirOff) / count;
  if (!Number.isInteger(rec) || rec < 136) throw new Error(t("That doesn't look like a LightBurn art library (.lbart)."));
  const nameLen = rec - 32;
  const out: LbartItem[] = [];
  const text = new TextDecoder();
  for (let i = 0; i < count; i++) {
    const at = dirOff + i * rec;
    const name = utf16be(bytes, at, nameLen).trim() || `Art ${i + 1}`;
    const pngOff = u32(bytes, at + nameLen), pngSize = u32(bytes, at + nameLen + 4), pngStop = u32(bytes, at + nameLen + 8), blob = u32(bytes, at + nameLen + 12);
    if (pngOff + pngSize !== pngStop || pngStop + blob > dirOff || blob < 5) throw new Error(t("That doesn't look like a LightBurn art library (.lbart)."));
    if (pngEnd(bytes, pngOff) !== pngStop) throw new Error(t("That doesn't look like a LightBurn art library (.lbart)."));
    const xmlSize = u32(bytes, pngStop);
    const packed = bytes.subarray(pngStop + 4, pngStop + blob);
    const rawXml = await inflateZlib(packed, Math.max(xmlSize, 1) + 1024);
    if (xmlSize && rawXml.length !== xmlSize) throw new Error(t("That doesn't look like a LightBurn art library (.lbart)."));
    const xml = text.decode(rawXml);
    if (!/<LightBurnShapes\b/i.test(xml)) throw new Error(t("That doesn't look like a LightBurn art library (.lbart)."));
    out.push({ name, xml, png: bytes.subarray(pngOff, pngStop), packed });
  }
  return out;
}
