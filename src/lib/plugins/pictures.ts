// Pictures of the design for plugins: a copy of one at a size they can work with, and what they make of it put back
// (gate.ts checks both). Browser drawing, kept apart so the tests can stand in for it.
import { api } from "../api";
import { cacheImage, imageCache } from "../actions/importing";
import { No } from "./check";
import type { ImageItem } from "../types";

/** A result with a picture's pixels beside it: they go to the plugin as they are, not as JSON */
export class WithPixels { constructor(readonly value: Record<string, unknown>, readonly pixels: ArrayBuffer) {} }

/** the longest side of a picture that goes in or comes out, pixels */
export const MOST_SIDE = 2048;

export interface NewPicture { width: number; height: number; /** four bytes a pixel, or with `cut` one: how much of the old picture stays */ bytes: Uint8Array; cut: boolean }

async function loaded(it: ImageItem): Promise<HTMLImageElement> {
  const el = imageCache.get(it.imageId)?.el;
  if (el && !(el.complete && el.naturalWidth)) await el.decode().catch(() => {});
  if (!el?.naturalWidth) throw new No(`The picture ${it.name} can't be read.`);
  return el;
}
function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.imageSmoothingQuality = "high";
  return { c, g };
}

export const pictures = {
  /** The picture with its longer side at most `size` pixels, as it was imported */
  async read(it: ImageItem, size: number) {
    const el = await loaded(it), fullWidth = el.naturalWidth, fullHeight = el.naturalHeight, k = Math.min(1, size / Math.max(fullWidth, fullHeight));
    const width = Math.max(1, Math.round(fullWidth * k)), height = Math.max(1, Math.round(fullHeight * k)), { g } = canvas(width, height);
    g.drawImage(el, 0, 0, width, height);
    return { width, height, fullWidth, fullHeight, pixels: g.getImageData(0, 0, width, height).data.buffer as ArrayBuffer };
  },
  /** Make the new picture and load it; gives its id. The old one stays, for Undo. */
  async write(it: ImageItem, p: NewPicture): Promise<string> {
    let done: HTMLCanvasElement;
    const small = canvas(p.width, p.height), data = small.g.createImageData(p.width, p.height);
    if (p.cut) for (let i = 0; i < p.bytes.length; i++) data.data[i * 4 + 3] = p.bytes[i];
    else data.data.set(p.bytes);
    small.g.putImageData(data, 0, 0);
    if (p.cut) {
      // the full picture, with the plugin's smaller copy only saying what stays
      const el = await loaded(it), { c, g } = canvas(el.naturalWidth, el.naturalHeight);
      g.drawImage(el, 0, 0);
      g.globalCompositeOperation = "destination-in";
      g.drawImage(small.c, 0, 0, c.width, c.height);
      // see-through counts as white, which a negative picture burns: there, what's cut away is black
      if (it.invert) { g.globalCompositeOperation = "destination-over"; g.fillStyle = "#000"; g.fillRect(0, 0, c.width, c.height); }
      done = c;
    } else done = small.c;
    const url = done.toDataURL("image/png");
    if (!url.startsWith("data:image/png")) throw new No("The picture is too big to change.");
    const info = await api.importImage(url.slice(url.indexOf(",") + 1));
    await cacheImage(info.id, url);
    return info.id;
  },
};
