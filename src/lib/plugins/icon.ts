// A plugin's icon: an SVG drawn inside PiLight's own window and menus, so nothing of the file is used as it is. It's
// read piece by piece and written again with only the plain shapes and settings listed here.
export interface PluginIcon { viewBox: string; body: string }

const SHAPES = ["g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon"];
const NUM = /^-?(\d+\.?\d*|\.\d+)$/;
const COLOR = /^(none|currentColor|#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6})$/;
const NUMBERS = /^[\d.,+\-\seE]{1,8000}$/;
const ATTRS: Record<string, RegExp> = {
  d: /^[MmLlHhVvCcSsQqTtAaZz\d.,+\-\seE]{1,8000}$/, points: NUMBERS, transform: /^(\s*(translate|rotate|scale)\([\d.,+\-\s]{1,80}\)\s*){1,4}$/,
  x: NUM, y: NUM, x1: NUM, y1: NUM, x2: NUM, y2: NUM, cx: NUM, cy: NUM, r: NUM, rx: NUM, ry: NUM, width: NUM, height: NUM,
  fill: COLOR, stroke: COLOR, "stroke-width": NUM, "stroke-dasharray": NUMBERS, opacity: NUM, "fill-opacity": NUM, "stroke-opacity": NUM,
  "stroke-linecap": /^(butt|round|square)$/, "stroke-linejoin": /^(miter|round|bevel)$/, "fill-rule": /^(nonzero|evenodd)$/, "clip-rule": /^(nonzero|evenodd)$/,
};
const TAG = /<(\/?)([a-zA-Z]+)((?:\s+[a-zA-Z_:][\w:.-]*\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))*)\s*(\/?)>/y;

/** The icon made safe, or why it can't be used. */
export function cleanIcon(svg: string): PluginIcon | string {
  if (svg.length > 20000) return "it's too big (20 KB at most).";
  const text = svg.replace(/^\uFEFF/, "").replace(/<\?xml[^<>]*\?>/, "").replace(/<!--[\s\S]*?-->/g, "").trim();
  const open: string[] = [];
  let at = 0, viewBox = "", body = "", ended = false;
  while (at < text.length) {
    const gap = /^\s+/.exec(text.slice(at));
    if (gap) { at += gap[0].length; continue; }
    TAG.lastIndex = at;
    const m = TAG.exec(text);
    if (!m || ended) return "only plain shapes can be read.";
    at = TAG.lastIndex;
    const [, close, tag, attrs, self] = m;
    if (close) {
      if (attrs || open.pop() !== tag) return "it isn't a proper SVG file.";
      if (tag === "svg") ended = true;
      else body += `</${tag}>`;
      continue;
    }
    if (open.length ? !SHAPES.includes(tag) : tag !== "svg") return `it can't have <${tag}> in it: only plain shapes (${SHAPES.join(", ")}).`;
    let kept = "";
    for (const a of attrs.matchAll(/([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const v = (a[2] ?? a[3]).trim();
      if (tag === "svg" && a[1] === "viewBox") viewBox = /^-?[\d.]+([\s,]+-?[\d.]+){3}$/.test(v) ? v : "";
      if (tag === "svg" && /^(width|height|x|y)$/.test(a[1])) continue;
      if (Object.prototype.hasOwnProperty.call(ATTRS, a[1]) && ATTRS[a[1]].test(v)) kept += ` ${a[1]}="${v}"`;
    }
    // the outer svg's own settings (fill="none" stroke="currentColor"…) hold for what's in it
    body += tag === "svg" ? `<g${kept}>` : `<${tag}${kept}${self ? "/" : ""}>`;
    if (!self) open.push(tag);
    if (open.length > 20) return "it's nested too deep.";
  }
  if (!ended) return "it isn't a proper SVG file.";
  if (!viewBox) return "it has no viewBox.";
  return { viewBox, body: `${body}</g>` };
}

/** The icon as a whole SVG file, for the native menus. */
export const iconFile = (i: PluginIcon) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${i.viewBox}">${i.body}</svg>`;
