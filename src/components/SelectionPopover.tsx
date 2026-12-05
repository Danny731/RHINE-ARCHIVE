import { Copy, MessageSquarePlus } from "lucide-react";
import { HIGHLIGHT_COLORS, type HighlightColor } from "../model";

const colorLabels: Record<HighlightColor, string> = {
  yellow: "黄色高亮",
  green: "绿色高亮",
  blue: "蓝色高亮",
  red: "红色高亮",
};

export default function SelectionPopover({
  x,
  y,
  onHighlight,
  onCopy,
}: {
  x: number;
  y: number;
  onHighlight: (color: HighlightColor, openNotes?: boolean) => void;
  onCopy: () => void;
}) {
  return (
    <div
      className="selection-popover"
      role="toolbar"
      aria-label="文字选区操作"
      style={{ left: `${x}px`, top: `${y}px` }}
    >
      {HIGHLIGHT_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          className={`selection-color color-${color}`}
          aria-label={colorLabels[color]}
          title={colorLabels[color]}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onHighlight(color, false)}
        />
      ))}
      <span className="selection-divider" aria-hidden="true" />
      <button
        type="button"
        className="selection-action"
        title="高亮并添加笔记"
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => onHighlight("yellow", true)}
      >
        <MessageSquarePlus size={13} />
        加笔记
      </button>
      <button
        type="button"
        className="selection-action"
        title="复制选中文字"
        onPointerDown={(e) => e.preventDefault()}
        onClick={onCopy}
      >
        <Copy size={13} />
        复制
      </button>
    </div>
  );
}
