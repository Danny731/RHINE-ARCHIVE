import {
  GlobalWorkerOptions,
  PDFDataRangeTransport,
  TextLayer,
  getDocument,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { inspectPdf, readPdf, readPdfRange } from "./storage";
GlobalWorkerOptions.workerSrc = workerUrl;
// Pin generic Latin font families: Chinese system defaults otherwise differ
// between canvas font measurement and DOM text selection on Windows.
TextLayer.fontFamilyMap.set("serif", '"Times New Roman", serif');
TextLayer.fontFamilyMap.set("sans-serif", "Arial, sans-serif");
TextLayer.fontFamilyMap.set("monospace", '"Courier New", monospace');
export type Outline = { title: string; dest: unknown; depth: number };
export { cachePageSizes, pageSizeOf } from "./page-geometry";
export async function outlineOf(pdf: PDFDocumentProxy): Promise<Outline[]> {
  const items = await pdf.getOutline();
  const result: Outline[] = [];
  function visit(nodes: NonNullable<typeof items>, depth: number) {
    for (const n of nodes) {
      result.push({ title: n.title, dest: n.dest, depth });
      visit(n.items, depth + 1);
    }
  }
  if (items) visit(items, 0);
  return result;
}
export type DestinationTarget = {
  page: number;
  x: number | null;
  y: number | null;
  zoom: number | null;
};
export async function destinationTarget(
  pdf: PDFDocumentProxy,
  dest: unknown,
): Promise<DestinationTarget | null> {
  const resolved =
    typeof dest === "string" ? await pdf.getDestination(dest) : dest;
  if (!Array.isArray(resolved) || !resolved.length) return null;
  const page =
    typeof resolved[0] === "number"
      ? resolved[0] + 1
      : (await pdf.getPageIndex(resolved[0])) + 1;
  if (!Number.isInteger(page) || page < 1 || page > pdf.numPages) return null;
  const op =
    resolved[1] && typeof resolved[1] === "object"
      ? (resolved[1] as { name?: string }).name
      : undefined;
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  if (op === "XYZ") {
    const z = num(resolved[4]);
    return {
      page,
      x: num(resolved[2]),
      y: num(resolved[3]),
      zoom: z !== null && z > 0 ? z : null,
    };
  }
  if (op === "FitH" || op === "FitBH") {
    return { page, x: null, y: num(resolved[2]), zoom: null };
  }
  if (op === "FitR") {
    return { page, x: num(resolved[2]), y: num(resolved[5]), zoom: null };
  }
  return { page, x: null, y: null, zoom: null };
}
export async function destinationOffset(
  pdf: PDFDocumentProxy,
  target: DestinationTarget,
  rotation = 0,
): Promise<number | null> {
  if (target.y === null) return null;
  const page = await pdf.getPage(target.page);
  const vp = page.getViewport({ scale: 1, rotation });
  if (vp.height <= 0) return null;
  const [, vy] = vp.convertToViewportPoint(target.x ?? 0, target.y);
  return Math.max(0, Math.min(1, vy / vp.height));
}
export async function destinationPage(
  pdf: PDFDocumentProxy,
  dest: unknown,
): Promise<number | null> {
  const target = await destinationTarget(pdf, dest);
  return target ? target.page : null;
}
export const STREAM_RANGE_CHUNK = 262_144;
export type PdfStreamSource = {
  path: string;
  size: number;
  initialData?: Uint8Array;
};
export class DesktopPdfRangeTransport extends PDFDataRangeTransport {
  private aborted = false;

  constructor(
    length: number,
    private readonly fetchRange: (begin: number, end: number) => Promise<Uint8Array>,
    initialData?: Uint8Array | null,
  ) {
    super(length, initialData ?? null);
  }

  override requestDataRange(begin: number, end: number): void {
    if (this.aborted) return;
    void this.fetchRange(begin, end)
      .then((chunk) => {
        if (!this.aborted) this.onDataRange(begin, chunk);
      })
      .catch(() => {
        if (!this.aborted) this.onDataRange(begin, new Uint8Array(0));
      });
  }

  override abort(): void {
    this.aborted = true;
  }
}
export async function resolveDesktopPdfSource(
  path: string,
  computeSignature: (bytes: Uint8Array) => Promise<string>,
): Promise<{ source: Uint8Array | PdfStreamSource; signature: string }> {
  const info = await inspectPdf(path);
  if (
    info &&
    typeof info.size === "number" &&
    info.size > 0 &&
    info.signature
  ) {
    const initialData = await readPdfRange(
      path,
      0,
      Math.min(info.size, STREAM_RANGE_CHUNK),
    );
    if (initialData.byteLength > 0) {
      return {
        source: { path, size: info.size, initialData },
        signature: info.signature,
      };
    }
  }
  const bytes = await readPdf(path);
  return {
    source: bytes,
    signature: await computeSignature(bytes),
  };
}
export function loadPdf(source: Uint8Array | PdfStreamSource) {
  if (source instanceof Uint8Array) {
    return getDocument({
      data: source,
      cMapUrl: "/pdf-assets/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdf-assets/standard_fonts/",
      wasmUrl: "/pdf-assets/wasm/",
    });
  }
  const transport = new DesktopPdfRangeTransport(
    source.size,
    (begin, end) =>
      readPdfRange(source.path, begin, Math.max(0, end - begin)),
    source.initialData ?? null,
  );
  return getDocument({
    range: transport,
    rangeChunkSize: STREAM_RANGE_CHUNK,
    disableAutoFetch: true,
    disableStream: true,
    cMapUrl: "/pdf-assets/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdf-assets/standard_fonts/",
    wasmUrl: "/pdf-assets/wasm/",
  });
}
