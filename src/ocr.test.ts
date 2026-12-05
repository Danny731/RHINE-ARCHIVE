import { describe, expect, it } from "vitest";
import { dataUrlToBytes, ocrAvailable, ocrLinesToTocLines } from "./ocr";

describe("OCR helpers", () => {
  it("decodes PNG data URLs into Uint8Array bytes", () => {
    const bytes = dataUrlToBytes("data:image/png;base64,SGVsbG8=");
    expect([...bytes]).toEqual([72, 101, 108, 108, 111]);
  });

  it("maps normalized OCR lines onto TOC viewport and PDF coordinates", () => {
    const mockViewport = {
      width: 600,
      height: 800,
      convertToPdfPoint: (x: number, y: number) => [x, 800 - y],
    };
    const tocLines = ocrLinesToTocLines(
      [
        { text: "  第1章 绪论 ", x: 0.1, y: 0.25, width: 0.5, height: 0.03 },
        { text: "   ", x: 0, y: 0, width: 0.1, height: 0.02 },
      ],
      3,
      mockViewport,
    );
    expect(tocLines).toHaveLength(1);
    expect(tocLines[0]).toEqual({
      text: "第1章 绪论",
      page: 3,
      x: 60,
      y: 200,
      width: 300,
      height: 24,
      fontSize: 24,
      point: [60, 600],
      column: 0,
    });
  });

  it("reports OCR unavailable in non-Tauri browser/test runtime", async () => {
    expect(await ocrAvailable()).toBe(false);
  });
});
