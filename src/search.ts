export type SpanMatchResult = {
  matchSpans: number[][];
  hitSpans: Set<number>;
};

export type PageSearchResult = {
  count: number;
  snippet: string;
  snippets: string[];
};

type StreamData = {
  text: string;
  owners: number[];
  matches: { start: number; end: number; spans: number[] }[];
};

function normalizeQuery(rawQuery: string): string {
  return rawQuery.trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

function buildStream(
  items: readonly string[],
  insertBoundarySpaces: boolean,
): { text: string; owners: number[] } {
  let text = "";
  const owners: number[] = [];
  for (let i = 0; i < items.length; i++) {
    const part = items[i].toLocaleLowerCase().replace(/\s+/g, " ");
    if (!part) continue;
    if (
      insertBoundarySpaces &&
      text.length > 0 &&
      !/\s$/.test(text) &&
      !/^\s/.test(part)
    ) {
      text += " ";
      owners.push(-1);
    }
    text += part;
    for (let k = 0; k < part.length; k++) owners.push(i);
  }
  return { text, owners };
}

function collectMatches(
  items: readonly string[],
  query: string,
  insertBoundarySpaces: boolean,
): StreamData {
  const { text, owners } = buildStream(items, insertBoundarySpaces);
  const matches: { start: number; end: number; spans: number[] }[] = [];
  if (!query || !text) return { text, owners, matches };
  let from = 0;
  while (from <= text.length - query.length) {
    const pos = text.indexOf(query, from);
    if (pos < 0) break;
    const end = pos + query.length;
    const spans: number[] = [];
    for (let k = pos; k < end; k++) {
      const owner = owners[k];
      if (owner >= 0 && spans[spans.length - 1] !== owner) {
        spans.push(owner);
      }
    }
    if (spans.length > 0) matches.push({ start: pos, end, spans });
    from = end;
  }
  return { text, owners, matches };
}

export function findSpanMatches(
  spans: readonly string[],
  rawQuery: string,
): SpanMatchResult {
  const query = normalizeQuery(rawQuery);
  if (!query) return { matchSpans: [], hitSpans: new Set() };
  const spaced = collectMatches(spans, query, true);
  const joined = collectMatches(spans, query, false);
  const covered = new Set<number>();
  for (const m of spaced.matches) {
    for (const id of m.spans) covered.add(id);
  }
  const combined = [...spaced.matches];
  for (const m of joined.matches) {
    if (!m.spans.some((id) => covered.has(id))) {
      combined.push(m);
    }
  }
  combined.sort((a, b) => a.spans[0] - b.spans[0] || a.start - b.start);
  const matchSpans = combined.map((m) => m.spans);
  const hitSpans = new Set<number>();
  for (const group of matchSpans) {
    for (const id of group) hitSpans.add(id);
  }
  return { matchSpans, hitSpans };
}

function makeSnippet(text: string, start: number, end: number): string {
  const from = Math.max(0, start - 40);
  const to = Math.min(text.length, end + 90);
  return (
    (from > 0 ? "…" : "") +
    text.slice(from, to).trim() +
    (to < text.length ? "…" : "")
  );
}

export function searchPageItems(
  items: readonly string[],
  rawQuery: string,
): PageSearchResult {
  const query = normalizeQuery(rawQuery);
  if (!query) return { count: 0, snippet: "", snippets: [] };
  const spaced = collectMatches(items, query, true);
  const joined = collectMatches(items, query, false);
  const covered = new Set<number>();
  for (const m of spaced.matches) {
    for (const id of m.spans) covered.add(id);
  }
  const combined = [
    ...spaced.matches.map((m) => ({
      firstSpan: m.spans[0],
      start: m.start,
      snippet: makeSnippet(spaced.text, m.start, m.end),
    })),
  ];
  for (const m of joined.matches) {
    if (!m.spans.some((id) => covered.has(id))) {
      combined.push({
        firstSpan: m.spans[0],
        start: m.start,
        snippet: makeSnippet(joined.text, m.start, m.end),
      });
    }
  }
  combined.sort((a, b) => a.firstSpan - b.firstSpan || a.start - b.start);
  const snippets = combined.map((c) => c.snippet);
  return {
    count: snippets.length,
    snippet: snippets[0] || "",
    snippets,
  };
}
