import { invoke } from "@tauri-apps/api/core";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { renderScheduler } from "./render-scheduler";
import { desktop } from "./storage";
import type { TocLine } from "./toc/types";

export type OcrLine = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type OcrResult = {
  text: string;
  lines: OcrLine[];
  engine: string;
};

let cachedCapability: Promise<boolean> | null = null;

export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function ocrLinesToTocLines(
  ocrLines: OcrLine[],
  pageNumber: number,
  viewport: {
    width: number;
    height: number;
    convertToPdfPoint: (x: number, y: number) => number[];
  },
): TocLine[] {
  return ocrLines
    .filter((l) => l.text.trim().length > 0)
    .map((l) => {
      const x = l.x * viewport.width;
      const y = l.y * viewport.height;
      const width = Math.max(1, l.width * viewport.width);
      const height = Math.max(6, l.height * viewport.height);
      const [px, py] = viewport.convertToPdfPoint(x, y);
      return {
        text: l.text.normalize("NFKC").trim(),
        page: pageNumber,
        x,
        y,
        width,
        height,
        fontSize: height,
        point: [px, py],
        column: 0,
      };
    });
}

export function ocrAvailable(): Promise<boolean> {
  if (!desktop) return Promise.resolve(false);
  if (!cachedCapability) {
    cachedCapability = invoke<{ available: boolean }>("ocr_capability")
      .then((res) => !!res.available)
      .catch(() => false);
  }
  return cachedCapability;
}

export async function recognizePngBytes(png: Uint8Array): Promise<OcrResult> {
  return invoke<OcrResult>("recognize_image_text", png);
}

export async function recognizeDataUrl(dataUrl: string): Promise<OcrResult> {
  return recognizePngBytes(dataUrlToBytes(dataUrl));
}

export async function recognizePdfPage(
  pdf: PDFDocumentProxy,
  pageNumber: number,
  signal: AbortSignal,
): Promise<OcrLine[]> {
  if (signal.aborted) throw new DOMException("已取消 OCR 识别", "AbortError");
  let task: RenderTask | undefined;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 0;

  try {
    return await renderScheduler.run(
      async () => {
        if (signal.aborted)
          throw new DOMException("已取消 OCR 识别", "AbortError");
        const page = await pdf.getPage(pageNumber);
        if (signal.aborted)
          throw new DOMException("已取消 OCR 识别", "AbortError");
        const base = page.getViewport({ scale: 1, rotation: 0 });
        const scale = Math.max(
          1,
          Math.min(2, 1600 / Math.max(base.width, base.height, 1)),
        );
        const viewport = page.getViewport({ scale, rotation: 0 });
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        task = page.render({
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
        if (signal.aborted)
          throw new DOMException("已取消 OCR 识别", "AbortError");
        const res = await recognizeDataUrl(canvas.toDataURL("image/png"));
        return res.lines;
      },
      signal,
      2,
    );
  } finally {
    task?.cancel();
    canvas.width = 0;
    canvas.height = 0;
  }
}
