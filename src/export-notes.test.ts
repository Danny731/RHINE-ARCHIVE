import { describe, expect, it } from "vitest";
import { initialPosition, type Book } from "./model";
import { buildMarkdownNotes, buildRichNotesHtml, escapeHtml } from "./export-notes";

const sampleBook: Book = {
  id: "b1",
  title: "<教材 & 笔记>",
  pages: 10,
  opened: 1,
  source: "file",
  position: initialPosition(),
  secondary: initialPosition(),
  mode: "continuous",
  split: false,
  pageOffset: 2,
  bookmarks: [],
  marks: [
    {
      id: "m2",
      page: 5,
      kind: "area",
      color: "blue",
      rects: [[10, 20, 100, 120]],
      quote: "",
      note: "重点框图",
      created: Date.UTC(2026, 0, 2),
    },
    {
      id: "m1",
      page: 4,
      kind: "highlight",
      color: "yellow",
      rects: [[0, 0, 10, 10]],
      quote: 'Line <script>alert("x")</script>\nSecond line',
      note: "核心定义",
      created: Date.UTC(2026, 0, 1),
    },
  ],
};

describe("notes export helpers", () => {
  it("escapes HTML special characters", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
    );
  });

  it("builds markdown and self-contained HTML sorted by page with embedded area images", () => {
    const md = buildMarkdownNotes(sampleBook, null);
    expect(md).toContain("# <教材 & 笔记>");
    expect(md.indexOf("文件第 4 页")).toBeLessThan(md.indexOf("文件第 5 页"));
    expect(md).toContain("[区域标注，坐标保存在 JSON 备份中]");

    const images = new Map<string, string>([
      ["m2", "data:image/png;base64,AAA=="],
    ]);
    const html = buildRichNotesHtml(
      sampleBook,
      null,
      images,
      new Date(Date.UTC(2026, 1, 3)),
    );
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("&lt;教材 &amp; 笔记&gt;");
    expect(html).not.toContain('<script>alert("x")</script>');
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("第 2 页（文件第 4 页）");
    expect(html).toContain('src="data:image/png;base64,AAA=="');
    expect(html).toContain("@media print");
    expect(html.indexOf("文件第 4 页")).toBeLessThan(
      html.indexOf("文件第 5 页"),
    );
  });
});
