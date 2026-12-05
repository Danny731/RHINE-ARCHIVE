import type { PDFDocumentProxy } from "pdfjs-dist";
import type { MarginCrop } from "./model";
import { renderScheduler } from "./render-scheduler";

const MAX_EDGE = 0.35;
const MAX_PAIR = 0.6;
const MIN_CROP_EPS = 0.002;
const SAMPLE_MAX_DIM = 320;

function clampEdge(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(0, Math.min(MAX_EDGE, value)) * 1000) / 1000;
}

function clampPair(a: number, b: number): [number, number] {
  if (a + b <= MAX_PAIR) return [a, b];
  const scale = MAX_PAIR / (a + b);
  return [
    Math.floor(a * scale * 1000) / 1000,
    Math.floor(b * scale * 1000) / 1000,
  ];
}

export function isCropped(crop?: MarginCrop | null): boolean {
  if (!crop) return false;
  return (
    crop.top > MIN_CROP_EPS ||
    crop.right > MIN_CROP_EPS ||
    crop.bottom > MIN_CROP_EPS ||
    crop.left > MIN_CROP_EPS
  );
}

export function normalizeMarginCrop(
  crop?: Partial<MarginCrop> | null,
): MarginCrop | undefined {
  if (!crop) return undefined;
  const [left, right] = clampPair(
    clampEdge(crop.left ?? 0),
    clampEdge(crop.right ?? 0),
  );
  const [top, bottom] = clampPair(
    clampEdge(crop.top ?? 0),
    clampEdge(crop.bottom ?? 0),
  );
  const normalized: MarginCrop = { top, right, bottom, left };
  return isCropped(normalized) ? normalized : undefined;
}

export function detectContentBox(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  threshold = 246,
  pad = 0.015,
): MarginCrop | null {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return null;
  }
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const idx = rowOffset + x * 4;
      const a = data[idx + 3];
      if (a === 0) continue;
      if (
        data[idx] < threshold ||
        data[idx + 1] < threshold ||
        data[idx + 2] < threshold
      ) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  const [left, right] = clampPair(
    clampEdge(minX / width - pad),
    clampEdge((width - 1 - maxX) / width - pad),
  );
  const [top, bottom] = clampPair(
    clampEdge(minY / height - pad),
    clampEdge((height - 1 - maxY) / height - pad),
  );
  return { top, right, bottom, left };
}

function samplePagesForDetection(total: number, currentPage: number): number[] {
  const candidates = [
    currentPage,
    1,
    Math.max(1, Math.round(total * 0.25)),
    Math.max(1, Math.round(total * 0.5)),
    Math.max(1, Math.round(total * 0.75)),
  ];
  const unique: number[] = [];
  for (const p of candidates) {
    const clamped = Math.max(1, Math.min(total, Math.round(p)));
    if (!unique.includes(clamped)) unique.push(clamped);
    if (unique.length >= 5) break;
  }
  return unique;
}

export async function detectPdfMargins(
  pdf: PDFDocumentProxy,
  currentPage: number,
  rotation = 0,
  signal?: AbortSignal,
): Promise<MarginCrop | undefined> {
  const controller = signal ? null : new AbortController();
  const activeSignal = signal ?? controller!.signal;
  const pages = samplePagesForDetection(pdf.numPages, currentPage);
  let merged: MarginCrop | null = null;

  for (const pageNum of pages) {
    if (activeSignal.aborted) break;
    const detected = await renderScheduler.run(
      async () => {
        const pdfPage = await pdf.getPage(pageNum);
        const base = pdfPage.getViewport({ scale: 1, rotation });
        const maxSide = Math.max(base.width, base.height, 1);
        const scale = Math.min(1, SAMPLE_MAX_DIM / maxSide);
        const viewport = pdfPage.getViewport({ scale, rotation });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return null;
        try {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          const task = pdfPage.render({
            canvasContext: ctx,
            canvas,
            viewport,
          });
          const onAbort = () => task.cancel();
          activeSignal.addEventListener("abort", onAbort, { once: true });
          try {
            await task.promise;
          } finally {
            activeSignal.removeEventListener("abort", onAbort);
          }
          if (activeSignal.aborted) return null;
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          return detectContentBox(img.data, canvas.width, canvas.height);
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      },
      activeSignal,
      2,
    );
    if (!detected) continue;
    if (!merged) {
      merged = detected;
    } else {
      merged = {
        top: Math.min(merged.top, detected.top),
        right: Math.min(merged.right, detected.right),
        bottom: Math.min(merged.bottom, detected.bottom),
        left: Math.min(merged.left, detected.left),
      };
    }
  }

  return normalizeMarginCrop(merged);
}
