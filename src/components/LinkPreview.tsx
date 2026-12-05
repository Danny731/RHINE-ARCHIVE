import { useEffect, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { Columns2 } from "lucide-react";
import { renderScheduler } from "../render-scheduler";
import { primaryKey } from "../platform";

const previewCache = new WeakMap<PDFDocumentProxy, Map<string, string>>();
const PREVIEW_WIDTH = 264;
const PREVIEW_HEIGHT = 148;

function cacheFor(pdf: PDFDocumentProxy): Map<string, string> {
  let map = previewCache.get(pdf);
  if (!map) {
    map = new Map();
    previewCache.set(pdf, map);
  }
  return map;
}

export default function LinkPreview({
  pdf,
  targetPage,
  offset,
  anchor,
  containerWidth,
  containerHeight,
  onJump,
  onSplitJump,
  onPointerEnter,
  onPointerLeave,
}: {
  pdf: PDFDocumentProxy;
  targetPage: number;
  offset: number | null;
  anchor: { x: number; y: number };
  containerWidth: number;
  containerHeight: number;
  onJump: () => void;
  onSplitJump?: () => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}) {
  const key = `${targetPage}:${offset === null ? "top" : offset.toFixed(3)}`;
  const [src, setSrc] = useState<string | null>(
    () => cacheFor(pdf).get(key) || null,
  );

  useEffect(() => {
    setSrc(cacheFor(pdf).get(key) || null);
  }, [pdf, key]);

  useEffect(() => {
    if (src) return;
    const cached = cacheFor(pdf).get(key);
    if (cached) {
      setSrc(cached);
      return;
    }
    const controller = new AbortController();
    let task: RenderTask | undefined;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 0;

    void renderScheduler
      .run(
        async () => {
          if (controller.signal.aborted) return;
          const pdfPage = await pdf.getPage(targetPage);
          if (controller.signal.aborted) return;
          const base = pdfPage.getViewport({ scale: 1 });
          const scale = PREVIEW_WIDTH / Math.max(1, base.width);
          const fullH = Math.max(1, base.height * scale);
          const cropH = Math.min(PREVIEW_HEIGHT, Math.ceil(fullH));
          const targetY = (offset ?? 0) * fullH;
          const cropTop = Math.max(
            0,
            Math.min(Math.max(0, fullH - cropH), targetY - 28),
          );
          canvas.width = PREVIEW_WIDTH;
          canvas.height = cropH;
          const viewport = pdfPage.getViewport({
            scale,
            offsetY: -cropTop,
          });
          task = pdfPage.render({
            canvas,
            viewport,
            background: "rgb(255,255,255)",
          });
          await task.promise;
          if (controller.signal.aborted) return;
          const url = canvas.toDataURL("image/png");
          cacheFor(pdf).set(key, url);
          setSrc(url);
        },
        controller.signal,
        2,
      )
      .catch(() => {})
      .finally(() => {
        // Never call pdfPage.cleanup() here: a reader pane may be rendering the same page.
        canvas.width = 0;
        canvas.height = 0;
      });

    return () => {
      controller.abort();
      task?.cancel();
    };
  }, [pdf, targetPage, offset, key, src]);

  const cardWidth = 280;
  const cardHeight = 200;
  const left = Math.max(8, Math.min(containerWidth - cardWidth - 8, anchor.x - cardWidth / 2));
  const top =
    anchor.y >= cardHeight + 12
      ? anchor.y - cardHeight - 6
      : Math.min(Math.max(8, containerHeight - cardHeight - 8), anchor.y + 18);

  return (
    <div
      className="link-preview"
      style={{ left, top }}
      role="dialog"
      aria-label={`第 ${targetPage} 页引用预览`}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="link-preview-head">
        <span>第 {targetPage} 页</span>
        <div className="link-preview-actions">
          <button type="button" onClick={onJump}>
            跳转
          </button>
          {onSplitJump && (
            <button
              type="button"
              title={`${primaryKey} + 点击可分屏打开`}
              onClick={onSplitJump}
            >
              <Columns2 size={12} />
              分屏打开
            </button>
          )}
        </div>
      </div>
      <div className="link-preview-shot">
        {src ? (
          <img src={src} alt={`第 ${targetPage} 页预览`} />
        ) : (
          <span className="link-preview-loading">正在生成页面预览…</span>
        )}
      </div>
    </div>
  );
}
