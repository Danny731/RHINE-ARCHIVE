import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { PdfRect } from "./model";
import { renderScheduler } from "./render-scheduler";

const snippetCache = new WeakMap<PDFDocumentProxy, Map<string, string>>();

function cacheFor(pdf: PDFDocumentProxy): Map<string, string> {
  let map = snippetCache.get(pdf);
  if (!map) {
    map = new Map();
    snippetCache.set(pdf, map);
  }
  return map;
}

export function areaCacheKey(
  page: number,
  rect: PdfRect,
  rotation = 0,
): string {
  return `${page}:${rotation}:${rect.map((n) => n.toFixed(2)).join(",")}`;
}

export function cachedAreaDataUrl(
  pdf: PDFDocumentProxy,
  page: number,
  rect: PdfRect,
  rotation = 0,
): string | null {
  return cacheFor(pdf).get(areaCacheKey(page, rect, rotation)) ?? null;
}

export async function renderAreaDataUrl(
  pdf: PDFDocumentProxy,
  page: number,
  rect: PdfRect,
  options?: {
    rotation?: number;
    maxWidth?: number;
    maxHeight?: number;
    priority?: number;
    signal?: AbortSignal;
  },
): Promise<string | null> {
  const rotation = options?.rotation ?? 0;
  const maxWidth = options?.maxWidth ?? 440;
  const maxHeight = options?.maxHeight ?? 240;
  const priority = options?.priority ?? 2;
  const isDefaultSize = maxWidth === 440 && maxHeight === 240;
  const key = areaCacheKey(page, rect, rotation);
  if (isDefaultSize) {
    const cached = cacheFor(pdf).get(key);
    if (cached) return cached;
  }

  const controller = options?.signal ? null : new AbortController();
  const signal = options?.signal ?? controller!.signal;
  if (signal.aborted) return null;

  let task: RenderTask | undefined;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 0;

  try {
    return await renderScheduler.run(
      async () => {
        if (signal.aborted) return null;
        const pdfPage = await pdf.getPage(page);
        if (signal.aborted) return null;
        const pageRotation = (pdfPage.rotate + rotation) % 360;
        const base = pdfPage.getViewport({
          scale: 1,
          rotation: pageRotation,
        });
        const [x1, y1] = base.convertToViewportPoint(rect[0], rect[1]);
        const [x2, y2] = base.convertToViewportPoint(rect[2], rect[3]);
        const left = Math.max(0, Math.min(x1, x2));
        const top = Math.max(0, Math.min(y1, y2));
        const right = Math.min(base.width, Math.max(x1, x2));
        const bottom = Math.min(base.height, Math.max(y1, y2));
        const boxW = Math.max(1, right - left);
        const boxH = Math.max(1, bottom - top);
        const scale = Math.max(
          0.25,
          Math.min(2, maxWidth / boxW, maxHeight / boxH),
        );
        canvas.width = Math.max(1, Math.ceil(boxW * scale));
        canvas.height = Math.max(1, Math.ceil(boxH * scale));
        const viewport = pdfPage.getViewport({
          scale,
          rotation: pageRotation,
          offsetX: -left * scale,
          offsetY: -top * scale,
        });
        task = pdfPage.render({
          canvas,
          viewport,
          background: "rgb(255,255,255)",
        });
        const onAbort = () => task?.cancel();
        signal.addEventListener("abort", onAbort, { once: true });
        try {
          await task.promise;
        } finally {
          signal.removeEventListener("abort", onAbort);
        }
        if (signal.aborted) return null;
        const url = canvas.toDataURL("image/png");
        if (isDefaultSize) cacheFor(pdf).set(key, url);
        return url;
      },
      signal,
      priority,
    );
  } catch {
    return null;
  } finally {
    task?.cancel();
    canvas.width = 0;
    canvas.height = 0;
  }
}
