import { useMemo, useState } from "react";
import { ArrowUpRight, Search, Tag } from "lucide-react";
import {
  printedPage,
  type Book,
  type HighlightColor,
  type Library,
  type Mark,
} from "../model";
import {
  PRESET_TAGS,
  collectAllMarks,
  collectTagCounts,
  filterCrossBookMarks,
  toggleNoteTag,
} from "../notes-center";

const KIND_LABEL: Record<Mark["kind"], string> = {
  highlight: "高亮",
  area: "框选",
  note: "笔记",
};

const COLOR_OPTIONS: { value: HighlightColor | "all"; label: string }[] = [
  { value: "all", label: "全部颜色" },
  { value: "yellow", label: "琥珀黄" },
  { value: "green", label: "松林绿" },
  { value: "blue", label: "钴蓝" },
  { value: "red", label: "梅红" },
];

export default function NotesCenter({
  library,
  onOpenMark,
  onUpdateMark,
  disabled,
}: {
  library: Library;
  onOpenMark?: (book: Book, mark: Mark) => void;
  onUpdateMark: (bookId: string, markId: string, patch: Partial<Mark>) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const [bookId, setBookId] = useState("");
  const [kind, setKind] = useState<Mark["kind"] | "all">("all");
  const [color, setColor] = useState<HighlightColor | "all">("all");
  const [selectedTag, setSelectedTag] = useState("");

  const entries = useMemo(() => collectAllMarks(library), [library]);
  const tagCounts = useMemo(() => collectTagCounts(entries), [entries]);
  const booksWithMarks = useMemo(() => {
    const seen = new Map<string, Book>();
    for (const { book } of entries) {
      if (!seen.has(book.id)) seen.set(book.id, book);
    }
    return [...seen.values()].sort((a, b) =>
      a.title.localeCompare(b.title, "zh-CN"),
    );
  }, [entries]);

  const filtered = useMemo(
    () =>
      filterCrossBookMarks(entries, {
        query,
        tag: selectedTag,
        bookId,
        color,
        kind,
      }),
    [entries, query, selectedTag, bookId, color, kind],
  );

  const chipTags = useMemo(() => {
    const map = new Map<string, number>(tagCounts.map((t) => [t.tag, t.count]));
    for (const preset of PRESET_TAGS) {
      if (!map.has(preset)) map.set(preset, 0);
    }
    return [...map.entries()];
  }, [tagCounts]);

  return (
    <section className="notes-center" aria-label="全部标注中心">
      <div className="notes-center-filters">
        <div className="shelf-search notes-center-search">
          <Search size={15} />
          <input
            aria-label="跨书搜索标注"
            placeholder="跨书搜索高亮、笔记或 #标签…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <select
          aria-label="按书籍筛选"
          value={bookId}
          onChange={(e) => setBookId(e.target.value)}
        >
          <option value="">全部书籍（{booksWithMarks.length}）</option>
          {booksWithMarks.map((b) => (
            <option key={b.id} value={b.id}>
              {b.title}
            </option>
          ))}
        </select>
        <select
          aria-label="按标注类型筛选"
          value={kind}
          onChange={(e) => setKind(e.target.value as Mark["kind"] | "all")}
        >
          <option value="all">全部类型</option>
          <option value="highlight">高亮摘录</option>
          <option value="area">区域框选</option>
          <option value="note">纯笔记</option>
        </select>
        <select
          aria-label="按颜色筛选"
          value={color}
          onChange={(e) =>
            setColor(e.target.value as HighlightColor | "all")
          }
        >
          {COLOR_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      <div className="notes-center-tags" aria-label="标签筛选">
        <Tag size={13} />
        <button
          type="button"
          className={`note-tag-chip ${selectedTag === "" ? "active" : ""}`}
          onClick={() => setSelectedTag("")}
        >
          全部 <span>{entries.length}</span>
        </button>
        {chipTags.map(([tag, count]) => (
          <button
            key={tag}
            type="button"
            className={`note-tag-chip ${selectedTag === tag ? "active" : ""}`}
            onClick={() =>
              setSelectedTag((curr) => (curr === tag ? "" : tag))
            }
          >
            #{tag}
            {count > 0 && <span>{count}</span>}
          </button>
        ))}
      </div>

      <div className="notes-center-summary">共 {filtered.length} 条标注</div>

      {filtered.length ? (
        <div className="notes-center-list">
          {filtered.map(({ book, mark }) => {
            const pageLabel = printedPage(mark.page, book.pageOffset, null);
            const activeColor = mark.color ?? "yellow";
            return (
              <article
                key={`${book.id}:${mark.id}`}
                className={`notes-center-card color-${activeColor}`}
              >
                <header className="notes-center-card-head">
                  <div className="notes-center-card-title">
                    <strong>{book.title}</strong>
                    <span>
                      {KIND_LABEL[mark.kind]} · 第 {pageLabel} 页（文件第{" "}
                      {mark.page} 页）
                    </span>
                  </div>
                  {onOpenMark && (
                    <button
                      type="button"
                      className="text-button notes-center-jump"
                      disabled={disabled}
                      onClick={() => onOpenMark(book, mark)}
                    >
                      打开并定位
                      <ArrowUpRight size={13} />
                    </button>
                  )}
                </header>
                {mark.quote && (
                  <blockquote className="notes-center-quote">
                    {mark.quote}
                  </blockquote>
                )}
                {!mark.quote && mark.kind === "area" && (
                  <div className="notes-center-area-hint">
                    区域框选标注（点击“打开并定位”查看原页或进行 OCR 识别）
                  </div>
                )}
                <p className="notes-center-body">
                  {mark.note || <span className="muted">（无附注）</span>}
                </p>
                <div className="note-tag-bar">
                  {PRESET_TAGS.map((tag) => {
                    const active = toggleNoteTag(mark.note, tag) !==
                      (mark.note.trim() ? `${mark.note.trim()} #${tag}` : `#${tag}`);
                    return (
                      <button
                        key={tag}
                        type="button"
                        disabled={disabled}
                        className={`note-tag-chip ${active ? "active" : ""}`}
                        onClick={() =>
                          onUpdateMark(book.id, mark.id, {
                            note: toggleNoteTag(mark.note, tag),
                          })
                        }
                      >
                        #{tag}
                      </button>
                    );
                  })}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="empty-shelf">
          <div>
            <h3>{entries.length ? "没有匹配的标注" : "还没有跨书标注记录"}</h3>
            <p>
              {entries.length
                ? "试试更换关键词、书籍或标签筛选。"
                : "在阅读器中划词高亮、框选公式或记录笔记后，会自动汇集到这里。"}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
