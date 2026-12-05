import type { Book, HighlightColor, Library, Mark } from "./model";

export const PRESET_TAGS = ["重点", "待问", "公式", "概念"] as const;

export type CrossBookMark = {
  book: Book;
  mark: Mark;
  tags: string[];
};

const TAG_REGEX = /(?:^|[\s，。；、,.;(（])#([\p{L}\p{N}_-]{1,24})/gu;

export function extractTags(text: string): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const match of text.matchAll(TAG_REGEX)) {
    const tag = match[1];
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      ordered.push(tag);
    }
  }
  return ordered;
}

export function toggleNoteTag(note: string, tag: string): string {
  const cleanTag = tag.replace(/^#+/, "").trim();
  if (!cleanTag) return note;
  const escaped = cleanTag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tokenRegex = new RegExp(
    `(^|[\\s，。；、,.;(（])#${escaped}(?=$|[\\s，。；、,.;)）])`,
    "gu",
  );
  if (tokenRegex.test(note)) {
    return note
      .replace(tokenRegex, "$1")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\s+\n/g, "\n")
      .trim();
  }
  const trimmed = note.trim();
  return trimmed ? `${trimmed} #${cleanTag}` : `#${cleanTag}`;
}

export function collectAllMarks(
  library: Library,
  includeRemoved = false,
): CrossBookMark[] {
  const items: CrossBookMark[] = [];
  for (const book of library.books) {
    if (!includeRemoved && book.removedAt !== undefined) continue;
    for (const mark of book.marks) {
      items.push({
        book,
        mark,
        tags: extractTags(mark.note),
      });
    }
  }
  return items.sort((a, b) => b.mark.created - a.mark.created);
}

export function collectTagCounts(
  entries: CrossBookMark[],
): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    for (const tag of entry.tags) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN"));
}

export type CrossBookFilter = {
  query?: string;
  tag?: string;
  bookId?: string;
  color?: HighlightColor | "all";
  kind?: Mark["kind"] | "all";
};

export function filterCrossBookMarks(
  entries: CrossBookMark[],
  filters: CrossBookFilter,
): CrossBookMark[] {
  const query = filters.query?.trim().toLocaleLowerCase() || "";
  const tag = filters.tag?.trim() || "";
  const bookId = filters.bookId || "";
  const color = filters.color && filters.color !== "all" ? filters.color : null;
  const kind = filters.kind && filters.kind !== "all" ? filters.kind : null;

  return entries.filter(({ book, mark, tags }) => {
    if (bookId && book.id !== bookId) return false;
    if (kind && mark.kind !== kind) return false;
    if (color && (mark.color ?? "yellow") !== color) return false;
    if (tag && !tags.includes(tag)) return false;
    if (query) {
      const hay = `${book.title}\n${mark.quote}\n${mark.note}`.toLocaleLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}
