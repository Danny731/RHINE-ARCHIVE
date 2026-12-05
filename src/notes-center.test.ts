import { describe, expect, it } from "vitest";
import { initialPosition, type Book, type Library } from "./model";
import {
  collectAllMarks,
  collectTagCounts,
  extractTags,
  filterCrossBookMarks,
  toggleNoteTag,
} from "./notes-center";

const makeBook = (
  id: string,
  title: string,
  marks: Book["marks"],
  removedAt?: number,
): Book => ({
  id,
  title,
  source: "file",
  pages: 50,
  opened: 10,
  position: initialPosition(),
  secondary: initialPosition(),
  mode: "continuous",
  split: false,
  pageOffset: 0,
  bookmarks: [],
  marks,
  removedAt,
});

describe("cross-book notes center helpers", () => {
  it("extracts CJK and ASCII #tags uniquely and toggles them cleanly", () => {
    expect(
      extractTags("#重点 定理证明，参见(#公式) 与 #formula_1 #重点"),
    ).toEqual(["重点", "公式", "formula_1"]);
    expect(extractTags("颜色#abc 与URL#fragment 不应在词中触发")).toEqual([]);

    expect(toggleNoteTag("", "重点")).toBe("#重点");
    expect(toggleNoteTag("保留批注", "公式")).toBe("保留批注 #公式");
    expect(toggleNoteTag("保留批注 #公式 #重点", "公式")).toBe(
      "保留批注 #重点",
    );
  });

  it("collects, counts tags, and filters marks across active books", () => {
    const library: Library = {
      version: 1,
      dark: false,
      books: [
        makeBook("b1", "线性代数", [
          {
            id: "m1",
            page: 3,
            kind: "highlight",
            color: "yellow",
            rects: [],
            quote: "特征值分解",
            note: "期末必考 #重点 #公式",
            created: 100,
          },
          {
            id: "m2",
            page: 8,
            kind: "area",
            color: "blue",
            rects: [[0, 0, 10, 10]],
            quote: "",
            note: "矩阵框图 #待问",
            created: 300,
          },
        ]),
        makeBook("b2", "实分析", [
          {
            id: "m3",
            page: 12,
            kind: "note",
            rects: [],
            quote: "",
            note: "Lebesgue 积分 #重点",
            created: 200,
          },
        ]),
        makeBook(
          "b3",
          "已移除书",
          [
            {
              id: "m4",
              page: 1,
              kind: "highlight",
              rects: [],
              quote: "隐藏",
              note: "#重点",
              created: 400,
            },
          ],
          999,
        ),
      ],
    };

    const all = collectAllMarks(library);
    expect(all.map((e) => e.mark.id)).toEqual(["m2", "m3", "m1"]);
    expect(collectTagCounts(all)).toEqual([
      { tag: "重点", count: 2 },
      { tag: "待问", count: 1 },
      { tag: "公式", count: 1 },
    ]);

    expect(filterCrossBookMarks(all, { tag: "重点" })).toHaveLength(2);
    expect(
      filterCrossBookMarks(all, { query: "lebesgue", color: "yellow" }),
    ).toHaveLength(1);
    expect(
      filterCrossBookMarks(all, { bookId: "b1", kind: "area" }).map(
        (e) => e.mark.id,
      ),
    ).toEqual(["m2"]);
  });
});
