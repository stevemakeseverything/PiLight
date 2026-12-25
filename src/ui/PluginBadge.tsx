// The edit badge of something a plugin made, where text and shapes have theirs: it opens the plugin's window with the
// values it was made with (the user, 2026-12-25). Only for a plugin that asked for it, and while that's installed and on.
import { itemBox } from "../lib/geom";
import { t } from "../lib/i18n";
import { editMade, editorOf, usePlugins } from "../lib/plugins/host";
import { useStore } from "../lib/store";
import { PencilIcon } from "./ShapeBadge";

export function PluginBadge({ view }: { view: { scale: number; ox: number; oy: number } }) {
  const tool = useStore((s) => s.tool);
  const it = useStore((s) => (s.selection.length === 1 ? s.doc.items.find((i) => i.id === s.selection[0]) : undefined));
  const e = editorOf(usePlugins(), it);
  if (tool !== "select" || !it || !e) return null;
  const b = itemBox(it);
  if (![b.minX, b.minY, b.maxX, b.maxY].every(isFinite)) return null;
  return (
    <button
      className="text-badge shape-badge"
      style={{ left: b.maxX * view.scale + view.ox + 8, top: b.minY * view.scale + view.oy - 26 }}
      title={t("Edit in {name}…", { name: e.p.manifest.name })}
      onPointerDown={(x) => x.stopPropagation()}
      onClick={() => editMade(it.id)}
    >
      <PencilIcon />
    </button>
  );
}
