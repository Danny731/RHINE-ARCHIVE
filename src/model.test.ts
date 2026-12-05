import { describe, it, expect } from "vitest";
import {
  resolvePage,
  printedPage,
  mergeLibraries,
  validateLibrary,
  initialPosition,
  spreadPages,
  stepSpreadPage,
  type Book,
} from "./model";
const book: Book = {
  id: "abc",
  title: "教材",
  pages: 20,
  opened: 1,
  source: "file",
  position: initialPosition(),
  secondary: initialPosition(),
  mode: "continuous",
  split: false,
  pageOffset: 0,
  bookmarks: [],
  marks: [],
};
describe("textbook page labels", () => {
  it("uses embedded roman page labels and custom printed page offsets", () => {
    expect(resolvePage("iv", 20, 0, ["i", "ii", "iii", "iv"])).toBe(4);
    expect(resolvePage("1", 20, 5, null)).toBe(6);
    expect(printedPage(6, 5, null)).toBe("1");
    expect(resolvePage("100", 20, 5, null)).toBeNull();
    expect(resolvePage("1.5", 20, 0, null)).toBeNull();
  });
});
describe("backup safety", () => {
  it("rejects bad versions, invalid positions, duplicate identities and broken mark rectangles", () => {
    expect(() =>
      validateLibrary({ version: 2, books: [], dark: false }),
    ).toThrow();
    expect(() =>
      validateLibrary({
        version: 1,
        books: [{ ...book, position: { ...initialPosition(), page: 100 } }],
        dark: false,
      }),
    ).toThrow();
    expect(() =>
      validateLibrary({ version: 1, books: [book, book], dark: false }),
    ).toThrow();
    expect(() =>
      validateLibrary({
        version: 1,
        books: [
          {
            ...book,
            marks: [
              {
                id: "1",
                page: 1,
                kind: "area",
                rects: [[0, 0]],
                quote: "",
                note: "",
                created: 1,
              },
            ],
          },
        ],
        dark: false,
      }),
    ).toThrow();
  });
  it("merges annotations while preserving current notes and local paths", () => {
    const mark = {
      id: "m1",
      page: 1,
      kind: "note" as const,
      rects: [],
      quote: "",
      note: "new note",
      created: 1,
    };
    const current = {
      version: 1 as const,
      dark: false,
      books: [{ ...book, path: "C:/book.pdf", marks: [mark] }],
    };
    const backup = {
      version: 1 as const,
      dark: false,
      books: [
        {
          ...book,
          path: "D:/old.pdf",
          marks: [
            { ...mark, note: "old note" },
            { ...mark, id: "m2" },
          ],
        },
      ],
    };
    const merged = mergeLibraries(current, backup);
    expect(merged.books).toHaveLength(1);
    expect(merged.books[0].marks).toHaveLength(2);
    expect(merged.books[0].marks.find((m) => m.id === "m1")?.note).toBe(
      "new note",
    );
    expect(merged.books[0].path).toBe("C:/book.pdf");
  });
  it("validates optional highlight colors, fit modes and spread cover alignment", () => {
    const valid = validateLibrary({
      version: 1,
      dark: false,
      books: [
        {
          ...book,
          spreadCover: true,
          position: { ...initialPosition(), fit: "page" },
          marks: [
            {
              id: "m1",
              page: 1,
              kind: "highlight",
              color: "green",
              rects: [[0, 0, 10, 10]],
              quote: "test",
              note: "",
              created: 1,
            },
          ],
        },
      ],
    });
    expect(valid.books[0].spreadCover).toBe(true);
    expect(valid.books[0].position.fit).toBe("page");
    expect(valid.books[0].marks[0].color).toBe("green");
    expect(() =>
      validateLibrary({
        version: 1,
        dark: false,
        books: [
          {
            ...book,
            marks: [
              {
                id: "m1",
                page: 1,
                kind: "highlight",
                color: "purple",
                rects: [[0, 0, 10, 10]],
                quote: "test",
                note: "",
                created: 1,
              },
            ],
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      validateLibrary({
        version: 1,
        dark: false,
        books: [{ ...book, position: { ...initialPosition(), fit: "auto" } }],
      }),
    ).toThrow();
    expect(spreadPages(1, 5, false)).toEqual([1, 2]);
    expect(spreadPages(1, 5, true)).toEqual([1]);
    expect(spreadPages(2, 5, true)).toEqual([2, 3]);
    expect(spreadPages(3, 5, true)).toEqual([2, 3]);
    expect(spreadPages(4, 5, true)).toEqual([4, 5]);
    expect(spreadPages(5, 5, true)).toEqual([4, 5]);
    expect(stepSpreadPage(1, 1, 5, true)).toBe(2);
    expect(stepSpreadPage(2, -1, 5, true)).toBe(1);
    expect(stepSpreadPage(3, 1, 5, true)).toBe(4);
    expect(stepSpreadPage(4, -1, 5, true)).toBe(2);
    expect(stepSpreadPage(1, 1, 5, false)).toBe(3);
  });
  it("validates and merges marginCrop cleanly", () => {
    const valid = validateLibrary({
      version: 1,
      dark: false,
      books: [
        { ...book, marginCrop: { top: 0.05, right: 0.1, bottom: 0.05, left: 0.1 } },
      ],
    });
    expect(valid.books[0]?.marginCrop).toEqual({
      top: 0.05,
      right: 0.1,
      bottom: 0.05,
      left: 0.1,
    });
    expect(() =>
      validateLibrary({
        version: 1,
        dark: false,
        books: [{ ...book, marginCrop: { top: 0.4, right: 0, bottom: 0, left: 0 } }],
      }),
    ).toThrow();
    expect(() =>
      validateLibrary({
        version: 1,
        dark: false,
        books: [
          { ...book, marginCrop: { top: 0.35, right: 0, bottom: 0.35, left: 0 } },
        ],
      }),
    ).toThrow();
    const merged = mergeLibraries(
      { version: 1, dark: false, books: [{ ...book, opened: 2 }] },
      {
        version: 1,
        dark: false,
        books: [
          {
            ...book,
            opened: 1,
            marginCrop: { top: 0.08, right: 0.08, bottom: 0.08, left: 0.08 },
          },
        ],
      },
    );
    expect(merged.books[0]?.marginCrop).toEqual({
      top: 0.08,
      right: 0.08,
      bottom: 0.08,
      left: 0.08,
    });
  });
});
