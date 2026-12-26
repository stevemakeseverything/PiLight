// The picture beside a plugin window's fields: its pixels, its shapes over them, and the brush the user paints with
// (a "brush" field). What's see-through shows as a checkerboard.
import { useEffect, useRef, useState } from "react";
import { withStroke, type Pixels, type Preview, type Stroke } from "../lib/plugins/form";
import { t } from "../lib/i18n";
import { Pic } from "./PluginFields";

export interface Brush { kind: string; size: number }
interface Painting { brush: Brush; kinds: string[]; strokes: Stroke[]; change: (s: Stroke[]) => void }

const line = (p: number[]) => (p.length === 2 ? `M${p[0]} ${p[1]}h0.01` : p.reduce((d, v, i) => d + (i % 2 ? ` ${v}` : `${i ? "L" : "M"}${v}`), ""));

/** The pixels, on a checkerboard: a fixed pair of grays, as it has to show beside dark and light pictures in any theme */
function paint(c: HTMLCanvasElement, { width, height, pixels }: Pixels) {
  const over = document.createElement("canvas"), tile = document.createElement("canvas"), n = Math.max(2, Math.round(Math.max(width, height) / 50)), g = c.getContext("2d")!, k = tile.getContext("2d")!;
  over.width = width; over.height = height; tile.width = tile.height = 2 * n;
  over.getContext("2d")!.putImageData(new ImageData(pixels, width, height), 0, 0);
  k.fillStyle = "#f2f2f2"; k.fillRect(0, 0, 2 * n, 2 * n);
  k.fillStyle = "#d4d4d4"; k.fillRect(0, 0, n, n); k.fillRect(n, n, n, n);
  g.fillStyle = g.createPattern(tile, "repeat")!;
  g.fillRect(0, 0, width, height);
  g.drawImage(over, 0, 0);
}

export function PluginPicture({ p, painting }: { p: Preview | null; painting: Painting | null }) {
  const canvas = useRef<HTMLCanvasElement>(null), svg = useRef<SVGSVGElement>(null);
  const [at, setAt] = useState<[number, number] | null>(null);
  const [stroke, setStroke] = useState<number[] | null>(null);
  const down = useRef<number[] | null>(null), image = p?.image;
  useEffect(() => {
    if (image && canvas.current) paint(canvas.current, image);
    setStroke((s) => (s && !down.current ? null : s)); // the plugin has drawn it now
  }, [image]);
  if (!p) return <div className="plugin-form-wait muted-text"><span className="spinner" /> {t("Working…")}</div>;
  if (!image) return p.picture && <Pic p={p.picture} />;

  const { width, height } = image, { brush, kinds, strokes, change } = painting ?? {};
  const where = (e: React.PointerEvent): [number, number] => {
    const m = svg.current!.getScreenCTM()!.inverse(), q = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
    return [+q.x.toFixed(1), +q.y.toFixed(1)];
  };
  const end = () => {
    const points = down.current;
    down.current = null;
    if (points && brush) change!(withStroke(strokes!, { ...brush, points }));
  };
  const look = kinds?.indexOf(brush!.kind) ? "take" : "keep";
  return (
    <div className="plugin-form-image">
      <canvas ref={canvas} width={width} height={height} />
      <svg ref={svg} viewBox={`0 0 ${width} ${height}`} className={brush ? "paint" : undefined} aria-hidden
        onPointerDown={brush && ((e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); setStroke((down.current = [...where(e)])); })}
        onPointerMove={brush && ((e) => {
          const q = where(e), d = down.current;
          setAt(q);
          // a point each time the mouse has gone a little way, whatever the brush
          if (d && Math.hypot(q[0] - d[d.length - 2], q[1] - d[d.length - 1]) > Math.max(1, brush.size / 12)) setStroke((down.current = [...d, ...q]));
        })}
        onPointerUp={end} onPointerCancel={end} onPointerLeave={() => setAt(null)}>
        {p.picture?.shapes.map((s, i) => <path key={i} d={s.d} className={s.look} />)}
        {stroke && brush && <path d={line(stroke)} className={`stroke ${look}`} style={{ strokeWidth: brush.size }} />}
        {at && brush && <circle cx={at[0]} cy={at[1]} r={brush.size / 2} className={look} />}
      </svg>
    </div>
  );
}
