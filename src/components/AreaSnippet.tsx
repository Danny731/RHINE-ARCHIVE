import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PdfRect } from "../model";
import {
  areaCacheKey,
  cachedAreaDataUrl,
  renderAreaDataUrl,
} from "../area-render";

export default function AreaSnippet({
  pdf,
  page,
  rect,
  rotation = 0,
}: {
  pdf: PDFDocumentProxy;
  page: number;
  rect: PdfRect;
  rotation?: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const key = areaCacheKey(page, rect, rotation);
  const [src, setSrc] = useState<string | null>(() =>
    cachedAreaDataUrl(pdf, page, rect, rotation),
  );
  useEffect(() => {
    setSrc(cachedAreaDataUrl(pdf, page, rect, rotation));
  }, [pdf, page, rect, rotation, key]);
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisible(true);
      },
      { root: node.closest(".notes-list"), rootMargin: "120px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || src) return;
    const cached = cachedAreaDataUrl(pdf, page, rect, rotation);
    if (cached) {
      setSrc(cached);
      return;
    }
    const controller = new AbortController();
    void renderAreaDataUrl(pdf, page, rect, {
      rotation,
      priority: 2,
      signal: controller.signal,
    }).then((url) => {
      if (!controller.signal.aborted && url) setSrc(url);
    });
    return () => controller.abort();
  }, [pdf, page, rect, rotation, key, visible, src]);
  return (
    <div ref={host} className="area-snippet">
      {src ? (
        <img src={src} alt={`第 ${page} 页框选区域预览`} />
      ) : (
        <span className="area-snippet-placeholder">区域预览加载中…</span>
      )}
    </div>
  );
}
