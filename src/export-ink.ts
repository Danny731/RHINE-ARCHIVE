import {
  BlendMode,
  PDFDocument,
  PDFHexString,
  PDFName,
  rgb,
  LineCapStyle,
  LineJoinStyle,
  pushGraphicsState,
  popGraphicsState,
  setGraphicsState,
  setStrokingColor,
  setLineWidth,
  setLineCap,
  setLineJoin,
  moveTo,
  lineTo,
  stroke,
} from "pdf-lib";
import { validateInk, type InkStroke } from "./ink";
import type { HighlightColor, Mark } from "./model";

const highlightColors: Record<HighlightColor, ReturnType<typeof rgb>> = {
  yellow: rgb(0.94, 0.82, 0.32),
  green: rgb(0.42, 0.79, 0.52),
  blue: rgb(0.42, 0.68, 0.91),
  red: rgb(0.92, 0.48, 0.44),
};

/** Flatten handwriting and optional marks into a separate PDF; original page coordinates include CropBox offsets. */
export async function exportInkPdf(
  source: Uint8Array,
  strokes: InkStroke[],
  marks: Mark[] = [],
): Promise<Uint8Array> {
  let document: PDFDocument;
  try {
    document = await PDFDocument.load(source, { updateMetadata: false });
  } catch (error) {
    if (error instanceof Error && /encrypted/i.test(error.message))
      throw new Error(
        "此加密 PDF 暂不支持导出手写副本，笔迹仍保存在书库，可通过 JSON 备份保存。",
      );
    throw error;
  }
  const pageCount = document.getPageCount();
  validateInk(strokes, pageCount);
  // A copy must have its own PDF fingerprint; otherwise reopening it can bind
  // to the original book and display the same handwriting twice.
  const id = PDFHexString.of(crypto.randomUUID().replaceAll("-", ""));
  document.context.trailerInfo.ID = document.context.obj([id, id]);
  const pages = document.getPages();
  for (const m of marks) {
    if (m.page < 1 || m.page > pageCount || !m.rects.length) continue;
    const page = pages[m.page - 1];
    if (m.kind === "highlight") {
      const color = highlightColors[m.color || "yellow"];
      for (const r of m.rects) {
        page.drawRectangle({
          x: Math.min(r[0], r[2]),
          y: Math.min(r[1], r[3]),
          width: Math.abs(r[2] - r[0]),
          height: Math.abs(r[3] - r[1]),
          color,
          opacity: 0.35,
          blendMode: BlendMode.Multiply,
        });
      }
    } else if (m.kind === "area") {
      for (const r of m.rects) {
        page.drawRectangle({
          x: Math.min(r[0], r[2]),
          y: Math.min(r[1], r[3]),
          width: Math.abs(r[2] - r[0]),
          height: Math.abs(r[3] - r[1]),
          color: rgb(0.84, 0.71, 0.33),
          opacity: 0.08,
          borderColor: rgb(0.72, 0.61, 0.26),
          borderWidth: 1.5,
          borderOpacity: 0.85,
        });
      }
    }
  }
  const highlighterStates = new Map<string, PDFName>();
  for (const s of strokes) {
    const page = pages[s.page - 1];
    const color = rgb(
      ...([1, 3, 5].map((i) => parseInt(s.color.slice(i, i + 2), 16) / 255) as [
        number,
        number,
        number,
      ]),
    );
    const translucent = s.opacity !== undefined && s.opacity < 1;
    if (s.points.length === 1) {
      page.drawCircle({
        x: s.points[0][0],
        y: s.points[0][1],
        size: s.width / 2,
        color,
        ...(translucent
          ? { opacity: s.opacity, blendMode: BlendMode.Multiply }
          : {}),
      });
    } else {
      let gsName: PDFName | undefined;
      if (translucent) {
        const key = `${s.page}:${s.opacity}`;
        gsName = highlighterStates.get(key);
        if (!gsName) {
          gsName = page.node.newExtGState(
            "GS",
            document.context.obj({
              Type: "ExtGState",
              CA: s.opacity,
              ca: s.opacity,
              BM: "Multiply",
            }),
          );
          highlighterStates.set(key, gsName);
        }
      }
      page.pushOperators(
        pushGraphicsState(),
        ...(gsName ? [setGraphicsState(gsName)] : []),
        setStrokingColor(color),
        setLineWidth(s.width),
        setLineCap(LineCapStyle.Round),
        setLineJoin(LineJoinStyle.Round),
        moveTo(...s.points[0]),
        ...s.points.slice(1).map((p) => lineTo(...p)),
        stroke(),
        popGraphicsState(),
      );
    }
  }
  return document.save();
}
