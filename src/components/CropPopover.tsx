import { useEffect, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { MarginCrop } from "../model";
import {
  detectPdfMargins,
  isCropped,
  normalizeMarginCrop,
} from "../margin-crop";

const EDGE_LABELS: { key: keyof MarginCrop; label: string }[] = [
  { key: "top", label: "上边距" },
  { key: "right", label: "右边距" },
  { key: "bottom", label: "下边距" },
  { key: "left", label: "左边距" },
];

export default function CropPopover({
  pdf,
  currentPage,
  rotation,
  crop,
  onChange,
  onClose,
}: {
  pdf: PDFDocumentProxy;
  currentPage: number;
  rotation: number;
  crop?: MarginCrop;
  onChange: (next?: MarginCrop) => void;
  onClose: () => void;
}) {
  const [detecting, setDetecting] = useState(false);
  const [hint, setHint] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const current: MarginCrop = crop ?? { top: 0, right: 0, bottom: 0, left: 0 };

  async function autoDetect() {
    setDetecting(true);
    setHint("");
    try {
      const detected = await detectPdfMargins(pdf, currentPage, rotation);
      if (detected) {
        onChange(detected);
      } else {
        setHint("当前页面未检测到可裁切的明显白边");
      }
    } catch {
      setHint("自动检测失败，请手动微调滑块");
    } finally {
      setDetecting(false);
    }
  }

  function updateEdge(edge: keyof MarginCrop, pct: number) {
    setHint("");
    onChange(normalizeMarginCrop({ ...current, [edge]: pct / 100 }));
  }

  return (
    <div
      className="crop-popover"
      role="dialog"
      aria-label="裁切白边设置"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="crop-popover-head">
        <strong>虚拟白边裁切</strong>
        <span>不改动原 PDF 文件</span>
      </div>
      <div className="crop-popover-actions">
        <button
          type="button"
          className="ghost-button"
          disabled={detecting}
          onClick={() => void autoDetect()}
        >
          {detecting ? "正在采样页面…" : "自动检测白边"}
        </button>
        <button
          type="button"
          className="ghost-button"
          disabled={!isCropped(crop)}
          onClick={() => {
            setHint("");
            onChange(undefined);
          }}
        >
          重置
        </button>
      </div>
      {hint && <p className="crop-popover-hint">{hint}</p>}
      <div className="crop-sliders">
        {EDGE_LABELS.map(({ key, label }) => {
          const pct = Math.round(current[key] * 100);
          return (
            <label key={key} className="crop-slider-row">
              <span>{label}</span>
              <input
                type="range"
                min={0}
                max={35}
                step={1}
                value={pct}
                aria-label={label}
                onChange={(e) => updateEdge(key, Number(e.target.value))}
              />
              <em>{pct}%</em>
            </label>
          );
        })}
      </div>
    </div>
  );
}
