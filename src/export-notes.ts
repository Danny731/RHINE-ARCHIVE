import type { PDFDocumentProxy } from "pdfjs-dist";
import { printedPage, type Book, type HighlightColor, type Mark } from "./model";
import { renderAreaDataUrl } from "./area-render";

const COLOR_HEX: Record<HighlightColor, string> = {
  yellow: "#d49b1a",
  green: "#3e704c",
  blue: "#35659b",
  red: "#c24b42",
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sortedMarks(marks: Mark[]): Mark[] {
  return marks
    .slice()
    .sort((a, b) => (a.page !== b.page ? a.page - b.page : a.created - b.created));
}

export function buildMarkdownNotes(book: Book, labels: string[] | null): string {
  return (
    `# ${book.title}\n\n` +
    sortedMarks(book.marks)
      .map(
        (m) =>
          `## 第 ${printedPage(m.page, book.pageOffset, labels)} 页（文件第 ${m.page} 页）\n\n${m.quote ? "> " + m.quote.replace(/\n/g, "\n> ") + "\n\n" : ""}${m.kind === "area" ? "[区域标注，坐标保存在 JSON 备份中]\n\n" : ""}${m.note || "（无附注）"}\n`,
      )
      .join("\n")
  );
}

export async function collectAreaImagesForExport(
  pdf: PDFDocumentProxy | null,
  marks: Mark[],
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const images = new Map<string, string>();
  if (!pdf) return images;
  for (const m of marks) {
    if (signal?.aborted) break;
    if (m.kind !== "area" || !m.rects[0]) continue;
    const dataUrl = await renderAreaDataUrl(pdf, m.page, m.rects[0], {
      signal,
    });
    if (dataUrl) images.set(m.id, dataUrl);
  }
  return images;
}

export function buildRichNotesHtml(
  book: Book,
  labels: string[] | null,
  areaImages?: ReadonlyMap<string, string>,
  exportedAt = new Date(),
): string {
  const items = sortedMarks(book.marks);
  const dateText = exportedAt.toISOString().slice(0, 10);
  const cards = items
    .map((m) => {
      const pLabel = printedPage(m.page, book.pageOffset, labels);
      const border = COLOR_HEX[m.color ?? "yellow"] ?? COLOR_HEX.yellow;
      const quoteHtml = m.quote
        ? `<blockquote>${escapeHtml(m.quote).replace(/\n/g, "<br />")}</blockquote>`
        : "";
      const imgSrc = m.kind === "area" ? areaImages?.get(m.id) : undefined;
      const areaHtml =
        m.kind === "area"
          ? imgSrc && imgSrc.startsWith("data:image/")
            ? `<figure class="area-shot"><img src="${escapeHtml(imgSrc)}" alt="第 ${m.page} 页区域截取" /></figure>`
            : `<p class="area-fallback">[区域标注，坐标保存在 JSON 备份中]</p>`
          : "";
      const noteHtml = m.note
        ? `<p class="note-body">${escapeHtml(m.note).replace(/\n/g, "<br />")}</p>`
        : `<p class="note-empty">（无附注）</p>`;
      const createdDate = new Date(m.created).toISOString().slice(0, 10);
      return `<article class="note-card" style="--accent:${border}">
  <header class="note-meta">
    <span class="note-page">第 ${escapeHtml(pLabel)} 页（文件第 ${m.page} 页）</span>
    <time class="note-time">${createdDate}</time>
  </header>
  ${quoteHtml}
  ${areaHtml}
  ${noteHtml}
</article>`;
    })
    .join("\n");

  const emptyState = items.length
    ? cards
    : `<p class="note-empty">暂无笔记与摘录。</p>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(book.title)} — 阅读笔记</title>
<style>
  :root {
    --paper: #faf7f2;
    --card: #ffffff;
    --ink: #26211c;
    --muted: #6d6358;
    --line: #e6dfd5;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 36px 20px 64px;
    background: var(--paper);
    color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Serif SC", serif;
    line-height: 1.65;
  }
  main { max-width: 760px; margin: 0 auto; }
  .doc-head {
    padding-bottom: 18px;
    margin-bottom: 24px;
    border-bottom: 1px solid var(--line);
  }
  .doc-head h1 { margin: 0 0 6px; font-size: 26px; font-weight: 600; }
  .doc-sub { margin: 0; color: var(--muted); font-size: 13px; }
  .note-card {
    background: var(--card);
    border: 1px solid var(--line);
    border-left: 4px solid var(--accent, #b5851a);
    border-radius: 6px;
    padding: 16px 18px;
    margin-bottom: 16px;
    break-inside: avoid;
  }
  .note-meta {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    margin-bottom: 10px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .note-page { font-weight: 600; color: var(--ink); }
  blockquote {
    margin: 0 0 10px;
    padding: 8px 12px;
    background: #f6f2eb;
    border-left: 2px solid var(--accent, #b5851a);
    border-radius: 3px;
    font-size: 14px;
  }
  .area-shot { margin: 0 0 10px; }
  .area-shot img {
    display: block;
    max-width: 100%;
    height: auto;
    border: 1px solid var(--line);
    border-radius: 4px;
  }
  .area-fallback { margin: 0 0 8px; color: var(--muted); font-size: 13px; }
  .note-body { margin: 0; font-size: 14.5px; }
  .note-empty { margin: 0; color: var(--muted); font-style: italic; font-size: 13.5px; }
  @media print {
    body { background: #fff; padding: 12px 0; }
    .note-card { box-shadow: none; }
  }
</style>
</head>
<body>
<main>
  <header class="doc-head">
    <h1>${escapeHtml(book.title)}</h1>
    <p class="doc-sub">共 ${items.length} 条记录 · 导出于 ${dateText} · Rhine Archive</p>
  </header>
  ${emptyState}
</main>
</body>
</html>
`;
}
