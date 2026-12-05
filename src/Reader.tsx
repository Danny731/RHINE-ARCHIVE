import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useCallback,
  useSyncExternalStore,
  memo,
  type CSSProperties,
  type PointerEvent,
} from "react";
import {
  TextLayer,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from "pdfjs-dist";
type PageViewport = ReturnType<PDFPageProxy["getViewport"]>;
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Crop,
  Maximize,
  Minimize2,
  Minus,
  Plus,
  RotateCw,
} from "lucide-react";
import {
  clampPage,
  printedPage,
  resolvePage,
  spreadPages,
  stepSpreadPage,
  type FitMode,
  type HighlightColor,
  type MarginCrop,
  type Mark,
  type PdfRect,
  type ReadingPosition,
  type ToolMode,
  type ViewMode,
} from "./model";
import {
  destinationOffset,
  destinationTarget,
  pageSizeOf,
} from "./pdf";
import { isCropped } from "./margin-crop";
import {
  ensurePageSize,
  geometryVersion,
  subscribePageSizes,
} from "./page-geometry";
import { canvasScale, renderScheduler } from "./render-scheduler";
import { observeThumbnail } from "./visibility";
import CropPopover from "./components/CropPopover";
import InkLayer from "./components/InkLayer";
import LinkPreview from "./components/LinkPreview";
import SelectionPopover from "./components/SelectionPopover";
import { findSpanMatches } from "./search";
import { isMac, primaryKey, primaryModifier } from "./platform";
import type { InkChange, InkStroke, PenStyle } from "./ink";

type InkProps = {
  inkStrokes: InkStroke[];
  pen: PenStyle;
  onInkChange: (change: InkChange) => void;
};

const pageUsers = new WeakMap<PDFPageProxy, number>();
function croppedDimensions(
  size: { width: number; height: number },
  rotation: number,
  crop?: MarginCrop,
) {
  const fullW = rotation % 180 ? size.height : size.width;
  const fullH = rotation % 180 ? size.width : size.height;
  const leftFrac = crop?.left ?? 0;
  const rightFrac = crop?.right ?? 0;
  const topFrac = crop?.top ?? 0;
  const bottomFrac = crop?.bottom ?? 0;
  const visW = fullW * Math.max(0.4, 1 - leftFrac - rightFrac);
  const visH = fullH * Math.max(0.4, 1 - topFrac - bottomFrac);
  return { fullW, fullH, visW, visH, leftFrac, topFrac };
}
function fitScale(
  width: number,
  size: { width: number; height: number },
  rotation: number,
  crop?: MarginCrop,
) {
  const dims = croppedDimensions(size, rotation, crop);
  return Math.min(2, Math.max(0.15, (width - 48) / dims.visW));
}
function fitPageScale(
  width: number,
  height: number,
  size: { width: number; height: number },
  rotation: number,
  crop?: MarginCrop,
) {
  const dims = croppedDimensions(size, rotation, crop);
  return Math.min(
    2,
    Math.max(0.15, Math.min((width - 48) / dims.visW, (height - 76) / dims.visH)),
  );
}
function pageDisplayScale(
  zoom: number,
  fit: FitMode | undefined,
  width: number,
  height: number,
  size: { width: number; height: number },
  rotation: number,
  crop?: MarginCrop,
) {
  if (zoom) return zoom;
  return fit === "page"
    ? fitPageScale(width, height, size, rotation, crop)
    : fitScale(width, size, rotation, crop);
}
function retainPage(page: PDFPageProxy) {
  pageUsers.set(page, (pageUsers.get(page) || 0) + 1);
}
function releasePage(page: PDFPageProxy) {
  const n = Math.max(0, (pageUsers.get(page) || 1) - 1);
  pageUsers.set(page, n);
  if (!n) page.cleanup();
}
type PageProps = InkProps & {
  pdf: PDFDocumentProxy;
  number: number;
  width: number;
  height: number;
  zoom: number;
  fit?: FitMode;
  rotation: number;
  marginCrop?: MarginCrop;
  active: boolean;
  priority: number;
  tool: ToolMode;
  marks: Mark[];
  search: string;
  activeSearchMatch?: {
    page: number;
    indexOnPage: number;
    ticket?: number;
  } | null;
  onMark: (
    page: number,
    rects: PdfRect[],
    quote: string,
    kind: "highlight" | "area",
    color?: HighlightColor,
    openNotes?: boolean,
  ) => void;
  onJump: (page: number, offset?: number) => void;
  onJumpSplit?: (page: number, offset?: number) => void;
  onFocusMark: (id: string) => void;
};
function Page({
  pdf,
  number,
  width,
  height,
  zoom,
  fit,
  rotation,
  marginCrop,
  active,
  priority,
  tool,
  marks,
  search,
  activeSearchMatch,
  onMark,
  onJump,
  onJumpSplit,
  onFocusMark,
  inkStrokes,
  pen,
  onInkChange,
}: PageProps) {
  const holder = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const canvasHost = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const size = pageSizeOf(pdf, number);
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [links, setLinks] = useState<{ rect: PdfRect; dest: unknown }[]>([]);
  const [drag, setDrag] = useState<[number, number, number, number] | null>(
    null,
  );
  const [selectionMenu, setSelectionMenu] = useState<{
    x: number;
    y: number;
    rects: PdfRect[];
    quote: string;
  } | null>(null);
  const [hoverLink, setHoverLink] = useState<{
    targetPage: number;
    offset: number | null;
    anchor: { x: number; y: number };
  } | null>(null);
  const linkHoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const linkCloseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const linkHoverToken = useRef(0);
  const drawing = useRef<[number, number] | null>(null);
  const scrolledTicket = useRef(0);
  const scale = pageDisplayScale(
    zoom,
    fit,
    width,
    height,
    size,
    rotation,
    marginCrop,
  );
  const dims = croppedDimensions(size, rotation, marginCrop);
  const pageWidth = dims.fullW * scale;
  const pageHeight = dims.fullH * scale;
  const clippedWidth = dims.visW * scale;
  const clippedHeight = dims.visH * scale;
  const offsetLeft = -dims.leftFrac * pageWidth;
  const offsetTop = -dims.topFrac * pageHeight;

  useEffect(() => {
    if (!active) {
      setReady(false);
      return;
    }
    let cancelled = false;
    let renderTask: RenderTask | undefined;
    let layer: TextLayer | undefined;
    let page: PDFPageProxy | undefined;
    const controller = new AbortController();
    const oldCanvas = document.createElement("canvas");
    oldCanvas.width = oldCanvas.height = 0;
    oldCanvas.setAttribute("aria-label", `第 ${number} 页`);
    canvasHost.current?.replaceChildren(oldCanvas);
    text.current?.replaceChildren();
    setError("");
    setReady(false);
    const work = renderScheduler.run(
      async () => {
        if (cancelled) return;
        await ensurePageSize(pdf, number);
        if (cancelled) return;
        page = await pdf.getPage(number);
        retainPage(page);
        if (cancelled || !oldCanvas || !text.current) return;
        const base = page.getViewport({ scale: 1 });
        if (base.width !== size.width || base.height !== size.height) {
          return;
        }
        const vp = page.getViewport({
          scale,
          rotation: (page.rotate + rotation) % 360,
        });
        // Use the page's intrinsic rotation when sizing pages such as landscape scans.
        setViewport(vp);
        const dpr = canvasScale(
          vp.width,
          vp.height,
          window.devicePixelRatio || 1,
        );
        oldCanvas.width = Math.max(1, Math.floor(vp.width * dpr));
        oldCanvas.height = Math.max(1, Math.floor(vp.height * dpr));
        renderTask = page.render({
          canvas: oldCanvas,
          viewport: vp,
          transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
        });
        await renderTask.promise;
        if (cancelled || !text.current) return;
        text.current.replaceChildren();
        layer = new TextLayer({
          textContentSource: page.streamTextContent(),
          container: text.current,
          viewport: vp,
        });
        await layer.render();
        const annotations = await page.getAnnotations();
        if (cancelled) return;
        setLinks(
          annotations
            .filter((a) => a.subtype === "Link" && a.dest && a.rect)
            .map((a) => ({ rect: a.rect as PdfRect, dest: a.dest })),
        );
        setReady(true);
      },
      controller.signal,
      priority,
    );
    work.catch((e) => {
      if (!cancelled && e?.name !== "RenderingCancelledException")
        setError("此页暂时无法显示，请尝试重新打开文件。");
    });
    return () => {
      cancelled = true;
      controller.abort();
      renderTask?.cancel();
      layer?.cancel();
      void work
        .catch(() => {})
        .finally(() => {
          if (page) releasePage(page);
          if (oldCanvas) {
            oldCanvas.width = 0;
            oldCanvas.height = 0;
          }
        });
    };
  }, [pdf, number, active, scale, rotation, size.width, size.height]);

  useEffect(() => {
    if (!ready || !text.current) return;
    const spans = [...text.current.querySelectorAll("span")];
    const { matchSpans, hitSpans } = findSpanMatches(
      spans.map((el) => el.textContent || ""),
      search,
    );
    const activeIndex =
      activeSearchMatch?.page === number ? activeSearchMatch.indexOnPage : -1;
    const activeGroup = new Set(
      activeIndex >= 0 ? matchSpans[activeIndex] || [] : [],
    );
    let firstActive: HTMLElement | undefined;
    spans.forEach((el, index) => {
      const isHit = hitSpans.has(index);
      const isActive = activeGroup.has(index);
      el.classList.toggle("search-hit", isHit);
      el.classList.toggle("search-hit-active", isActive);
      if (isActive && !firstActive) firstActive = el;
    });
    if (
      firstActive &&
      activeSearchMatch?.ticket &&
      activeSearchMatch.ticket !== scrolledTicket.current
    ) {
      scrolledTicket.current = activeSearchMatch.ticket;
      firstActive.scrollIntoView({ block: "nearest" });
    }
  }, [
    search,
    ready,
    activeSearchMatch?.page,
    activeSearchMatch?.indexOnPage,
    activeSearchMatch?.ticket,
    number,
  ]);

  useEffect(() => {
    if (tool !== "select" || !ready) {
      setSelectionMenu(null);
      return;
    }
    if (!selectionMenu) return;
    const clearIfCollapsed = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        setSelectionMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectionMenu(null);
    };
    document.addEventListener("selectionchange", clearIfCollapsed);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("selectionchange", clearIfCollapsed);
      window.removeEventListener("keydown", onKey);
    };
  }, [tool, ready, selectionMenu]);

  useEffect(() => {
    if (tool !== "select" || !active) {
      setHoverLink(null);
      if (linkHoverTimer.current) clearTimeout(linkHoverTimer.current);
      if (linkCloseTimer.current) clearTimeout(linkCloseTimer.current);
      linkHoverToken.current++;
    }
  }, [tool, active]);

  useEffect(
    () => () => {
      if (linkHoverTimer.current) clearTimeout(linkHoverTimer.current);
      if (linkCloseTimer.current) clearTimeout(linkCloseTimer.current);
      linkHoverToken.current++;
    },
    [],
  );

  function pageRect(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
  ): PdfRect | null {
    if (!viewport || !surface.current) return null;
    const b = surface.current.getBoundingClientRect();
    const p1 = viewport.convertToPdfPoint(
      ((x1 - b.left) * viewport.width) / b.width,
      ((y1 - b.top) * viewport.height) / b.height,
    );
    const p2 = viewport.convertToPdfPoint(
      ((x2 - b.left) * viewport.width) / b.width,
      ((y2 - b.top) * viewport.height) / b.height,
    );
    return [p1[0], p1[1], p2[0], p2[1]];
  }
  function selectionData() {
    if (!holder.current || !surface.current || !text.current || !ready)
      return null;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount)
      return null;
    const range = selection.getRangeAt(0);
    if (!text.current.contains(range.commonAncestorContainer)) return null;
    const quote = selection.toString();
    if (!quote.trim()) return null;
    const bounds = surface.current.getBoundingClientRect();
    const clip = holder.current.getBoundingClientRect();
    const rects = [...range.getClientRects()]
      .filter(
        (r) =>
          r.width > 1 &&
          r.height > 1 &&
          r.top >= bounds.top - 1 &&
          r.bottom <= bounds.bottom + 1 &&
          r.left >= bounds.left - 1 &&
          r.right <= bounds.right + 1,
      )
      .map((r) => pageRect(r.left, r.top, r.right, r.bottom))
      .filter((r): r is PdfRect => !!r);
    if (!rects.length) return null;
    const box = range.getBoundingClientRect();
    return { selection, rects, quote, bounds: clip, box };
  }
  function handleMouseUp() {
    if (tool === "highlight") {
      const data = selectionData();
      if (!data) return;
      onMark(number, data.rects, data.quote, "highlight");
      data.selection.removeAllRanges();
      return;
    }
    if (tool === "select") {
      const data = selectionData();
      if (!data) {
        setSelectionMenu(null);
        return;
      }
      const centerX = (data.box.left + data.box.right) / 2 - data.bounds.left;
      const topY = data.box.top - data.bounds.top;
      const x = Math.max(92, Math.min(Math.max(92, clippedWidth - 92), centerX));
      const y =
        topY >= 46
          ? topY - 40
          : Math.min(clippedHeight - 36, data.box.bottom - data.bounds.top + 8);
      setSelectionMenu({ x, y, rects: data.rects, quote: data.quote });
    }
  }
  function point(e: PointerEvent) {
    const b = surface.current!.getBoundingClientRect();
    return [
      Math.min(b.width, Math.max(0, e.clientX - b.left)),
      Math.min(b.height, Math.max(0, e.clientY - b.top)),
    ] as [number, number];
  }
  function areaStart(e: PointerEvent) {
    if (tool !== "area" || !viewport) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = point(e);
    setDrag([...drawing.current, ...drawing.current]);
  }
  function areaMove(e: PointerEvent) {
    if (drawing.current) setDrag([...drawing.current, ...point(e)]);
  }
  function areaEnd(e: PointerEvent) {
    if (!drawing.current || !surface.current) return;
    const [x, y] = drawing.current;
    const [ex, ey] = point(e);
    drawing.current = null;
    setDrag(null);
    const b = surface.current.getBoundingClientRect();
    if (Math.abs(ex - x) < 5 || Math.abs(ey - y) < 5) return;
    const rect = pageRect(b.left + x, b.top + y, b.left + ex, b.top + ey);
    if (rect) onMark(number, [rect], "", "area");
  }
  function scheduleLinkPreview(dest: unknown, linkEl: HTMLElement) {
    if (linkCloseTimer.current) clearTimeout(linkCloseTimer.current);
    if (linkHoverTimer.current) clearTimeout(linkHoverTimer.current);
    const clip = holder.current?.getBoundingClientRect();
    if (!clip) return;
    const rect = linkEl.getBoundingClientRect();
    const anchor = {
      x: rect.left - clip.left + rect.width / 2,
      y: rect.top - clip.top,
    };
    const token = ++linkHoverToken.current;
    linkHoverTimer.current = setTimeout(() => {
      void (async () => {
        const target = await destinationTarget(pdf, dest);
        if (!target || linkHoverToken.current !== token) return;
        const offset = await destinationOffset(pdf, target).catch(() => null);
        if (linkHoverToken.current !== token) return;
        setHoverLink({ targetPage: target.page, offset, anchor });
      })().catch(() => {});
    }, 140);
  }
  function scheduleLinkClose() {
    if (linkHoverTimer.current) clearTimeout(linkHoverTimer.current);
    linkHoverToken.current++;
    if (linkCloseTimer.current) clearTimeout(linkCloseTimer.current);
    linkCloseTimer.current = setTimeout(() => setHoverLink(null), 160);
  }
  function rectStyle(rect: PdfRect): CSSProperties {
    if (!viewport) return {};
    const [x1, y1] = viewport.convertToViewportPoint(rect[0], rect[1]);
    const [x2, y2] = viewport.convertToViewportPoint(rect[2], rect[3]);
    return {
      left: `${(Math.min(x1, x2) / viewport.width) * 100}%`,
      top: `${(Math.min(y1, y2) / viewport.height) * 100}%`,
      width: `${(Math.abs(x2 - x1) / viewport.width) * 100}%`,
      height: `${(Math.abs(y2 - y1) / viewport.height) * 100}%`,
    };
  }
  return (
    <>
      <div
        ref={holder}
        className={`pdf-page tool-${tool}`}
        style={
          {
            width: clippedWidth,
            height: clippedHeight,
            "--scale-factor": scale,
            "--total-scale-factor": scale * (viewport?.userUnit || 1),
          } as CSSProperties
        }
        onMouseUp={handleMouseUp}
      >
        <div
          ref={surface}
          className="page-surface"
          style={{
            width: pageWidth,
            height: pageHeight,
            left: offsetLeft,
            top: offsetTop,
          }}
        >
          {active && (
            <>
              <div className="canvas-host" ref={canvasHost} />
              <div ref={text} className="textLayer" />
              <div className="mark-layer">
                {marks
                  .filter((m) => m.page === number)
                  .flatMap((m) =>
                    m.rects.map((r, i) => (
                      <button
                        key={`${m.id}-${i}`}
                        title={m.note || m.quote || "区域标注"}
                        className={`pdf-mark ${m.kind}${m.color && m.color !== "yellow" ? ` color-${m.color}` : ""}`}
                        style={rectStyle(r)}
                        onClick={() => onFocusMark(m.id)}
                      />
                    )),
                  )}
              </div>
              {ready && viewport && (
                <InkLayer
                  key={`${tool}:${viewport.transform.join(",")}`}
                  viewport={viewport}
                  page={number}
                  tool={tool}
                  pen={pen}
                  strokes={inkStrokes.filter((s) => s.page === number)}
                  onChange={onInkChange}
                />
              )}
              {tool === "select" &&
                links.map((l, i) => (
                  <button
                    key={i}
                    className="pdf-link"
                    aria-label="跳转到文内引用"
                    title={`${primaryKey} + 点击可分屏打开`}
                    style={rectStyle(l.rect)}
                    onMouseEnter={(e) =>
                      scheduleLinkPreview(l.dest, e.currentTarget)
                    }
                    onMouseLeave={scheduleLinkClose}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      void (async () => {
                        const target = await destinationTarget(pdf, l.dest);
                        if (!target) return;
                        const offset = await destinationOffset(
                          pdf,
                          target,
                        ).catch(() => null);
                        setHoverLink(null);
                        if (primaryModifier(e) && onJumpSplit) {
                          onJumpSplit(target.page, offset ?? undefined);
                        } else {
                          onJump(target.page, offset ?? undefined);
                        }
                      })().catch(() => {});
                    }}
                  />
                ))}
              {tool === "area" && (
                <div
                  className="area-layer"
                  onPointerDown={areaStart}
                  onPointerMove={areaMove}
                  onPointerUp={areaEnd}
                  onPointerCancel={() => {
                    drawing.current = null;
                    setDrag(null);
                  }}
                >
                  {drag && (
                    <div
                      className="area-preview"
                      style={{
                        left: Math.min(drag[0], drag[2]),
                        top: Math.min(drag[1], drag[3]),
                        width: Math.abs(drag[2] - drag[0]),
                        height: Math.abs(drag[3] - drag[1]),
                      }}
                    />
                  )}
                </div>
              )}
            </>
          )}
        </div>
        {!ready && (
          <div className="page-placeholder">{error || `第 ${number} 页`}</div>
        )}
      </div>
      {tool === "select" && selectionMenu && (
        <SelectionPopover
          x={selectionMenu.x}
          y={selectionMenu.y}
          onHighlight={(color, openNotes) => {
            onMark(
              number,
              selectionMenu.rects,
              selectionMenu.quote,
              "highlight",
              color,
              openNotes,
            );
            window.getSelection()?.removeAllRanges();
            setSelectionMenu(null);
          }}
          onCopy={() => {
            void navigator.clipboard
              ?.writeText(selectionMenu.quote)
              .catch(() => {});
            window.getSelection()?.removeAllRanges();
            setSelectionMenu(null);
          }}
        />
      )}
      {tool === "select" && hoverLink && (
        <LinkPreview
          pdf={pdf}
          targetPage={hoverLink.targetPage}
          offset={hoverLink.offset}
          anchor={hoverLink.anchor}
          containerWidth={clippedWidth}
          containerHeight={clippedHeight}
          onPointerEnter={() => {
            if (linkCloseTimer.current) clearTimeout(linkCloseTimer.current);
          }}
          onPointerLeave={scheduleLinkClose}
          onJump={() => {
            setHoverLink(null);
            onJump(hoverLink.targetPage, hoverLink.offset ?? undefined);
          }}
          onSplitJump={
            onJumpSplit
              ? () => {
                  setHoverLink(null);
                  onJumpSplit(
                    hoverLink.targetPage,
                    hoverLink.offset ?? undefined,
                  );
                }
              : undefined
          }
        />
      )}
      <span className="page-caption">{number}</span>
    </>
  );
}

// Distant pages retain exact layout geometry without mounting render effects,
// text selection, links, annotation handlers and local React state for every page.
const PageSlot = memo(
  function PageSlot(props: PageProps & { geometry: number }) {
    const size = pageSizeOf(props.pdf, props.number);
    const scale = pageDisplayScale(
      props.zoom,
      props.fit,
      props.width,
      props.height,
      size,
      props.rotation,
      props.marginCrop,
    );
    const dims = croppedDimensions(size, props.rotation, props.marginCrop);
    return (
      <div
        className={`page-wrap${props.active ? "" : " page-slot-placeholder"}`}
        data-page={props.number}
      >
        {props.active ? (
          <Page {...props} />
        ) : (
          <>
            <div
              className="pdf-page"
              style={{
                width: dims.visW * scale,
                height: dims.visH * scale,
              }}
            >
              <div className="page-placeholder">第 {props.number} 页</div>
            </div>
            <span className="page-caption">{props.number}</span>
          </>
        )}
      </div>
    );
  },
  (a, b) =>
    !a.active &&
    !b.active &&
    a.pdf === b.pdf &&
    a.number === b.number &&
    a.width === b.width &&
    a.height === b.height &&
    a.zoom === b.zoom &&
    a.fit === b.fit &&
    a.rotation === b.rotation &&
    a.marginCrop === b.marginCrop &&
    a.geometry === b.geometry,
);

const noMarks: Mark[] = [],
  noInk: InkStroke[] = [];
function byPage<T extends { page: number }>(items: T[]) {
  const map = new Map<number, T[]>();
  for (const item of items) {
    const page = map.get(item.page);
    if (page) page.push(item);
    else map.set(item.page, [item]);
  }
  return map;
}

type ReaderProps = InkProps & {
  pdf: PDFDocumentProxy;
  position: ReadingPosition;
  mode: ViewMode;
  marks: Mark[];
  tool: ToolMode;
  labels: string[] | null;
  pageOffset: number;
  search: string;
  activeSearchMatch?: {
    page: number;
    indexOnPage: number;
    ticket?: number;
  } | null;
  spreadCover?: boolean;
  onToggleSpreadCover?: () => void;
  marginCrop?: MarginCrop;
  onMarginCrop?: (crop?: MarginCrop) => void;
  jumpTicket: number;
  secondary?: boolean;
  keyboardZoomActive: boolean;
  onActivate: () => void;
  onPosition: (p: ReadingPosition) => void;
  onNavigate: (page: number, offset?: number) => void;
  onJumpSplit?: (page: number, offset?: number) => void;
  onMark: PageProps["onMark"];
  onFocusMark: (id: string) => void;
};
export default function Reader({
  pdf,
  position,
  mode,
  marks,
  tool,
  labels,
  pageOffset,
  search,
  activeSearchMatch,
  spreadCover = false,
  onToggleSpreadCover,
  marginCrop,
  onMarginCrop,
  jumpTicket,
  secondary,
  keyboardZoomActive,
  onActivate,
  onPosition,
  onNavigate,
  onJumpSplit,
  onMark,
  onFocusMark,
  inkStrokes,
  pen,
  onInkChange,
}: ReaderProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const cropWrapRef = useRef<HTMLDivElement>(null);
  const [cropOpen, setCropOpen] = useState(false);
  const pinch = useRef<{ scale: number; zoom: number } | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 700, height: 800 });
  const width = viewportSize.width;
  const height = viewportSize.height;
  const measureRef = useRef<() => void>(() => {});
  const geometry = useSyncExternalStore(
    useCallback(
      (listener) =>
        subscribePageSizes(pdf, () => {
          measureRef.current();
          listener();
        }),
      [pdf],
    ),
    useCallback(() => geometryVersion(pdf), [pdf]),
  );
  const pageMarks = useMemo(() => byPage(marks), [marks]);
  const pageInk = useMemo(() => byPage(inkStrokes), [inkStrokes]);
  const [active, setActive] = useState<Set<number>>(new Set([position.page]));
  const [pageInput, setPageInput] = useState("");
  const [pageError, setPageError] = useState(false);
  const pos = useRef(position);
  pos.current = position;
  const onPos = useRef(onPosition);
  onPos.current = onPosition;
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const restored = useRef(false);
  const zoomScrollLeft = useRef<number | null>(null);
  useEffect(() => {
    setPageInput(printedPage(position.page, pageOffset, labels));
    setPageError(false);
  }, [position.page, pageOffset, labels]);
  useEffect(() => {
    if (!scroller.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let initial = true;
    const ro = new ResizeObserver((e) => {
      const next = {
        width: Math.round(e[0].contentRect.width),
        height: Math.round(e[0].contentRect.height),
      };
      if (timer) clearTimeout(timer);
      const apply = () =>
        setViewportSize((old) =>
          old.width === next.width && old.height === next.height ? old : next,
        );
      if (initial) {
        initial = false;
        apply();
      } else timer = setTimeout(apply, 100);
    });
    ro.observe(scroller.current);
    return () => {
      ro.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, []);
  const pages =
    mode === "continuous"
      ? Array.from({ length: pdf.numPages }, (_, i) => i + 1)
      : mode === "spread"
        ? spreadPages(position.page, pdf.numPages, spreadCover)
        : [position.page];
  const pageKey = mode === "continuous" ? "all" : pages.join(",");
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const visible = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const n = Number((e.target as HTMLElement).dataset.page);
          if (e.isIntersecting) visible.add(n);
          else visible.delete(n);
        }
        setActive((old) =>
          old.size === visible.size && [...old].every((n) => visible.has(n))
            ? old
            : new Set(visible),
        );
      },
      { root, rootMargin: "700px 200px", threshold: 0 },
    );
    root.querySelectorAll(".page-wrap").forEach((p) => observer.observe(p));
    return () => observer.disconnect();
  }, [pdf, pageKey, mode, width, position.fit === "page" ? height : 0]);
  useLayoutEffect(() => {
    const root = scroller.current;
    if (!root) return;
    restored.current = false;
    if (scrollTimer.current) clearTimeout(scrollTimer.current);
    const target = { ...pos.current };
    const el = root.querySelector<HTMLElement>(`[data-page="${target.page}"]`);
    if (el) {
      const pageHeight =
        el.querySelector<HTMLElement>(".pdf-page")?.offsetHeight ||
        el.offsetHeight;
      root.scrollTop = el.offsetTop + target.offset * pageHeight - 24;
      root.scrollLeft = zoomScrollLeft.current ?? 0;
    }
    zoomScrollLeft.current = null;
    const frame = requestAnimationFrame(() => {
      restored.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [
    pdf,
    jumpTicket,
    mode,
    width,
    position.fit === "page" ? height : 0,
    position.zoom,
    position.fit,
    position.rotation,
    marginCrop,
    geometry,
  ]);
  useEffect(() => {
    if (!cropOpen) return;
    const onPointerDown = (e: globalThis.PointerEvent) => {
      if (!cropWrapRef.current?.contains(e.target as Node)) setCropOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [cropOpen]);
  useEffect(
    () => () => {
      if (scrollTimer.current) clearTimeout(scrollTimer.current);
    },
    [],
  );
  function measureScroll() {
    const root = scroller.current;
    if (!root || !restored.current) return;
    const top = root.scrollTop + 40;
    const elements = [...root.querySelectorAll<HTMLElement>(".page-wrap")];
    let found = elements[0];
    for (const el of elements) {
      if (el.offsetTop <= top) found = el;
      else break;
    }
    if (!found) return;
    const next = {
      ...pos.current,
      page: mode === "spread" ? pos.current.page : Number(found.dataset.page),
      offset: Math.max(
        0,
        Math.min(
          1,
          (root.scrollTop - found.offsetTop + 24) /
            (found.querySelector<HTMLElement>(".pdf-page")?.offsetHeight ||
              found.offsetHeight),
        ),
      ),
    };
    if (
      next.page !== pos.current.page ||
      Math.abs(next.offset - pos.current.offset) > 0.002
    ) {
      pos.current = next;
      onPos.current(next);
    }
  }
  function onScroll() {
    if (!restored.current) return;
    if (scrollTimer.current) clearTimeout(scrollTimer.current);
    scrollTimer.current = setTimeout(measureScroll, 100);
  }
  measureRef.current = measureScroll;
  useEffect(() => {
    window.addEventListener("rhine-archive:flush-position", measureScroll);
    return () =>
      window.removeEventListener("rhine-archive:flush-position", measureScroll);
  });
  function submitPage() {
    const p = resolvePage(pageInput, pdf.numPages, pageOffset, labels);
    if (p) onNavigate(p);
    else setPageError(true);
  }
  function changeZoom(direction: number) {
    // Capture scrolling that has not reached the debounced position saver yet.
    measureScroll();
    const current = pos.current;
    const scale = pageDisplayScale(
      current.zoom,
      current.fit,
      mode === "spread" ? width / 2 : width,
      height,
      pageSizeOf(pdf, current.page),
      current.rotation,
      marginCrop,
    );
    const zoom = Math.min(
      3,
      Math.max(0.25, Math.round((scale + direction * 0.1) * 100) / 100),
    );
    if (direction < 0 && zoom >= scale) return;
    if (zoom === current.zoom) return;
    zoomScrollLeft.current =
      ((scroller.current?.scrollLeft || 0) * zoom) / scale;
    const next: ReadingPosition = {
      page: current.page,
      offset: current.offset,
      zoom,
      rotation: current.rotation,
    };
    pos.current = next;
    onPos.current(next);
  }
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const keydown = (event: KeyboardEvent) => {
      if (
        !keyboardZoomActive ||
        event.defaultPrevented ||
        event.isComposing ||
        !primaryModifier(event) ||
        event.altKey
      )
        return;
      const direction =
        ["+", "="].includes(event.key) || event.code === "NumpadAdd"
          ? 1
          : event.key === "-" || event.code === "NumpadSubtract"
            ? -1
            : 0;
      if (!direction) return;
      event.preventDefault();
      changeZoom(direction);
    };
    const wheel = (event: WheelEvent) => {
      if (
        event.altKey ||
        !(primaryModifier(event) || (isMac && event.ctrlKey && !event.metaKey))
      )
        return;
      // A non-passive native listener prevents WebView/browser-wide zoom.
      event.preventDefault();
      if (!event.deltaY) return;
      onActivate();
      changeZoom(event.deltaY < 0 ? 1 : -1);
    };
    window.addEventListener("keydown", keydown);
    root.addEventListener("wheel", wheel, { passive: false });
    // Safari/WKWebView emits gesture events for trackpad pinches. Keep zoom
    // scoped to this PDF, rather than changing the scale of the whole app.
    const gesture = (event: Event) => {
      const scale = (event as Event & { scale: number }).scale;
      if (!isMac || !Number.isFinite(scale) || scale <= 0) return;
      event.preventDefault();
      if (event.type === "gestureend") {
        pinch.current = null;
        return;
      }
      if (event.type === "gesturestart") {
        measureScroll();
        onActivate();
        const current = pos.current;
        pinch.current = {
          scale,
          zoom: pageDisplayScale(
            current.zoom,
            current.fit,
            mode === "spread" ? width / 2 : width,
            height,
            pageSizeOf(pdf, current.page),
            current.rotation,
            marginCrop,
          ),
        };
      } else if (pinch.current) {
        const zoom = Math.min(
          3,
          Math.max(
            0.25,
            Math.round(
              ((pinch.current.zoom * scale) / pinch.current.scale) * 100,
            ) / 100,
          ),
        );
        if (Math.abs(zoom - pos.current.zoom) < 0.02) return;
        const previous = pos.current.zoom || pinch.current.zoom;
        zoomScrollLeft.current = ((root.scrollLeft || 0) * zoom) / previous;
        const next: ReadingPosition = {
          page: pos.current.page,
          offset: pos.current.offset,
          zoom,
          rotation: pos.current.rotation,
        };
        pos.current = next;
        onPos.current(next);
      }
    };
    for (const name of ["gesturestart", "gesturechange", "gestureend"])
      root.addEventListener(name, gesture, { passive: false });
    return () => {
      window.removeEventListener("keydown", keydown);
      root.removeEventListener("wheel", wheel);
      for (const name of ["gesturestart", "gesturechange", "gestureend"])
        root.removeEventListener(name, gesture);
    };
  });
  const zoomLabel = position.zoom
    ? `${Math.round(position.zoom * 100)}%`
    : position.fit === "page"
      ? "适合整页"
      : "适合宽度";
  return (
    <section
      className={`reader-pane ${secondary ? "secondary" : ""}`}
      aria-label={secondary ? "对照阅读区" : "主阅读区"}
      onPointerDownCapture={onActivate}
      onFocusCapture={onActivate}
    >
      <div className="pane-toolbar">
        {secondary && (
          <span className="compare-label">
            <Columns2 size={14} />
            对照
          </span>
        )}
        <button
          className="icon-button"
          title="上一页"
          aria-label={secondary ? "对照上一页" : "上一页"}
          disabled={position.page <= 1}
          onClick={() =>
            onNavigate(
              mode === "spread"
                ? stepSpreadPage(position.page, -1, pdf.numPages, spreadCover)
                : clampPage(position.page - 1, pdf.numPages),
            )
          }
        >
          <ChevronLeft size={17} />
        </button>
        <form
          className="page-control"
          onSubmit={(e) => {
            e.preventDefault();
            submitPage();
          }}
        >
          <input
            aria-label={secondary ? "对照页码" : "页码"}
            className={pageError ? "invalid" : ""}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            onBlur={() => {
              if (pageError) {
                setPageInput(printedPage(position.page, pageOffset, labels));
                setPageError(false);
              }
            }}
          />
          <span title="PDF 文件总页数">/ {pdf.numPages}</span>
        </form>
        <button
          className="icon-button"
          title="下一页"
          aria-label={secondary ? "对照下一页" : "下一页"}
          disabled={position.page >= pdf.numPages}
          onClick={() =>
            onNavigate(
              mode === "spread"
                ? stepSpreadPage(position.page, 1, pdf.numPages, spreadCover)
                : clampPage(position.page + 1, pdf.numPages),
            )
          }
        >
          <ChevronRight size={17} />
        </button>
        <span className="toolbar-divider" />
        <button
          className="icon-button"
          title={`缩小（${primaryKey} + -）`}
          aria-label={secondary ? "对照缩小" : "缩小"}
          onClick={() => changeZoom(-1)}
        >
          <Minus size={15} />
        </button>
        <button
          className="zoom-button"
          title="点击适合宽度"
          onClick={() =>
            onPosition({
              page: position.page,
              offset: position.offset,
              zoom: 0,
              rotation: position.rotation,
            })
          }
        >
          {zoomLabel}
        </button>
        <button
          className="icon-button"
          title={`放大（${primaryKey} + +）`}
          aria-label={secondary ? "对照放大" : "放大"}
          onClick={() => changeZoom(1)}
        >
          <Plus size={15} />
        </button>
        <button
          className={`icon-button optional-tool ${!position.zoom && position.fit !== "page" ? "active" : ""}`}
          title="适合宽度"
          onClick={() =>
            onPosition({
              page: position.page,
              offset: position.offset,
              zoom: 0,
              rotation: position.rotation,
            })
          }
        >
          <Maximize size={15} />
        </button>
        <button
          className={`icon-button optional-tool ${!position.zoom && position.fit === "page" ? "active" : ""}`}
          title="适合整页"
          aria-label={secondary ? "对照适合整页" : "适合整页"}
          onClick={() =>
            onPosition({
              page: position.page,
              offset: position.offset,
              zoom: 0,
              rotation: position.rotation,
              fit: "page",
            })
          }
        >
          <Minimize2 size={15} />
        </button>
        {mode === "spread" && onToggleSpreadCover && (
          <button
            className={`icon-button optional-tool ${spreadCover ? "active" : ""}`}
            title="首页单独作为封面"
            aria-label={
              secondary ? "对照首页单独作为封面" : "首页单独作为封面"
            }
            aria-pressed={spreadCover}
            onClick={onToggleSpreadCover}
          >
            <BookOpen size={15} />
          </button>
        )}
        <button
          className="icon-button optional-tool"
          title="旋转页面"
          onClick={() =>
            onPosition({
              ...position,
              rotation: (position.rotation + 90) % 360,
            })
          }
        >
          <RotateCw size={15} />
        </button>
        {onMarginCrop && (
          <div className="crop-control-wrap" ref={cropWrapRef}>
            <button
              className={`icon-button optional-tool ${cropOpen || isCropped(marginCrop) ? "active" : ""}`}
              title="裁切白边"
              aria-label={secondary ? "对照裁切白边" : "裁切白边"}
              aria-expanded={cropOpen}
              onClick={() => setCropOpen((v) => !v)}
            >
              <Crop size={15} />
            </button>
            {cropOpen && (
              <CropPopover
                pdf={pdf}
                currentPage={position.page}
                rotation={position.rotation}
                crop={marginCrop}
                onChange={onMarginCrop}
                onClose={() => setCropOpen(false)}
              />
            )}
          </div>
        )}
      </div>
      <div
        className={`reader-scroll mode-${mode}`}
        ref={scroller}
        onScroll={onScroll}
      >
        <div className="page-stack">
          {pages.map((n) => (
            <PageSlot
              key={`${pdf.fingerprints[0]}-${n}`}
              pdf={pdf}
              number={n}
              width={mode === "spread" ? width / 2 : width}
              height={height}
              zoom={position.zoom}
              fit={position.fit}
              rotation={position.rotation}
              marginCrop={marginCrop}
              active={active.has(n)}
              priority={n === position.page ? 0 : 1}
              geometry={geometry}
              tool={tool}
              marks={pageMarks.get(n) || noMarks}
              inkStrokes={pageInk.get(n) || noInk}
              pen={pen}
              onInkChange={onInkChange}
              search={search}
              activeSearchMatch={activeSearchMatch}
              onMark={onMark}
              onJump={onNavigate}
              onJumpSplit={onJumpSplit}
              onFocusMark={onFocusMark}
            />
          ))}
        </div>
      </div>
      <div className="pane-footer">
        <span>
          文件第 {position.page} 页
          {(pageOffset !== 0 || labels) &&
            ` · 书页 ${printedPage(position.page, pageOffset, labels)}`}
        </span>
        <span>
          {tool === "highlight"
            ? "拖选文字即可高亮"
            : tool === "area"
              ? "拖动框选图表或扫描文字"
              : tool === "pen"
                ? "手写批注 · 抬笔后自动保存"
                : tool === "eraser"
                  ? `整笔擦除 · ${primaryKey} + Z 撤销`
                  : `选择文字 · ${primaryKey} + C 复制`}
        </span>
      </div>
    </section>
  );
}

function Thumbnail({
  pdf,
  page,
  current,
  onNavigate,
}: {
  pdf: PDFDocumentProxy;
  page: number;
  current: boolean;
  onNavigate: (p: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [height, setHeight] = useState(155);
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    return observeThumbnail(node, setVisible);
  }, []);
  useEffect(() => {
    if (!visible || !host.current) return;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 0;
    host.current.replaceChildren(canvas);
    let cancelled = false;
    let task: RenderTask | undefined;
    let pdfPage: PDFPageProxy | undefined;
    const controller = new AbortController();
    const work = renderScheduler.run(
      async () => {
        if (cancelled) return;
        pdfPage = await pdf.getPage(page);
        retainPage(pdfPage);
        if (cancelled) return;
        const original = pdfPage.getViewport({ scale: 1 });
        const viewport = pdfPage.getViewport({ scale: 120 / original.width });
        setHeight(viewport.height);
        canvas.width = Math.ceil(viewport.width * 1.5);
        canvas.height = Math.ceil(viewport.height * 1.5);
        task = pdfPage.render({
          canvas,
          viewport,
          transform: [1.5, 0, 0, 1.5, 0, 0],
        });
        await task.promise;
      },
      controller.signal,
      2,
    );
    void work.catch(() => {});
    return () => {
      cancelled = true;
      controller.abort();
      task?.cancel();
      void work
        .catch(() => {})
        .finally(() => {
          canvas.width = 0;
          canvas.height = 0;
          if (pdfPage) releasePage(pdfPage);
        });
    };
  }, [pdf, page, visible]);
  return (
    <button
      className={`thumbnail ${current ? "current" : ""}`}
      onClick={() => onNavigate(page)}
      aria-label={`跳到第 ${page} 页`}
    >
      <div ref={host} style={{ height }} />
      <span>{page}</span>
    </button>
  );
}
export function Thumbnails({
  pdf,
  current,
  onNavigate,
}: {
  pdf: PDFDocumentProxy;
  current: number;
  onNavigate: (p: number) => void;
}) {
  return (
    <div className="thumbnails">
      {Array.from({ length: pdf.numPages }, (_, i) => (
        <Thumbnail
          key={i}
          pdf={pdf}
          page={i + 1}
          current={current === i + 1}
          onNavigate={onNavigate}
        />
      ))}
    </div>
  );
}
