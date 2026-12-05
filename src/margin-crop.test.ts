import { describe, expect, it } from "vitest";
import {
  detectContentBox,
  isCropped,
  normalizeMarginCrop,
} from "./margin-crop";

function makeCanvasBytes(
  width: number,
  height: number,
  fill: [number, number, number, number],
  box?: { x0: number; y0: number; x1: number; y1: number },
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inBox =
        box && x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1;
      data[idx] = inBox ? 20 : fill[0];
      data[idx + 1] = inBox ? 20 : fill[1];
      data[idx + 2] = inBox ? 20 : fill[2];
      data[idx + 3] = inBox ? 255 : fill[3];
    }
  }
  return data;
}

describe("margin crop helpers", () => {
  it("normalizes bounds and removes effectively zero crops", () => {
    expect(
      normalizeMarginCrop({ top: 0, right: 0.001, bottom: 0, left: 0 }),
    ).toBeUndefined();
    expect(isCropped({ top: 0, right: 0, bottom: 0, left: 0 })).toBe(false);
    expect(
      normalizeMarginCrop({ top: 0.4, right: 0.35, bottom: 0.35, left: 0.35 }),
    ).toEqual({
      top: 0.3,
      right: 0.3,
      bottom: 0.3,
      left: 0.3,
    });
    expect(isCropped({ top: 0.05, right: 0, bottom: 0, left: 0 })).toBe(true);
  });

  it("detects blank pages as null and dark content margins cleanly", () => {
    const blank = makeCanvasBytes(100, 100, [255, 255, 255, 255]);
    expect(detectContentBox(blank, 100, 100)).toBeNull();

    const fullBleed = makeCanvasBytes(100, 100, [255, 255, 255, 255], {
      x0: 0,
      y0: 0,
      x1: 99,
      y1: 99,
    });
    expect(detectContentBox(fullBleed, 100, 100)).toEqual({
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    });

    const padded = makeCanvasBytes(100, 100, [255, 255, 255, 255], {
      x0: 15,
      y0: 20,
      x1: 84,
      y1: 79,
    });
    const box = detectContentBox(padded, 100, 100, 246, 0.02);
    expect(box).not.toBeNull();
    expect(box!.left).toBeCloseTo(0.13, 2);
    expect(box!.right).toBeCloseTo(0.13, 2);
    expect(box!.top).toBeCloseTo(0.18, 2);
    expect(box!.bottom).toBeCloseTo(0.18, 2);
  });
});
