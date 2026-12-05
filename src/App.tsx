import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFDocumentLoadingTask } from "pdfjs-dist";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowLeft,
  ArrowUpRight,
  Bookmark,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  FileCode2,
  FileOutput,
  FileText,
  Highlighter,
  History,
  Keyboard,
  List,
  LoaderCircle,
  MessageSquare,
  Moon,
  MousePointer2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  PenLine,
  Plus,
  Scan,
  ScanText,
  Search,
  Settings2,
  ShieldCheck,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import Reader, { Thumbnails } from "./Reader";
import AreaSnippet from "./components/AreaSnippet";
import InkToolbar from "./components/InkToolbar";
import {
  InkHistory,
  applyInkChange,
  type InkChange,
  type PenStyle,
} from "./ink";
import OutlinePanel from "./components/OutlinePanel";
import { identifyBook } from "./book-identity";
import UpdatePanel from "./components/UpdatePanel";
import { version as appVersion } from "../package.json";
import Bookshelf from "./components/Bookshelf";
import BuildDetails from "./components/BuildDetails";
import ReaderMenu from "./components/ReaderMenu";
import { renderCover } from "./covers";
import { cachedCover, coverKey } from "./cover-cache";
import BackupPanel, { type BackupPreview } from "./components/BackupPanel";
import ErrorNotice from "./components/ErrorNotice";
import {
  describeFailure,
  type Failure,
  type FailureOperation,
} from "./diagnostics";
import { BACKUP_LIMIT } from "./backup-store";
import {
  isMac,
  primaryKey,
  primaryModifier,
  textInputFocused,
  zoomGestureHint,
} from "./platform";
import {
  BRAND_NAME,
  BRAND_ENGLISH,
  BRAND_TITLE,
  EXPORT_PREFIX,
} from "./branding";
import { addToCollection } from "./shelf";
import { documentSignature } from "./toc/generate";
import type { TocTarget } from "./toc/types";
import {
  clampPage,
  emptyLibrary,
  HIGHLIGHT_COLORS,
  initialPosition,
  mergeLibraries,
  printedPage,
  stepSpreadPage,
  validateLibrary,
  type Book,
  type HighlightColor,
  type Library,
  type Mark,
  type PdfRect,
  type ToolMode,
  type ViewMode,
} from "./model";
import {
  cacheFile,
  desktop,
  exportText,
  exportPdf,
  loadLibrary,
  pickPdf,
  pickPdfs,
  readPdf,
  saveLibrary,
  restoreLibrary,
  readStoredLibrary,
  createBackup,
} from "./storage";
import {
  cachePageSizes,
  loadPdf,
  outlineOf,
  resolveDesktopPdfSource,
  type PdfStreamSource,
} from "./pdf";
import {
  buildMarkdownNotes,
  buildRichNotesHtml,
  collectAreaImagesForExport,
} from "./export-notes";
import { renderAreaDataUrl } from "./area-render";
import { recognizeDataUrl } from "./ocr";
import { normalizeMarginCrop } from "./margin-crop";
import { PRESET_TAGS, toggleNoteTag } from "./notes-center";
import { readPdfText } from "./pdf-text";
import { searchPageItems } from "./search";
import { useDocumentPool, type PasswordRequest } from "./useDocumentPool";
import WorkspaceView, {
  type WorkspaceAction,
} from "./components/WorkspaceView";
import {
  activeReaderTab,
  emptyWorkspace,
  openReaderTab,
  selectReaderTab,
  closeReaderTab,
  moveReaderTab,
  splitReaderTab,
  mergeReaderGroups,
  patchReaderTab,
  type Workspace,
  type ReaderTab,
} from "./workspace";

type SearchResult = { page: number; text: string; count: number };
type SearchMatch = { page: number; indexOnPage: number };
type LeftTab = "outline" | "bookmarks" | "search" | "pages";
const uid = () => crypto.randomUUID();
const cleanName = (s: string) => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
function Brand() {
  return (
    <div className="brand">
      <img
        className="brand-logo"
        src="/brand/rhine-lab-mark.svg"
        alt="莱茵生命 Logo"
      />
      <div className="brand-wordmark">
        <strong>{BRAND_ENGLISH}</strong>
        <small>READ / RECORD / DISCOVER</small>
      </div>
      <span className="brand-cn">{BRAND_NAME}</span>
    </div>
  );
}

export default function App() {
  const [library, setLibrary] = useState<Library>(emptyLibrary);
  const libraryRef = useRef(library);
  libraryRef.current = library;
  const [initialized, setInitialized] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [saved, setSaved] = useState<"saving" | "saved" | "error">("saved");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [recoveryPreview, setRecoveryPreview] = useState<BackupPreview | null>(
    null,
  );
  const recoveryBusy = useRef(false);
  const reportFailure = useCallback(
    (operation: FailureOperation, error: unknown) => {
      const next = describeFailure(operation, error);
      setFailure((old) =>
        old?.operation === next.operation && old.details === next.details
          ? old
          : next,
      );
    },
    [],
  );

  const pdfRef = useRef<PDFDocumentProxy | null>(null);
  const loadingTask = useRef<PDFDocumentLoadingTask | null>(null);
  const loadToken = useRef(0);
  const workspace = library.workspace || emptyWorkspace();
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const activeTab = activeReaderTab(workspace);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const bookRef = useRef<Book | undefined>(undefined);
  const selectedBook = library.books.find((b) => b.id === activeTab?.bookId);
  const otherTab = workspace.tabs.find(
    (t) =>
      t.id ===
      workspace.groups.find((g) => g.id !== workspace.activeGroupId)
        ?.activeTabId,
  );
  const openingGroup = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState("");
  const [openRequest, setOpenRequest] = useState(0);
  const drainingOpen = useRef(false);
  const openEpoch = useRef(openRequest);
  openEpoch.current = openRequest;
  const closing = useRef(false);
  const [toast, setToast] = useState<{
    text: string;
    action?: { label: string; run: () => void };
  } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(false);
  const [tab, setTab] = useState<LeftTab>("outline");
  const [tool, setTool] = useState<ToolMode>("select");
  const [pen, setPen] = useState<PenStyle>({ color: "#b44436", width: 2 });
  const inkHistory = useRef(new InkHistory());
  const [jumps, setJumps] = useState<Record<string, number>>({});
  const bumpJump = (id: string) =>
    setJumps((old) => ({ ...old, [id]: (old[id] || 0) + 1 }));
  const setJump = (_change: (n: number) => number) => {
    if (activeTab) bumpJump(activeTab.id);
  };
  const tocNavigation = useRef(0);
  const history = activeTab?.history || [];
  const query = activeTab?.query || "";
  const setQuery = (query: string) => {
    if (activeTab) modifyTab(activeTab.id, (t) => ({ ...t, query }));
  };
  const [searchMatchTicket, setSearchMatchTicket] = useState(0);
  const [ocrBusyId, setOcrBusyId] = useState<string | null>(null);
  const [searchStates, setSearchStates] = useState<
    Record<
      string,
      {
        searching: boolean;
        done: boolean;
        progress: number;
        results: SearchResult[];
        matches: SearchMatch[];
        totalMatches: number;
        activeMatch: number;
        searchedQuery: string;
      }
    >
  >({});
  const emptySearchState = {
    searching: false,
    done: false,
    progress: 0,
    results: [] as SearchResult[],
    matches: [] as SearchMatch[],
    totalMatches: 0,
    activeMatch: -1,
    searchedQuery: "",
  };
  const searchState = searchStates[activeTab?.id || ""] || emptySearchState;
  const {
    searching,
    done: searchDone,
    progress: searchProgress,
    results,
    matches: searchMatches,
    totalMatches,
    activeMatch,
    searchedQuery,
  } = searchState;
  const patchSearch = (patch: Partial<typeof searchState>) => {
    const id = activeTab?.id || "";
    setSearchStates((old) => ({
      ...old,
      [id]: {
        ...(old[id] || emptySearchState),
        ...patch,
      },
    }));
  };
  const setSearching = (searching: boolean) => patchSearch({ searching });
  const [focusedMark, setFocusedMark] = useState<string | null>(null);
  const [editingBookmark, setEditingBookmark] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const noteDraft = activeTab?.draft?.text || "";
  const setNoteDraft = (text: string) => {
    if (activeTab)
      modifyTab(activeTab.id, (t) => ({
        ...t,
        draft: text
          ? { text, page: t.draft?.page || t.position.page }
          : undefined,
      }));
  };
  const [settings, setSettings] = useState(false);
  const [missingBook, setMissingBook] = useState<Book | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const installingUpdateRef = useRef(false);
  installingUpdateRef.current = installingUpdate;
  const [pendingOutlineWork, setPendingOutlineWork] = useState(false);
  const [outlineEditing, setOutlineEditing] = useState(false);
  const outlineEditingRef = useRef(false);
  outlineEditingRef.current = outlineEditing;
  const relinkId = useRef<string | undefined>(undefined);
  const [offsetInput, setOffsetInput] = useState("");
  const [shelfView, setShelfView] = useState("all");
  const importCollectionId = useRef<string | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const [passwordRequests, setPasswordRequests] = useState<PasswordRequest[]>(
    [],
  );
  const passwordPrompt = passwordRequests[0] || null;
  const dismissPassword = (id: string) =>
    setPasswordRequests((old) => old.filter((p) => p.id !== id));
  const promptPassword = (request: PasswordRequest) =>
    setPasswordRequests((old) => [
      ...old.filter((p) => p.id !== request.id),
      request,
    ]);
  const setPasswordPrompt = (
    request: { update: (password: string) => void; wrong: boolean } | null,
  ) => {
    if (request)
      promptPassword({
        ...request,
        id: "opening",
        title: "新文件",
        cancel: () => {
          loadToken.current++;
          void loadingTask.current?.destroy().catch(() => {});
          loadingTask.current = null;
          setBusy("");
        },
      });
    else dismissPassword("opening");
  };
  const [password, setPassword] = useState("");
  const searchEpoch = useRef(0);
  const textCaches = useRef(new Map<string, Map<number, string[]>>());
  const textCache = {
    current:
      textCaches.current.get(activeTab?.bookId || "") ||
      new Map<number, string[]>(),
  };
  if (activeTab) textCaches.current.set(activeTab.bookId, textCache.current);
  const visibleIds = workspace.home
    ? []
    : workspace.groups.map(
        (g) => workspace.tabs.find((t) => t.id === g.activeTabId)!.bookId,
      );
  const pool = useDocumentPool(
    library,
    visibleIds,
    promptPassword,
    dismissPassword,
  );
  const activeDocument = activeTab
    ? pool.documents[activeTab.bookId]
    : undefined;
  const pdf = activeDocument?.pdf || null;
  const coverBook =
    selectedBook && activeDocument
      ? { ...selectedBook, documentSignature: activeDocument.signature }
      : undefined;
  const currentCoverKey = coverBook ? coverKey(coverBook) : "";
  useEffect(() => {
    if (!pdf || !coverBook) return;
    const controller = new AbortController();
    void cachedCover(currentCoverKey)
      .catch(() => undefined)
      .then((cached) => {
        if (!cached && !controller.signal.aborted)
          return renderCover(coverBook, pdf, controller.signal);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [pdf, currentCoverKey]);
  const outline = activeDocument?.outline || [];
  const labels = activeDocument?.labels || null;
  const book =
    selectedBook && activeTab
      ? {
          ...selectedBook,
          documentSignature:
            activeDocument?.signature || selectedBook.documentSignature,
          position: activeTab.position,
          mode: activeTab.mode,
          split: !!otherTab && otherTab.bookId === activeTab.bookId,
          secondary:
            otherTab?.bookId === activeTab.bookId
              ? otherTab.position
              : selectedBook.secondary,
        }
      : undefined;
  bookRef.current = book;
  pdfRef.current = pdf;
  useEffect(() => {
    document.title =
      !workspace.home && book ? `${book.title} · ${BRAND_NAME}` : BRAND_TITLE;
  }, [book?.title, workspace.home]);
  const fileInput = useRef<HTMLInputElement>(null);
  const backupInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = fileInput.current;
    const cancel = () => {
      openingGroup.current = undefined;
      importCollectionId.current = undefined;
      relinkId.current = undefined;
    };
    input?.addEventListener("cancel", cancel);
    return () => input?.removeEventListener("cancel", cancel);
  }, []);
  const initOnce = useRef(false);
  useEffect(() => {
    const signatures = new Map(
      Object.entries(pool.documents).map(([id, doc]) => [id, doc.signature]),
    );
    if (
      libraryRef.current.books.some(
        (b) =>
          signatures.has(b.id) && b.documentSignature !== signatures.get(b.id),
      )
    )
      updateLibrary((l) => ({
        ...l,
        books: l.books.map((b) =>
          signatures.has(b.id)
            ? { ...b, documentSignature: signatures.get(b.id) }
            : b,
        ),
      }));
  }, [pool.documents]);
  const notify = useCallback(
    (message: string, action?: { label: string; run: () => void }) => {
      setToast({ text: message, action });
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(
        () => setToast(null),
        action ? 7000 : 4500,
      );
    },
    [],
  );

  function updateLibrary(fn: (l: Library) => Library) {
    if (recoveryBusy.current) return;
    const next = fn(libraryRef.current);
    libraryRef.current = next;
    workspaceRef.current = next.workspace || emptyWorkspace();
    setLibrary(next);
  }
  function modifyWorkspace(fn: (w: Workspace) => Workspace) {
    updateLibrary((lib) => ({
      ...lib,
      workspace: fn(lib.workspace || emptyWorkspace()),
    }));
  }
  function modifyTab(id: string, fn: (tab: ReaderTab) => ReaderTab) {
    updateLibrary((lib) => {
      const w = lib.workspace || emptyWorkspace(),
        tab = w.tabs.find((t) => t.id === id);
      if (!tab) return lib;
      const next = fn(tab);
      return {
        ...lib,
        workspace: patchReaderTab(w, id, next),
        books: lib.books.map((b) =>
          b.id === tab.bookId
            ? { ...b, position: next.position, mode: next.mode }
            : b,
        ),
      };
    });
  }
  function updateBook(fn: (book: Book) => Book) {
    const id = activeTab?.id;
    if (!id) return;
    updateLibrary((lib) => {
      const w = lib.workspace!,
        t = w.tabs.find((tab) => tab.id === id),
        base = lib.books.find((b) => b.id === t?.bookId);
      if (!base || !t) return lib;
      const updated = fn({ ...base, position: t.position, mode: t.mode });
      return {
        ...lib,
        books: lib.books.map((b) => (b.id === base.id ? updated : b)),
        workspace: patchReaderTab(w, id, {
          position: updated.position,
          mode: updated.mode,
        }),
      };
    });
  }
  function workspaceAction(action: WorkspaceAction) {
    if (outlineEditing && action.type !== "ratio") {
      notify("请先完成或取消目录编辑/生成，再切换标签。");
      return;
    }
    const apply = (w: Workspace) =>
      action.type === "select"
        ? selectReaderTab(w, action.tabId)
        : action.type === "close"
          ? closeReaderTab(w, action.tabId)
          : action.type === "move"
            ? moveReaderTab(w, action.tabId, action.groupId, action.beforeId)
            : action.type === "split"
              ? splitReaderTab(
                  w,
                  action.tabId,
                  action.orientation,
                  action.duplicate,
                )
              : action.type === "merge"
                ? mergeReaderGroups(w)
                : action.type === "ratio"
                  ? { ...w, ratio: action.ratio }
                  : w;
    try {
      apply(workspaceRef.current);
      if (action.type !== "ratio")
        window.dispatchEvent(new Event("rhine-archive:flush-position"));
      modifyWorkspace(apply);
    } catch (error) {
      if (action.type === "close") {
        modifyWorkspace((old) => selectReaderTab(old, action.tabId));
        setRight(true);
      }
      notify(String(error));
    }
  }
  useEffect(() => {
    searchEpoch.current++;
    setEditingBookmark(null);
    setSearchStates((old) =>
      Object.fromEntries(
        Object.entries(old).map(([id, s]) => [id, { ...s, searching: false }]),
      ),
    );
  }, [activeTab?.id]);
  useEffect(() => {
    for (const id of textCaches.current.keys())
      if (!visibleIds.includes(id)) textCaches.current.delete(id);
  }, [visibleIds.join("|")]);
  const flush = useCallback(async () => {
    if (storageError || !initialized || recoveryBusy.current) return;
    window.dispatchEvent(new Event("rhine-archive:flush-position"));
    setSaved("saving");
    try {
      await saveLibrary(libraryRef.current);
      setSaved("saved");
      setFailure((current) => (current?.operation === "save" ? null : current));
    } catch (error) {
      setSaved("error");
      reportFailure("save", error);
    }
  }, [storageError, initialized, reportFailure]);
  useEffect(() => {
    if (!initialized || storageError) return;
    setSaved("saving");
    const timer = setTimeout(() => void flush(), 250);
    return () => clearTimeout(timer);
  }, [library, initialized, storageError, flush]);
  useEffect(() => {
    const save = () => {
      void flush();
    };
    window.addEventListener("pagehide", save);
    const visibility = () => {
      if (document.visibilityState === "hidden") save();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [flush]);
  useEffect(() => {
    if (!initialized || storageError) return;
    // Also checkpoint changes made near the start of an interval if the reader
    // subsequently sits idle. Storage deduplicates unchanged snapshots.
    const timer = setInterval(() => void flush(), 60_000);
    return () => clearInterval(timer);
  }, [flush, initialized, storageError]);
  useEffect(() => {
    document.documentElement.dataset.theme = library.dark ? "dark" : "light";
  }, [library.dark]);

  async function openData(
    sourceInput: Uint8Array | (PdfStreamSource & { signature: string }),
    title: string,
    path?: string,
    file?: Blob,
    source: "file" | "demo" = "file",
    expectedId?: string,
    collectionId?: string,
  ) {
    if (outlineEditingRef.current) {
      notify("请先完成或取消目录编辑/生成，再打开文件。");
      setBusy("");
      return;
    }
    const isStream = !(sourceInput instanceof Uint8Array);
    if (!isStream && sourceInput.byteLength > 512 * 1024 * 1024) {
      setBusy("");
      notify("当前版本支持 512 MB 以内的 PDF");
      return;
    }
    if (isStream && sourceInput.size > 2 * 1024 * 1024 * 1024) {
      setBusy("");
      notify("当前版本支持 2 GB 以内的 PDF");
      return;
    }
    const targetGroup =
      openingGroup.current || workspaceRef.current.activeGroupId || uid();
    openingGroup.current = undefined;
    const token = ++loadToken.current;
    tocNavigation.current++;
    setBusy("正在打开教材…");
    if (loadingTask.current)
      await loadingTask.current.destroy().catch(() => {});
    const signature = isStream
      ? sourceInput.signature
      : await documentSignature(sourceInput);
    if (token !== loadToken.current) return;
    const reusable = Object.entries(pool.documents).find(
      ([id, doc]) =>
        doc.signature === signature && (!expectedId || id === expectedId),
    )?.[1];
    const task = reusable
      ? null
      : loadPdf(
          isStream
            ? {
                path: sourceInput.path,
                size: sourceInput.size,
                initialData: sourceInput.initialData,
              }
            : sourceInput,
        );
    // Reopening a live document reuses its worker; release any in-memory bytes.
    loadingTask.current = task;
    if (task)
      task.onPassword = (update: (p: string) => void, reason: number) => {
        if (token === loadToken.current) {
          setPasswordPrompt({ update, wrong: reason === 2 });
          setBusy("");
        }
      };
    try {
      const doc = reusable?.pdf || (await task!.promise);
      if (token !== loadToken.current) {
        if (task) await task.destroy();
        return;
      }
      const [contents, pageLabels, meta] = await Promise.all([
        reusable
          ? Promise.resolve(reusable.outline)
          : outlineOf(doc).catch(() => []),
        reusable
          ? Promise.resolve(reusable.labels)
          : doc.getPageLabels().catch(() => null),
        doc.getMetadata().catch(() => null),
        cachePageSizes(doc, [
          libraryRef.current.books.find(
            (b) => b.documentSignature === signature,
          )?.position.page || 1,
        ]),
      ]);
      if (token !== loadToken.current) {
        if (task) await task.destroy();
        return;
      }
      const fingerprint = doc.fingerprints[0] || doc.fingerprints[1];
      if (!fingerprint) throw new Error("无法识别文件指纹");
      const { id, existing } = identifyBook(
        libraryRef.current,
        fingerprint,
        signature,
        doc.numPages,
        expectedId,
      );
      const info = meta?.info as { Title?: string } | undefined;
      const name = title || info?.Title || "未命名教材";
      const next: Book = existing
        ? {
            ...existing,
            removedAt: undefined,
            documentSignature: signature,
            path: path || existing.path,
            pages: doc.numPages,
            opened: Date.now(),
            position: {
              ...existing.position,
              page: clampPage(existing.position.page, doc.numPages),
            },
            secondary: {
              ...existing.secondary,
              page: clampPage(existing.secondary.page, doc.numPages),
            },
          }
        : {
            id,
            documentSignature: signature,
            title: name.replace(/\.pdf$/i, ""),
            path,
            source,
            pages: doc.numPages,
            opened: Date.now(),
            position: initialPosition(),
            secondary: {
              ...initialPosition(),
              page: Math.min(doc.numPages, 2),
            },
            mode: "continuous",
            split: false,
            pageOffset: 0,
            bookmarks: [],
            marks: [],
          };
      // Validate the tab limit before entering React's state updater.
      openReaderTab(workspaceRef.current, next, uid(), targetGroup);
      if (file && !desktop) {
        try {
          await cacheFile(id, file);
        } catch {
          notify("已打开文件，但浏览器缓存失败；再次阅读时需要重新选择文件。");
        }
      }

      updateLibrary((l) => {
        const withBook = addToCollection(
          {
            ...l,
            books: [next, ...l.books.filter((b) => b.id !== id)],
          },
          collectionId,
          id,
        );
        return {
          ...withBook,
          workspace: openReaderTab(
            withBook.workspace || emptyWorkspace(),
            next,
            uid(),
            targetGroup,
          ),
        };
      });
      pool.register(id, {
        pdf: doc,
        outline: contents,
        labels: pageLabels,
        signature,
      });
      setTool("select");
      setRight(false);
      setTab("outline");
      setFocusedMark(null);
      setMissingBook(null);
      if (existing?.removedAt !== undefined && !collectionId)
        setShelfView("all");
      setJump((j) => j + 1);
      setPasswordPrompt(null);
      setPassword("");

      document.title = `${next.title} · ${BRAND_NAME}`;
    } catch (e) {
      await task?.destroy().catch(() => {});
      if (token === loadToken.current)
        notify(
          e instanceof Error ? `打开失败：${e.message}` : "无法打开这个 PDF",
        );
    } finally {
      if (token === loadToken.current) {
        loadingTask.current = null;
        setBusy("");
        setPasswordPrompt(null);
      }
    }
  }
  async function importBookQuietly(
    sourceInput: Uint8Array | (PdfStreamSource & { signature: string }),
    title: string,
    path?: string,
    file?: Blob,
    collectionId?: string,
  ) {
    const isStream = !(sourceInput instanceof Uint8Array);
    if (!isStream && sourceInput.byteLength > 512 * 1024 * 1024)
      throw new Error("当前版本支持 512 MB 以内的 PDF");
    const signature = isStream
      ? sourceInput.signature
      : await documentSignature(sourceInput);
    const task = loadPdf(
      isStream
        ? {
            path: sourceInput.path,
            size: sourceInput.size,
            initialData: sourceInput.initialData,
          }
        : sourceInput,
    );
    try {
      const doc = await task.promise;
      const meta = await doc.getMetadata().catch(() => null);
      const fingerprint = doc.fingerprints[0] || doc.fingerprints[1];
      if (!fingerprint) throw new Error("无法识别文件指纹");
      const { id, existing } = identifyBook(
        libraryRef.current,
        fingerprint,
        signature,
        doc.numPages,
      );
      const info = meta?.info as { Title?: string } | undefined;
      const name = title || info?.Title || "未命名教材";
      const next: Book = existing
        ? {
            ...existing,
            removedAt: undefined,
            documentSignature: signature,
            path: path || existing.path,
            pages: doc.numPages,
            opened: Date.now(),
            position: {
              ...existing.position,
              page: clampPage(existing.position.page, doc.numPages),
            },
            secondary: {
              ...existing.secondary,
              page: clampPage(existing.secondary.page, doc.numPages),
            },
          }
        : {
            id,
            documentSignature: signature,
            title: name.replace(/\.pdf$/i, ""),
            path,
            source: "file",
            pages: doc.numPages,
            opened: Date.now(),
            position: initialPosition(),
            secondary: {
              ...initialPosition(),
              page: Math.min(doc.numPages, 2),
            },
            mode: "continuous",
            split: false,
            pageOffset: 0,
            bookmarks: [],
            marks: [],
          };
      if (file && !desktop) {
        await cacheFile(id, file).catch(() => {});
      }
      updateLibrary((l) =>
        addToCollection(
          {
            ...l,
            books: [next, ...l.books.filter((b) => b.id !== id)],
          },
          collectionId,
          id,
        ),
      );
    } finally {
      await task.destroy().catch(() => {});
    }
  }
  async function readStreamSource(path: string) {
    const resolved = await resolveDesktopPdfSource(path, documentSignature);
    return resolved.source instanceof Uint8Array
      ? resolved.source
      : { ...resolved.source, signature: resolved.signature };
  }
  async function openBatchPaths(paths: string[], collectionId?: string) {
    if (outlineEditingRef.current) {
      notify("请先完成或取消目录编辑/生成，再打开文件。");
      return;
    }
    let imported = 0;
    for (let i = 0; i < paths.length - 1; i++) {
      setBusy(`正在导入教材 (${i + 1}/${paths.length})…`);
      try {
        const p = paths[i];
        await importBookQuietly(
          await readStreamSource(p),
          p.split(/[\\/]/).pop() || "",
          p,
          undefined,
          collectionId,
        );
        imported++;
      } catch {
        // Keep importing remaining files if one entry fails.
      }
    }
    await openPath(paths[paths.length - 1], undefined, collectionId);
    if (imported > 0) notify(`已批量导入 ${imported + 1} 本 PDF`);
  }
  async function openBatchFiles(files: File[], collectionId?: string) {
    if (outlineEditingRef.current) {
      notify("请先完成或取消目录编辑/生成，再打开文件。");
      return;
    }
    const pdfs = files.filter((f) => f.name.toLowerCase().endsWith(".pdf"));
    if (!pdfs.length) {
      notify("请选择 PDF 文件");
      return;
    }
    if (pdfs.length === 1) {
      await openFile(pdfs[0], undefined, collectionId);
      return;
    }
    let imported = 0;
    for (let i = 0; i < pdfs.length - 1; i++) {
      const f = pdfs[i];
      setBusy(`正在导入教材 (${i + 1}/${pdfs.length})…`);
      try {
        await importBookQuietly(
          new Uint8Array(await f.arrayBuffer()),
          f.name,
          undefined,
          f,
          collectionId,
        );
        imported++;
      } catch {
        // Continue with remaining files.
      }
    }
    await openFile(pdfs[pdfs.length - 1], undefined, collectionId);
    if (imported > 0) notify(`已批量导入 ${imported + 1} 本 PDF`);
  }
  async function openPath(
    path: string,
    expected?: Book,
    collectionId?: string,
  ) {
    setBusy("正在读取文件…");
    try {
      await openData(
        await readStreamSource(path),
        path.split(/[\\/]/).pop() || "",
        path,
        undefined,
        "file",
        expected?.id,
        collectionId,
      );
    } catch (e) {
      notify(String(e));
      if (expected) setMissingBook(expected);
      setBusy("");
    }
  }
  async function chooseFile(collectionId?: string) {
    relinkId.current = undefined;
    importCollectionId.current = collectionId;
    if (desktop) {
      try {
        const paths = await pickPdfs();
        importCollectionId.current = undefined;
        if (paths.length === 1) await openPath(paths[0], undefined, collectionId);
        else if (paths.length > 1) await openBatchPaths(paths, collectionId);
        else openingGroup.current = undefined;
      } catch (e) {
        notify(String(e));
      }
    } else fileInput.current?.click();
  }
  async function openFile(
    file: File,
    expectedId?: string,
    collectionId?: string,
  ) {
    if (file.size > 512 * 1024 * 1024) {
      notify("当前版本支持 512 MB 以内的 PDF");
      return;
    }
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      notify("请选择 PDF 文件");
      return;
    }
    setBusy("正在读取文件…");
    try {
      await openData(
        new Uint8Array(await file.arrayBuffer()),
        file.name,
        undefined,
        file,
        "file",
        expectedId,
        collectionId,
      );
    } catch (e) {
      setBusy("");
      notify(String(e));
    }
  }
  async function demo() {
    setBusy("正在打开示例教材…");
    try {
      const response = await fetch("/sample.pdf");
      if (!response.ok) throw new Error("示例文件不可用");
      await openData(
        new Uint8Array(await response.arrayBuffer()),
        "线性代数 · 阅读体验",
        undefined,
        undefined,
        "demo",
      );
    } catch (e) {
      notify(String(e));
      setBusy("");
    }
  }
  async function reopen(b: Book) {
    if (outlineEditing) {
      notify("请先完成或取消目录编辑/生成。");
      return;
    }
    try {
      const next = openReaderTab(
        workspaceRef.current,
        b,
        uid(),
        openingGroup.current || workspaceRef.current.activeGroupId || uid(),
      );
      openingGroup.current = undefined;
      updateLibrary((l) => ({
        ...l,
        workspace: next,
        books: l.books.map((book) =>
          book.id === b.id
            ? { ...book, removedAt: undefined, opened: Date.now() }
            : book,
        ),
      }));
    } catch (error) {
      notify(String(error));
    }
  }
  async function reopenAtMark(targetBook: Book, mark: Mark) {
    if (outlineEditing) {
      notify("请先完成或取消目录编辑/生成。");
      return;
    }
    try {
      const opened = openReaderTab(
        workspaceRef.current,
        targetBook,
        uid(),
        openingGroup.current || workspaceRef.current.activeGroupId || uid(),
      );
      openingGroup.current = undefined;
      const targetTab = activeReaderTab(opened);
      const next = targetTab
        ? {
            ...opened,
            tabs: opened.tabs.map((t) =>
              t.id === targetTab.id
                ? {
                    ...t,
                    position: {
                      ...t.position,
                      page: clampPage(mark.page, targetBook.pages),
                      offset: 0,
                    },
                  }
                : t,
            ),
          }
        : opened;
      updateLibrary((l) => ({
        ...l,
        workspace: next,
        books: l.books.map((book) =>
          book.id === targetBook.id
            ? { ...book, removedAt: undefined, opened: Date.now() }
            : book,
        ),
      }));
      if (targetTab) bumpJump(targetTab.id);
      setRight(true);
      setFocusedMark(mark.id);
    } catch (error) {
      notify(String(error));
    }
  }
  async function relocateBook() {
    if (!missingBook) return;
    importCollectionId.current = undefined;
    if (desktop) {
      try {
        const path = await pickPdf();
        if (path) await openPath(path, missingBook);
      } catch (error) {
        notify(String(error));
      }
    } else {
      relinkId.current = missingBook.id;
      fileInput.current?.click();
    }
  }
  useEffect(() => {
    if (initOnce.current) return;
    initOnce.current = true;
    void loadLibrary()
      .then(async (l) => {
        libraryRef.current = l;
        setLibrary(l);
        setInitialized(true);
      })
      .catch((error) => {
        setStorageError(true);
        setInitialized(true);
        setSaved("error");
        reportFailure("load", error);
        setSettings(true);
      });
  }, []);
  useEffect(() => {
    if (!desktop) return;
    const pending = getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "over") setDragging(true);
      else if (event.payload.type === "leave") setDragging(false);
      else if (event.payload.type === "drop") {
        setDragging(false);
        const paths = event.payload.paths.filter((p) => /\.pdf$/i.test(p));
        if (paths.length === 1) void openPath(paths[0]);
        else if (paths.length > 1) void openBatchPaths(paths);
        else notify("请拖入 PDF 文件");
      }
    });
    return () => {
      void pending.then((unlisten) => unlisten());
    };
  }, []);
  useEffect(() => {
    if (!desktop) return;
    const listening = listen("open-pdf-pending", () =>
      setOpenRequest((n) => n + 1),
    );
    void listening.then(() => setOpenRequest((n) => n + 1));
    return () => {
      void listening.then((off) => off());
    };
  }, []);
  useEffect(() => {
    if (
      !desktop ||
      !initialized ||
      storageError ||
      busy ||
      passwordPrompt ||
      outlineEditing ||
      installingUpdate ||
      drainingOpen.current
    )
      return;
    drainingOpen.current = true;
    let opened = false;
    void invoke<string | null>("take_pending_pdf")
      .then(async (path) => {
        if (path) {
          opened = true;
          await openPath(path);
        }
      })
      .catch(() => notify("无法读取待打开文件，请使用“打开 PDF”重试。"))
      .finally(() => {
        drainingOpen.current = false;
        if (opened || openEpoch.current !== openRequest)
          setOpenRequest((n) => n + 1);
      });
  }, [
    initialized,
    storageError,
    busy,
    passwordPrompt,
    outlineEditing,
    installingUpdate,
    openRequest,
  ]);
  async function closeApplication(quit = false) {
    if (closing.current || installingUpdateRef.current || recoveryBusy.current)
      return;
    if (!initialized) {
      notify("书库正在读取，请稍后退出。");
      return;
    }
    closing.current = true;
    window.dispatchEvent(new Event("rhine-archive:flush-position"));
    let savedBeforeClose = false;
    try {
      if (!storageError) await saveLibrary(libraryRef.current);
      savedBeforeClose = true;
      if (isMac) {
        if (quit) await invoke("finish_quit");
        else await invoke("hide_reader_window");
      } else await getCurrentWindow().destroy();
    } catch (error) {
      reportFailure(savedBeforeClose ? "close" : "save", error);
      notify(
        savedBeforeClose
          ? `窗口暂未关闭：${String(error)}`
          : "保存失败，暂未关闭。请先导出备份。",
      );
    } finally {
      closing.current = false;
    }
  }
  const nativeAction = useRef<(action: string) => void>(() => {});
  nativeAction.current = (action) => {
    if (action === "quit") {
      void closeApplication(true);
      return;
    }
    if (action === "close-window") {
      void closeApplication();
      return;
    }
    if (
      busy ||
      passwordPrompt ||
      installingUpdate ||
      !initialized ||
      storageError
    )
      return;
    if (action === "open") void chooseFile();
    if (action === "close-tab") {
      if (activeTab && !workspace.home)
        workspaceAction({ type: "close", tabId: activeTab.id });
      else void closeApplication();
    }
    if (action === "undo" || action === "redo") {
      if (textInputFocused(document.activeElement))
        document.execCommand(action);
      else if (!workspace.home && !settings) {
        window.dispatchEvent(new Event("rhine-archive:cancel-ink"));
        undoInk(action === "redo");
      }
    }
    if (action === "fullscreen") void fullscreen();
  };
  useEffect(() => {
    if (!desktop || !isMac) return;
    const pending = listen<string>("native-action", (e) =>
      nativeAction.current(e.payload),
    );
    return () => {
      void pending.then((off) => off());
    };
  }, []);
  useEffect(() => {
    if (!desktop) return;
    let off: (() => void) | undefined,
      disposed = false;
    void getCurrentWindow()
      .onCloseRequested(async (e) => {
        e.preventDefault();
        await closeApplication();
      })
      .then((fn) => {
        if (disposed) fn();
        else off = fn;
      })
      .catch(() => notify("关闭时保存功能未能启用，请在退出前检查保存状态。"));
    return () => {
      disposed = true;
      off?.();
    };
  }, [storageError, initialized, notify]);

  function navigateTab(
    id: string,
    page: number,
    remember = true,
    offset = 0,
  ) {
    const tab = workspaceRef.current.tabs.find((t) => t.id === id);
    const book = libraryRef.current.books.find((b) => b.id === tab?.bookId);
    if (!tab || !book) return;
    const clampedOffset = Math.max(0, Math.min(1, offset));
    modifyTab(id, (t) => ({
      ...t,
      position: {
        ...t.position,
        page: clampPage(page, book.pages),
        offset: clampedOffset,
      },
      history: remember ? [...t.history.slice(-99), t.position] : t.history,
    }));
    bumpJump(id);
  }
  function navigate(
    page: number,
    secondary = false,
    remember = true,
    offset = 0,
  ) {
    const target =
      secondary && otherTab?.bookId === activeTab?.bookId
        ? otherTab
        : activeTab;
    if (target) navigateTab(target.id, page, remember, offset);
  }
  function jumpToSplit(sourceTabId: string, page: number, offset = 0) {
    const w = workspaceRef.current;
    const sourceTab = w.tabs.find((t) => t.id === sourceTabId);
    const sourceBook = libraryRef.current.books.find(
      (b) => b.id === sourceTab?.bookId,
    );
    if (!sourceTab || !sourceBook) return;
    const targetPage = clampPage(page, sourceBook.pages);
    const clampedOffset = Math.max(0, Math.min(1, offset));
    const sourceGroup = w.groups.find((g) => g.tabs.includes(sourceTabId));
    const otherGroup = w.groups.find((g) => g.id !== sourceGroup?.id);
    const existingOther = otherGroup
      ? w.tabs.find((t) => t.id === otherGroup.activeTabId)
      : undefined;
    if (existingOther && existingOther.bookId === sourceBook.id) {
      navigateTab(existingOther.id, targetPage, true, clampedOffset);
      return;
    }
    window.dispatchEvent(new Event("rhine-archive:flush-position"));
    const nextPosition = {
      ...sourceTab.position,
      page: targetPage,
      offset: clampedOffset,
    };
    try {
      const next = splitReaderTab(
        workspaceRef.current,
        sourceTabId,
        "horizontal",
        true,
        nextPosition,
      );
      modifyWorkspace(() => next);
      const createdId = next.tabs.at(-1)?.id;
      if (createdId) bumpJump(createdId);
    } catch (error) {
      notify(String(error));
    }
  }
  function back() {
    if (!activeTab?.history.length) return;
    modifyTab(activeTab.id, (t) => ({
      ...t,
      position: t.history.at(-1)!,
      history: t.history.slice(0, -1),
    }));
    bumpJump(activeTab.id);
  }
  async function navigateToToc(target: TocTarget, secondary: boolean) {
    const doc = pdfRef.current,
      currentBook = bookRef.current;
    const t =
      secondary && otherTab?.bookId === activeTab?.bookId
        ? otherTab
        : activeTab;
    if (!doc || !currentBook || !t) return;
    const ticket = ++tocNavigation.current;
    try {
      const page = await doc.getPage(target.page);
      const viewport = page.getViewport({
        scale: 1,
        rotation: (page.rotate + t.position.rotation) % 360,
      });
      if (
        ticket !== tocNavigation.current ||
        activeTabRef.current?.id !== activeTab?.id
      )
        return;
      const offset = target.point
        ? Math.max(
            0,
            Math.min(
              1,
              viewport.convertToViewportPoint(...target.point)[1] /
                viewport.height,
            ),
          )
        : 0;
      modifyTab(t.id, (tab) => ({
        ...tab,
        history: [...tab.history.slice(-99), tab.position],
        position: { ...tab.position, page: target.page, offset },
      }));
      bumpJump(t.id);
    } catch {
      if (ticket === tocNavigation.current)
        notify("无法定位到该目录项，请编辑目标页码。");
    }
  }
  function toggleBookmark() {
    const b = bookRef.current;
    if (!b) return;
    const existing = b.bookmarks.find((m) => m.page === b.position.page);
    updateBook((old) => ({
      ...old,
      bookmarks: existing
        ? old.bookmarks.filter((m) => m.id !== existing.id)
        : [
            ...old.bookmarks,
            {
              id: uid(),
              page: old.position.page,
              title: `第 ${printedPage(old.position.page, old.pageOffset, labels)} 页`,
            },
          ],
    }));
    notify(existing ? "已移除书签" : "已添加书签");
  }
  function changeInk(bookId: string, change: InkChange, record = true) {
    if (!libraryRef.current.books.some((b) => b.id === bookId)) return;
    if (record) inkHistory.current.record(bookId, change);
    updateLibrary((l) => ({
      ...l,
      books: l.books.map((b) =>
        b.id === bookId
          ? { ...b, inkStrokes: applyInkChange(b.inkStrokes || [], change) }
          : b,
      ),
    }));
  }
  function undoInk(redo = false) {
    const id = activeTabRef.current?.bookId;
    if (!id) return;
    const change = inkHistory.current.take(id, redo);
    if (change) changeInk(id, change, false);
  }
  async function exportHandwriting(includeMarks = false) {
    if (!pdf || !book || busy) return;
    const source = pdf,
      strokes = [...(book.inkStrokes || [])],
      marks = includeMarks ? [...book.marks] : [],
      title = book.title;
    setBusy(includeMarks ? "正在生成批注 PDF 副本…" : "正在生成手写 PDF 副本…");
    try {
      const { exportInkPdf } = await import("./export-ink");
      const rawBytes =
        desktop && book.path ? await readPdf(book.path) : await source.getData();
      const bytes = await exportInkPdf(rawBytes, strokes, marks);
      if (
        await exportPdf(
          bytes,
          `${cleanName(title.replace(/\.pdf$/i, ""))}-${includeMarks ? "批注" : "手写"}.pdf`,
        )
      )
        notify(
          includeMarks
            ? "已导出批注 PDF 副本，原文件未改动。"
            : "已导出手写 PDF 副本，原文件未改动。",
        );
    } catch (error) {
      notify(
        `导出失败：${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setBusy("");
    }
  }
  function addMark(
    tabId: string,
    page: number,
    rects: PdfRect[],
    quote: string,
    kind: "highlight" | "area",
    color?: HighlightColor,
    openNotes = true,
  ) {
    const mark: Mark = {
      id: uid(),
      page,
      rects,
      quote,
      note: "",
      kind,
      ...(color && color !== "yellow" ? { color } : {}),
      created: Date.now(),
    };
    const target = workspaceRef.current.tabs.find((t) => t.id === tabId);
    if (!target) return;
    updateLibrary((l) => ({
      ...l,
      books: l.books.map((b) =>
        b.id === target.bookId ? { ...b, marks: [...b.marks, mark] } : b,
      ),
      workspace: selectReaderTab(l.workspace!, tabId),
    }));
    setFocusedMark(mark.id);
    if (openNotes) setRight(true);
    if (kind === "area") setTool("select");
  }
  async function navigateToMark(m: Mark) {
    const doc = pdfRef.current,
      t = activeTabRef.current;
    if (!m.rects.length || !doc || !t) {
      navigate(m.page);
      return;
    }
    try {
      const page = await doc.getPage(m.page);
      const viewport = page.getViewport({
        scale: 1,
        rotation: (page.rotate + t.position.rotation) % 360,
      });
      const r = m.rects[0];
      const [, y1] = viewport.convertToViewportPoint(r[0], r[1]);
      const [, y2] = viewport.convertToViewportPoint(r[2], r[3]);
      const offset = Math.max(
        0,
        Math.min(1, Math.min(y1, y2) / viewport.height - 0.08),
      );
      modifyTab(t.id, (tab) => ({
        ...tab,
        history: [...tab.history.slice(-99), tab.position],
        position: { ...tab.position, page: m.page, offset },
      }));
      bumpJump(t.id);
    } catch {
      navigate(m.page);
    }
  }
  function addNote() {
    if (!noteDraft.trim() || !book) return;
    const m: Mark = {
      id: uid(),
      page: activeTab?.draft?.page || book.position.page,
      rects: [],
      quote: "",
      note: noteDraft.trim(),
      kind: "note",
      created: Date.now(),
    };
    updateBook((b) => ({ ...b, marks: [...b.marks, m] }));
    setNoteDraft("");
    setFocusedMark(m.id);
    notify("笔记已添加");
  }
  function focusMark(id: string) {
    setFocusedMark(id);
    setRight(true);
  }
  useEffect(() => {
    if (focusedMark && right)
      setTimeout(
        () =>
          document
            .getElementById(`mark-${focusedMark}`)
            ?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
        50,
      );
  }, [focusedMark, right]);
  function jumpToSearchMatch(index: number, list = searchMatches) {
    if (!list.length) return;
    const wrapped = ((index % list.length) + list.length) % list.length;
    patchSearch({ activeMatch: wrapped });
    setSearchMatchTicket((n) => n + 1);
    navigate(list[wrapped].page);
  }
  async function runSearch() {
    const trimmed = query.trim();
    if (!pdf || !trimmed) return;
    const epoch = ++searchEpoch.current;
    const target = pdf;
    patchSearch({
      searching: true,
      done: false,
      progress: 0,
      results: [],
      matches: [],
      totalMatches: 0,
      activeMatch: -1,
      searchedQuery: trimmed,
    });
    const found: SearchResult[] = [];
    const matches: SearchMatch[] = [];
    try {
      for (let page = 1; page <= target.numPages; page++) {
        if (epoch !== searchEpoch.current) return;
        let items = textCache.current.get(page);
        if (items === undefined) {
          const p = await target.getPage(page);
          const text = await readPdfText(p);
          items = text.items
            .map((item) =>
              "str" in item
                ? item.str + ("hasEOL" in item && item.hasEOL ? "\n" : "")
                : "",
            )
            .filter(Boolean);
          if (epoch !== searchEpoch.current) return;
          textCache.current.set(page, items);
        }
        const hit = searchPageItems(items, trimmed);
        if (hit.count > 0) {
          found.push({ page, text: hit.snippet, count: hit.count });
          for (let i = 0; i < hit.count; i++) {
            matches.push({ page, indexOnPage: i });
          }
        }
        if (page % 8 === 0 || page === target.numPages) {
          patchSearch({
            results: [...found],
            matches: [...matches],
            totalMatches: matches.length,
            progress: Math.round((page / target.numPages) * 100),
          });
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      if (epoch === searchEpoch.current) {
        patchSearch({
          results: found,
          matches,
          totalMatches: matches.length,
          activeMatch: -1,
          done: true,
        });
      }
    } catch {
      if (epoch === searchEpoch.current)
        notify("部分页面搜索失败，可以重新尝试。");
    } finally {
      if (epoch === searchEpoch.current) setSearching(false);
    }
  }
  async function backup() {
    try {
      window.dispatchEvent(new Event("rhine-archive:flush-position"));
      const content = storageError
        ? await readStoredLibrary()
        : JSON.stringify(libraryRef.current, null, 2);
      if (content === null) throw new Error("未能读取原始书库，未导出空备份。");
      if (
        await exportText(
          content,
          `${EXPORT_PREFIX}-${storageError ? "原始书库" : "备份"}-${new Date().toISOString().slice(0, 10)}.json`,
        )
      )
        notify(
          storageError
            ? "原始书库已导出，尚未验证其完整性，请保留用于恢复。"
            : "备份已导出（不包含 PDF 原文件）",
        );
    } catch (e) {
      reportFailure("export", e);
    }
  }
  async function importBackup(file: File) {
    try {
      if (file.size > BACKUP_LIMIT)
        throw new Error("备份文件超过 64 MB，未读取。");
      const incoming = validateLibrary(JSON.parse(await file.text()));
      setRecoveryPreview({ library: incoming, label: file.name });
      setSettings(true);
    } catch (e) {
      reportFailure("restore", e);
    }
  }
  async function recoverLibrary(incoming: Library, mode: "merge" | "replace") {
    if (
      recoveryBusy.current ||
      busy ||
      !initialized ||
      installingUpdateRef.current ||
      pendingOutlineWork ||
      outlineEditing ||
      closing.current
    )
      throw new Error("请先完成文件打开、目录编辑或其他读写操作，再恢复备份。");
    window.dispatchEvent(new Event("rhine-archive:flush-position"));
    const next = validateLibrary(
      mode === "replace"
        ? incoming
        : mergeLibraries(libraryRef.current, incoming),
    );
    recoveryBusy.current = true;
    setBusy("正在保护并恢复书库…");
    try {
      // Persist current drafts before taking the restore protection snapshot.
      // On load failure, preserve the original raw data instead of saving an empty UI.
      if (!storageError) await saveLibrary(libraryRef.current);
      await restoreLibrary(next);
      libraryRef.current = next;
      workspaceRef.current = next.workspace || emptyWorkspace();
      // A restored record may refer to a different PDF revision or path. Recheck
      // its identity instead of letting a cached worker rewrite the signature.
      pool.reset();
      setLibrary(next);
      inkHistory.current = new InkHistory();
      setMissingBook(null);
      setSearchStates({});
      setStorageError(false);
      setSaved("saved");
      setFailure(null);
    } finally {
      recoveryBusy.current = false;
      setBusy("");
    }
  }
  async function manualBackup() {
    if (
      storageError ||
      !initialized ||
      recoveryBusy.current ||
      busy ||
      pendingOutlineWork ||
      outlineEditing
    )
      throw new Error("请先成功读取书库并完成当前编辑，再创建备份。");
    window.dispatchEvent(new Event("rhine-archive:flush-position"));
    await saveLibrary(libraryRef.current);
    await createBackup();
  }
  async function retryLoad() {
    try {
      const next = await loadLibrary();
      libraryRef.current = next;
      workspaceRef.current = next.workspace || emptyWorkspace();
      setLibrary(next);
      setStorageError(false);
      setSaved("saved");
      setFailure(null);
    } catch (error) {
      reportFailure("load", error);
    }
  }
  async function exportNotes() {
    if (!book) return;
    const body = buildMarkdownNotes(book, labels);
    try {
      if (await exportText(body, `${cleanName(book.title)}-笔记.md`))
        notify("笔记已导出");
    } catch (e) {
      notify(`导出失败：${String(e)}`);
    }
  }
  async function exportRichNotes() {
    if (!book) return;
    try {
      const areaImages = await collectAreaImagesForExport(pdf, book.marks);
      const html = buildRichNotesHtml(book, labels, areaImages);
      if (await exportText(html, `${cleanName(book.title)}-笔记.html`))
        notify("HTML 笔记已导出");
    } catch (e) {
      notify(`导出失败：${String(e)}`);
    }
  }
  async function ocrAreaMark(mark: Mark) {
    if (!desktop) {
      notify("系统离线 OCR 仅在桌面端（macOS / Windows）可用。");
      return;
    }
    if (!pdf || !book || !mark.rects[0]) return;
    setOcrBusyId(mark.id);
    try {
      const dataUrl = await renderAreaDataUrl(pdf, mark.page, mark.rects[0], {
        rotation: book.position.rotation,
        maxWidth: 1200,
        maxHeight: 800,
        priority: 1,
      });
      if (!dataUrl) throw new Error("无法截取框选区域图像");
      const result = await recognizeDataUrl(dataUrl);
      const text = result.text.trim();
      if (!text) {
        notify("未在框选区域中识别到清晰文字。");
        return;
      }
      updateBook((b) => ({
        ...b,
        marks: b.marks.map((item) =>
          item.id === mark.id ? { ...item, quote: text } : item,
        ),
      }));
      void navigator.clipboard?.writeText(text).catch(() => {});
      notify("已离线识别区域文字并写入摘录");
    } catch (error) {
      notify(
        `OCR 识别失败：${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setOcrBusyId((curr) => (curr === mark.id ? null : curr));
    }
  }
  function goHome() {
    if (outlineEditing) {
      notify("请先完成或取消目录编辑/生成。");
      return;
    }
    searchEpoch.current++;
    window.dispatchEvent(new Event("rhine-archive:flush-position"));
    modifyWorkspace((w) => ({ ...w, home: true }));
    document.title = BRAND_TITLE;
  }
  async function fullscreen() {
    try {
      if (desktop) {
        const win = getCurrentWindow();
        await win.setFullscreen(!(await win.isFullscreen()));
      } else if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      notify("暂时无法切换全屏。");
    }
  }
  async function saveBeforeUpdate() {
    if (recoveryBusy.current)
      throw new Error("正在恢复书库，请完成后再安装更新。");
    if (storageError || !initialized)
      throw new Error("书库尚未成功读取，暂不能升级。请先恢复阅读资料。");
    if (busy || passwordPrompt)
      throw new Error("请等待文件打开完成后再安装更新。");
    if (pendingOutlineWork)
      throw new Error(
        "目录仍在生成或编辑中，请先完成、应用或取消，再安装更新。",
      );
    if (workspace.tabs.some((t) => t.draft?.text.trim()))
      throw new Error(
        "还有未添加的新笔记，请先添加笔记或清空草稿，再安装更新。",
      );
    window.dispatchEvent(new Event("rhine-archive:flush-position"));
    setInstallingUpdate(true);
    try {
      await saveLibrary(libraryRef.current);
    } catch (error) {
      setInstallingUpdate(false);
      throw new Error(`阅读资料保存失败，已停止升级：${String(error)}`);
    }
  }
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // Native menu accelerators own these commands on macOS. Handling the same
      // key in the WebView as well could close two tabs or undo two strokes.
      if (
        desktop &&
        isMac &&
        primaryModifier(e) &&
        !e.altKey &&
        ["o", "w", "z", "q"].includes(e.key.toLowerCase())
      )
        return;
      if (installingUpdate || recoveryBusy.current) {
        e.preventDefault();
        return;
      }
      const typing =
        e.target instanceof HTMLElement &&
        (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName) ||
          e.target.isContentEditable);
      if (e.key === "F11") {
        e.preventDefault();
        void fullscreen();
        return;
      }
      if (primaryModifier(e) && !e.altKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        void chooseFile();
        return;
      }
      if (!book || workspace.home) return;
      if (primaryModifier(e) && e.key.toLowerCase() === "w") {
        e.preventDefault();
        if (activeTab) workspaceAction({ type: "close", tabId: activeTab.id });
        return;
      }
      if (e.ctrlKey && e.key === "Tab") {
        e.preventDefault();
        const group = workspace.groups.find(
          (g) => g.id === workspace.activeGroupId,
        )!;
        const i = group.tabs.indexOf(group.activeTabId),
          next =
            group.tabs[
              (i + (e.shiftKey ? -1 : 1) + group.tabs.length) %
                group.tabs.length
            ];
        workspaceAction({ type: "select", tabId: next });
        return;
      }
      if (primaryModifier(e) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setLeft(true);
        setTab("search");
        setTimeout(() => document.getElementById("pdf-search")?.focus(), 50);
        return;
      }
      if (primaryModifier(e) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleBookmark();
        return;
      }
      if (typing) return;
      if (
        !busy &&
        !settings &&
        !passwordPrompt &&
        primaryModifier(e) &&
        !e.altKey &&
        ["z", "y"].includes(e.key.toLowerCase())
      ) {
        e.preventDefault();
        undoInk(e.shiftKey || e.key.toLowerCase() === "y");
        return;
      }
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        back();
      } else if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        navigate(
          book.mode === "spread"
            ? stepSpreadPage(book.position.page, 1, book.pages, book.spreadCover)
            : book.position.page + 1,
        );
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        navigate(
          book.mode === "spread"
            ? stepSpreadPage(
                book.position.page,
                -1,
                book.pages,
                book.spreadCover,
              )
            : book.position.page - 1,
        );
      } else if (e.key === "Escape") {
        setTool("select");
        setSettings(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });

  const currentBookmark = book?.bookmarks.some(
    (b) => b.page === book.position.page,
  );
  const isReading = !workspace.home && workspace.groups.length > 0 && !!book;
  return (
    <div
      className="app"
      inert={installingUpdate}
      onDragOver={(e) => {
        if (!desktop && e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node))
          setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (!desktop && e.dataTransfer.files.length)
          void openBatchFiles([...e.dataTransfer.files]);
      }}
    >
      <input
        ref={fileInput}
        className="hidden"
        type="file"
        multiple
        accept="application/pdf,.pdf"
        aria-label="选择 PDF 文件"
        onChange={(e) => {
          const files = [...(e.target.files || [])];
          e.target.value = "";
          const expectedId = relinkId.current;
          const collectionId = importCollectionId.current;
          relinkId.current = undefined;
          importCollectionId.current = undefined;
          if (!files.length) return;
          if (expectedId || files.length === 1)
            void openFile(files[0], expectedId, collectionId);
          else void openBatchFiles(files, collectionId);
        }}
      />
      <input
        ref={backupInput}
        className="hidden"
        type="file"
        accept="application/json,.json"
        aria-label="选择备份文件"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void importBackup(f);
        }}
      />
      {!isReading ? (
        <>
          <header className="home-header">
            <Brand />
            <div className="header-actions">
              <span className="home-nav-current">
                书架 <small>LIBRARY</small>
              </span>
              <button
                className="resume-workspace"
                disabled={!workspace.tabs.length}
                onClick={() => modifyWorkspace((w) => ({ ...w, home: false }))}
                title="继续上次阅读"
              >
                阅读工作区 <small>WORKSPACE</small>
                <span>{workspace.tabs.length.toString().padStart(2, "0")}</span>
              </button>
              <button
                className="icon-button"
                title="切换深色界面"
                onClick={() => updateLibrary((l) => ({ ...l, dark: !l.dark }))}
              >
                {library.dark ? <Sun size={18} /> : <Moon size={18} />}
              </button>
              <button
                className="icon-button"
                title="设置与备份"
                onClick={() => setSettings(true)}
              >
                <Settings2 size={18} />
              </button>
            </div>
          </header>
          <main className="library-home">
            <Bookshelf
              library={library}
              onChange={updateLibrary}
              onOpen={(book) => void reopen(book)}
              onOpenMark={(targetBook, mark) =>
                void reopenAtMark(targetBook, mark)
              }
              onChooseFile={(collectionId) => void chooseFile(collectionId)}
              disabled={storageError || !initialized}
              view={shelfView}
              onViewChange={setShelfView}
              saveStatus={saved}
              onDemo={() => void demo()}
            />
            <footer className="home-footer">
              <span>
                <ShieldCheck size={13} />
                {saved === "saving"
                  ? "正在保存…"
                  : saved === "error"
                    ? "保存失败，请导出备份"
                    : "本地资料已保存"}
                <small>LOCAL STORAGE</small>
              </span>
              <span>
                {BRAND_ENGLISH} <i /> READING ARCHIVE
              </span>
            </footer>
          </main>
        </>
      ) : (
        <>
          <div className="reading-tools" role="region" aria-label="阅读工具栏">
            <div className="tool-group">
              <button className="icon-button" title="返回书架" onClick={goHome}>
                <ArrowLeft size={19} />
              </button>
              <img
                className="reader-logo"
                src="/brand/rhine-lab-mark.svg"
                alt="莱茵生命 Logo"
              />
              <span className="toolbar-divider" />
              <button
                className={`icon-button ${left ? "active" : ""}`}
                title="切换目录面板"
                onClick={() => setLeft((v) => !v)}
              >
                {left ? (
                  <PanelLeftClose size={18} />
                ) : (
                  <PanelLeftOpen size={18} />
                )}
              </button>
              <button
                className="icon-button"
                title="返回上一阅读位置（Alt + ←）"
                disabled={!history.length}
                onClick={back}
              >
                <History size={18} />
              </button>
              <button
                className={`icon-button ${currentBookmark ? "active" : ""}`}
                title={`添加或移除书签（${primaryKey} + B）`}
                aria-label="切换书签"
                onClick={toggleBookmark}
              >
                <Bookmark
                  size={17}
                  fill={currentBookmark ? "currentColor" : "none"}
                />
              </button>
              <span className="toolbar-divider" />
              <button
                className={`tool-button ${tool === "select" ? "active" : ""}`}
                onClick={() => setTool("select")}
              >
                <MousePointer2 size={15} />
                <span>选择</span>
              </button>
              <button
                className={`tool-button ${tool === "highlight" ? "active" : ""}`}
                onClick={() => setTool("highlight")}
              >
                <Highlighter size={15} />
                <span>高亮</span>
              </button>
              <button
                className={`tool-button ${tool === "area" ? "active" : ""}`}
                onClick={() => setTool("area")}
              >
                <Scan size={15} />
                <span>框选</span>
              </button>
              <button
                className={`tool-button ${tool === "pen" || tool === "eraser" ? "active" : ""}`}
                aria-pressed={tool === "pen"}
                onClick={() => setTool("pen")}
              >
                <PenLine size={15} />
                <span>绘制</span>
              </button>
            </div>
            <div className="tool-group">
              <label className="mode-select">
                <select
                  aria-label="阅读模式"
                  value={book.mode}
                  onChange={(e) => {
                    updateBook((b) => ({
                      ...b,
                      mode: e.target.value as ViewMode,
                      position: { ...b.position, offset: 0 },
                    }));
                    setJump((j) => j + 1);
                  }}
                >
                  <option value="continuous">连续滚动</option>
                  <option value="single">单页阅读</option>
                  <option value="spread">双页阅读</option>
                </select>
                <ChevronDown size={13} />
              </label>
              <button
                className={`tool-button ${workspace.groups.length === 2 ? "active" : ""}`}
                onClick={() => {
                  if (workspace.groups.length === 2)
                    workspaceAction({ type: "merge" });
                  else if (activeTab) {
                    if (outlineEditing) {
                      notify("请先完成或取消目录编辑/生成。");
                      return;
                    }
                    try {
                      modifyWorkspace((w) => {
                        const existing = w.tabs.find(
                          (t) =>
                            t.id !== activeTab.id &&
                            t.bookId === activeTab.bookId,
                        );
                        return {
                          ...splitReaderTab(
                            w,
                            existing?.id || activeTab.id,
                            "horizontal",
                            !existing,
                            selectedBook?.secondary,
                          ),
                          activeGroupId: w.activeGroupId,
                        };
                      });
                    } catch (error) {
                      notify(String(error));
                    }
                  }
                }}
              >
                <Columns2 size={16} />
                <span>分屏对照</span>
              </button>
              <span className="toolbar-divider" />
              <button
                className={`icon-button ${right ? "active" : ""}`}
                title="切换笔记面板"
                onClick={() => setRight((v) => !v)}
              >
                {right ? (
                  <PanelRightClose size={18} />
                ) : (
                  <PanelRightOpen size={18} />
                )}
              </button>
              <ReaderMenu
                onCover={() => {
                  if (!pdf || busy || storageError) {
                    notify("请等待 PDF 正常打开后再设置封面。");
                    return;
                  }
                  updateBook((b) => ({ ...b, coverPage: b.position.page }));
                  notify(`已将第 ${book.position.page} 页设为封面`);
                }}
                onResetCover={() => {
                  if (storageError) return;
                  // Explicit 1 preserves the reset when merging older backups.
                  updateBook((b) => ({ ...b, coverPage: 1 }));
                  notify("已恢复第一页作为封面");
                }}
                dark={library.dark}
                onOpen={() => void chooseFile()}
                onTheme={() => updateLibrary((l) => ({ ...l, dark: !l.dark }))}
                onSettings={() => {
                  setOffsetInput(
                    printedPage(book.position.page, book.pageOffset, labels),
                  );
                  setSettings(true);
                }}
              />
            </div>
          </div>
          {(tool === "pen" || tool === "eraser") && (
            <InkToolbar
              tool={tool}
              pen={pen}
              count={book.inkStrokes?.length || 0}
              canUndo={!!inkHistory.current.state(book.id).undo.length}
              canRedo={!!inkHistory.current.state(book.id).redo.length}
              exporting={!!busy}
              onTool={setTool}
              onPen={setPen}
              onUndo={() => undoInk()}
              onRedo={() => undoInk(true)}
              onExport={() => void exportHandwriting()}
            />
          )}
          <div className="reading-workspace">
            <aside className="left-panel" hidden={!left}>
              <div className="active-document-caption" title={book.title}>
                当前文档：{book.title}
              </div>
              <div className="sidebar-tabs">
                <button
                  title="目录"
                  className={tab === "outline" ? "selected" : ""}
                  onClick={() => setTab("outline")}
                >
                  <List size={16} />
                  目录
                </button>
                <button
                  title="书签"
                  className={tab === "bookmarks" ? "selected" : ""}
                  onClick={() => setTab("bookmarks")}
                >
                  <Bookmark size={15} />
                  书签
                </button>
                <button
                  title="搜索"
                  className={tab === "search" ? "selected" : ""}
                  onClick={() => setTab("search")}
                >
                  <Search size={15} />
                  搜索
                </button>
                <button
                  title="缩略图"
                  className={tab === "pages" ? "selected" : ""}
                  onClick={() => setTab("pages")}
                >
                  <FileText size={15} />
                </button>
              </div>
              <div
                className={`sidebar-content ${tab === "outline" ? "has-outline" : ""}`}
              >
                {tab === "pages" && pdf && (
                  <Thumbnails
                    pdf={pdf}
                    current={book.position.page}
                    onNavigate={navigate}
                  />
                )}
                <div className="outline-host" hidden={tab !== "outline"}>
                  {pdf && (
                    <OutlinePanel
                      onPendingWorkChange={setPendingOutlineWork}
                      onEditingChange={setOutlineEditing}
                      key={activeTab!.id}
                      pdf={pdf}
                      book={book}
                      nativeOutline={outline}
                      labels={labels}
                      notify={notify}
                      onNavigate={(target, secondary) =>
                        void navigateToToc(target, secondary)
                      }
                      onUpdate={(patch) =>
                        updateLibrary((l) => ({
                          ...l,
                          books: l.books.map((b) =>
                            b.id === book.id ? { ...b, ...patch } : b,
                          ),
                        }))
                      }
                    />
                  )}
                </div>
                {tab === "bookmarks" && (
                  <>
                    <div className="sidebar-caption">
                      BOOKMARKS{" "}
                      <button
                        className="icon-button"
                        title="添加当前页"
                        onClick={toggleBookmark}
                      >
                        <Plus size={15} />
                      </button>
                    </div>
                    {book.bookmarks.length ? (
                      book.bookmarks
                        .slice()
                        .sort((a, b) => a.page - b.page)
                        .map((b) => (
                          <div className="bookmark-row" key={b.id}>
                            {editingBookmark?.id === b.id ? (
                              <form
                                className="bookmark-edit-form"
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  const nextTitle =
                                    editingBookmark.title.trim();
                                  if (!nextTitle) {
                                    notify("书签名称不能为空");
                                    return;
                                  }
                                  updateBook((old) => ({
                                    ...old,
                                    bookmarks: old.bookmarks.map((m) =>
                                      m.id === b.id
                                        ? { ...m, title: nextTitle }
                                        : m,
                                    ),
                                  }));
                                  setEditingBookmark(null);
                                }}
                              >
                                <input
                                  autoFocus
                                  aria-label="书签名称"
                                  maxLength={200}
                                  value={editingBookmark.title}
                                  onChange={(e) =>
                                    setEditingBookmark({
                                      id: b.id,
                                      title: e.target.value,
                                    })
                                  }
                                />
                                <button
                                  type="submit"
                                  className="icon-button"
                                  aria-label="保存书签名称"
                                  title="保存"
                                >
                                  <Check size={13} />
                                </button>
                                <button
                                  type="button"
                                  className="icon-button"
                                  aria-label="取消重命名书签"
                                  title="取消"
                                  onClick={() => setEditingBookmark(null)}
                                >
                                  <X size={13} />
                                </button>
                              </form>
                            ) : (
                              <>
                                <button onClick={() => navigate(b.page)}>
                                  <Bookmark size={14} />
                                  <span>{b.title}</span>
                                  <small>{b.page}</small>
                                </button>
                                <button
                                  className="icon-button"
                                  aria-label={`重命名书签 ${b.title}`}
                                  title="重命名书签"
                                  onClick={() =>
                                    setEditingBookmark({
                                      id: b.id,
                                      title: b.title,
                                    })
                                  }
                                >
                                  <Pencil size={12} />
                                </button>
                                <button
                                  className="icon-button delete-button"
                                  aria-label={`删除书签 ${b.title}`}
                                  onClick={() =>
                                    updateBook((old) => ({
                                      ...old,
                                      bookmarks: old.bookmarks.filter(
                                        (m) => m.id !== b.id,
                                      ),
                                    }))
                                  }
                                >
                                  <X size={13} />
                                </button>
                              </>
                            )}
                          </div>
                        ))
                    ) : (
                      <div className="sidebar-empty">
                        <Bookmark size={27} strokeWidth={1.2} />
                        <p>留下一个阅读坐标</p>
                        <span>按 {primaryKey} + B 收藏当前页。</span>
                      </div>
                    )}
                  </>
                )}
                {tab === "search" && (
                  <>
                    <form
                      className="search-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (
                          searchDone &&
                          query.trim() === searchedQuery &&
                          searchMatches.length > 0
                        ) {
                          jumpToSearchMatch(
                            activeMatch < 0 ? 0 : activeMatch + 1,
                          );
                        } else {
                          void runSearch();
                        }
                      }}
                    >
                      <Search size={16} />
                      <input
                        id="pdf-search"
                        maxLength={10000}
                        placeholder="在本书中搜索…"
                        value={query}
                        onChange={(e) => {
                          searchEpoch.current++;
                          patchSearch({
                            searching: false,
                            done: false,
                            results: [],
                            matches: [],
                            totalMatches: 0,
                            activeMatch: -1,
                            searchedQuery: "",
                          });
                          setQuery(e.target.value);
                        }}
                        onKeyDown={(e) => {
                          if (
                            e.key === "Enter" &&
                            e.shiftKey &&
                            searchDone &&
                            query.trim() === searchedQuery &&
                            searchMatches.length > 0
                          ) {
                            e.preventDefault();
                            jumpToSearchMatch(
                              activeMatch <= 0
                                ? searchMatches.length - 1
                                : activeMatch - 1,
                            );
                          }
                        }}
                      />
                      <button type="submit" aria-label="开始搜索">
                        <ArrowUpRight size={16} />
                      </button>
                    </form>
                    {searching ? (
                      <div className="search-status">
                        <LoaderCircle size={14} className="spin" />
                        正在搜索 {searchProgress}%
                        <button
                          onClick={() => {
                            searchEpoch.current++;
                            setSearching(false);
                          }}
                        >
                          停止
                        </button>
                      </div>
                    ) : (
                      <div className="sidebar-caption">
                        {searchDone ? (
                          results.length ? (
                            <>
                              <span>
                                {results.length} 个页面 · 共 {totalMatches} 处
                              </span>
                              <div className="search-nav">
                                <span>
                                  {activeMatch >= 0
                                    ? `${activeMatch + 1}/${totalMatches}`
                                    : `-/${totalMatches}`}
                                </span>
                                <button
                                  type="button"
                                  className="icon-button"
                                  aria-label="上一处匹配"
                                  title="上一处匹配（Shift + Enter）"
                                  onClick={() =>
                                    jumpToSearchMatch(
                                      activeMatch <= 0
                                        ? searchMatches.length - 1
                                        : activeMatch - 1,
                                    )
                                  }
                                >
                                  <ChevronLeft size={14} />
                                </button>
                                <button
                                  type="button"
                                  className="icon-button"
                                  aria-label="下一处匹配"
                                  title="下一处匹配（Enter）"
                                  onClick={() =>
                                    jumpToSearchMatch(
                                      activeMatch < 0 ? 0 : activeMatch + 1,
                                    )
                                  }
                                >
                                  <ChevronRight size={14} />
                                </button>
                              </div>
                            </>
                          ) : (
                            "0 个页面包含结果"
                          )
                        ) : (
                          "输入关键词，按 Enter 搜索"
                        )}
                      </div>
                    )}
                    {results.map((r) => (
                      <button
                        className={`search-result ${
                          searchMatches[activeMatch]?.page === r.page
                            ? "active"
                            : ""
                        }`}
                        key={r.page}
                        onClick={() => {
                          const firstIdx = searchMatches.findIndex(
                            (m) => m.page === r.page,
                          );
                          if (firstIdx >= 0) jumpToSearchMatch(firstIdx);
                          else navigate(r.page);
                        }}
                      >
                        <span>
                          第 {printedPage(r.page, book.pageOffset, labels)} 页
                          {r.count > 1 && (
                            <em className="search-count">{r.count} 处</em>
                          )}
                        </span>
                        <p>{r.text}</p>
                      </button>
                    ))}
                    {searchDone && !results.length && (
                      <div className="sidebar-empty">
                        <Search size={27} strokeWidth={1.2} />
                        <p>没有找到相关文字</p>
                        <span>无文字层的扫描版需要先做 OCR。</span>
                      </div>
                    )}
                  </>
                )}
              </div>
              <div className="sidebar-bottom">
                <span className={saved === "error" ? "error-text" : ""}>
                  {saved === "saving" ? (
                    <LoaderCircle size={13} className="spin" />
                  ) : saved === "saved" ? (
                    <Check size={13} />
                  ) : (
                    <X size={13} />
                  )}{" "}
                  {saved === "saved"
                    ? "阅读资料已保存"
                    : saved === "saving"
                      ? "正在保存…"
                      : "保存失败"}
                </span>
              </div>
            </aside>
            <WorkspaceView
              workspace={workspace}
              books={library.books}
              onAction={workspaceAction}
              onOpen={(groupId) => {
                openingGroup.current = groupId;
                void chooseFile();
              }}
              renderTab={(readerTab, index) => {
                const document = pool.documents[readerTab.bookId],
                  stored = library.books.find(
                    (b) => b.id === readerTab.bookId,
                  )!;
                const activate = () => {
                  if (activeTab?.id !== readerTab.id)
                    workspaceAction({ type: "select", tabId: readerTab.id });
                };
                if (!document)
                  return (
                    <div
                      className="workspace-file-state"
                      onPointerDown={activate}
                    >
                      <strong>{stored.title}</strong>
                      <p>{pool.errors[stored.id] || "正在打开教材…"}</p>
                      {pool.errors[stored.id] && (
                        <>
                          <button
                            className="secondary-button"
                            onClick={() => {
                              activate();
                              setMissingBook(stored);
                            }}
                          >
                            重新定位 PDF
                          </button>
                          <button className="text-button" onClick={pool.retry}>
                            重试
                          </button>
                        </>
                      )}
                      <button
                        className="text-button"
                        onClick={() =>
                          workspaceAction({
                            type: "close",
                            tabId: readerTab.id,
                          })
                        }
                      >
                        关闭此标签
                      </button>
                    </div>
                  );
                return (
                  <Reader
                    key={readerTab.id}
                    pdf={document.pdf}
                    position={readerTab.position}
                    mode={readerTab.mode}
                    marks={stored.marks}
                    inkStrokes={stored.inkStrokes || []}
                    pen={pen}
                    onInkChange={(change) => changeInk(stored.id, change)}
                    tool={
                      outlineEditing && activeTab?.id !== readerTab.id
                        ? "select"
                        : tool
                    }
                    labels={document.labels}
                    pageOffset={stored.pageOffset}
                    search={readerTab.query}
                    activeSearchMatch={
                      activeTab?.id === readerTab.id &&
                      activeMatch >= 0 &&
                      searchMatches[activeMatch]
                        ? {
                            ...searchMatches[activeMatch],
                            ticket: searchMatchTicket,
                          }
                        : null
                    }
                    spreadCover={!!stored.spreadCover}
                    onToggleSpreadCover={() =>
                      updateLibrary((l) => ({
                        ...l,
                        books: l.books.map((b) =>
                          b.id === stored.id
                            ? { ...b, spreadCover: !b.spreadCover }
                            : b,
                        ),
                      }))
                    }
                    marginCrop={stored.marginCrop}
                    onMarginCrop={(crop) => {
                      const nextCrop = normalizeMarginCrop(crop);
                      updateLibrary((l) => ({
                        ...l,
                        books: l.books.map((b) => {
                          if (b.id !== stored.id) return b;
                          if (!nextCrop) {
                            const { marginCrop: _, ...rest } = b;
                            return rest;
                          }
                          return { ...b, marginCrop: nextCrop };
                        }),
                      }));
                    }}
                    jumpTicket={jumps[readerTab.id] || 0}
                    secondary={index === 1}
                    keyboardZoomActive={
                      activeTab?.id === readerTab.id &&
                      !settings &&
                      !busy &&
                      !passwordPrompt &&
                      !installingUpdate
                    }
                    onActivate={activate}
                    onPosition={(position) =>
                      modifyTab(readerTab.id, (t) => ({ ...t, position }))
                    }
                    onNavigate={(page, offset) =>
                      navigateTab(readerTab.id, page, true, offset)
                    }
                    onJumpSplit={(page, offset) =>
                      jumpToSplit(readerTab.id, page, offset)
                    }
                    onMark={(page, rects, quote, kind, color, openNotes) =>
                      addMark(
                        readerTab.id,
                        page,
                        rects,
                        quote,
                        kind,
                        color,
                        openNotes,
                      )
                    }
                    onFocusMark={(id) => {
                      activate();
                      focusMark(id);
                    }}
                  />
                );
              }}
            />
            {right && (
              <aside className="notes-panel">
                <div className="active-document-caption" title={book.title}>
                  笔记归属：{book.title}
                </div>
                <div className="notes-heading">
                  <h2>
                    <MessageSquare size={17} />
                    标注与笔记<span>{book.marks.length}</span>
                  </h2>
                  <div className="notes-heading-actions">
                    <button
                      className="icon-button"
                      title="导出批注 PDF 副本"
                      aria-label="导出批注 PDF 副本"
                      disabled={
                        !pdf ||
                        !!busy ||
                        (!(book.inkStrokes?.length || 0) &&
                          !book.marks.some((m) => m.rects.length > 0))
                      }
                      onClick={() => void exportHandwriting(true)}
                    >
                      <FileOutput size={16} />
                    </button>
                    <button
                      className="icon-button"
                      title="导出 HTML 笔记（含区域截图）"
                      aria-label="导出 HTML 笔记"
                      onClick={() => void exportRichNotes()}
                    >
                      <FileCode2 size={16} />
                    </button>
                    <button
                      className="icon-button"
                      title="导出 Markdown 笔记"
                      onClick={() => void exportNotes()}
                    >
                      <Download size={16} />
                    </button>
                  </div>
                </div>
                <div className="note-composer">
                  <span>
                    第{" "}
                    {printedPage(
                      activeTab?.draft?.page || book.position.page,
                      book.pageOffset,
                      labels,
                    )}{" "}
                    页 · 写下你的想法
                  </span>
                  <textarea
                    placeholder="一个疑问，一点理解…"
                    maxLength={100000}
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    aria-label="新笔记"
                  />
                  <button
                    className="small-primary"
                    disabled={!noteDraft.trim()}
                    onClick={addNote}
                  >
                    <Plus size={14} />
                    添加笔记
                  </button>
                </div>
                <div className="notes-list">
                  {book.marks.length ? (
                    book.marks
                      .slice()
                      .sort((a, b) => a.page - b.page || a.created - b.created)
                      .map((m) => (
                        <article
                          id={`mark-${m.id}`}
                          className={`note-card ${focusedMark === m.id ? "focused" : ""}`}
                          key={m.id}
                        >
                          <div className="note-meta">
                            <button onClick={() => void navigateToMark(m)}>
                              {m.kind === "highlight" ? (
                                <Highlighter size={13} />
                              ) : m.kind === "area" ? (
                                <Scan size={13} />
                              ) : (
                                <MessageSquare size={13} />
                              )}
                              第 {printedPage(m.page, book.pageOffset, labels)}{" "}
                              页
                            </button>
                            {m.kind === "highlight" && (
                              <div className="note-colors" aria-label="高亮颜色">
                                {HIGHLIGHT_COLORS.map((color) => (
                                  <button
                                    key={color}
                                    type="button"
                                    className={`note-color color-${color} ${
                                      (m.color || "yellow") === color
                                        ? "active"
                                        : ""
                                    }`}
                                    aria-label={`改为${
                                      color === "yellow"
                                        ? "黄色"
                                        : color === "green"
                                          ? "绿色"
                                          : color === "blue"
                                            ? "蓝色"
                                            : "红色"
                                    }高亮`}
                                    onClick={() =>
                                      updateBook((b) => ({
                                        ...b,
                                        marks: b.marks.map((mark) =>
                                          mark.id === m.id
                                            ? {
                                                ...mark,
                                                color:
                                                  color === "yellow"
                                                    ? undefined
                                                    : color,
                                              }
                                            : mark,
                                        ),
                                      }))
                                    }
                                  />
                                ))}
                              </div>
                            )}
                            <button
                              className="icon-button delete-button"
                              title="删除标注"
                              onClick={() => {
                                const removed = m;
                                const targetBookId = book.id;
                                updateBook((b) => ({
                                  ...b,
                                  marks: b.marks.filter(
                                    (mark) => mark.id !== m.id,
                                  ),
                                }));
                                notify("已删除标注", {
                                  label: "撤销删除",
                                  run: () => {
                                    updateLibrary((l) => ({
                                      ...l,
                                      books: l.books.map((b) =>
                                        b.id === targetBookId &&
                                        !b.marks.some(
                                          (mark) => mark.id === removed.id,
                                        )
                                          ? {
                                              ...b,
                                              marks: [...b.marks, removed],
                                            }
                                          : b,
                                      ),
                                    }));
                                    setFocusedMark(removed.id);
                                  },
                                });
                              }}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                          {m.quote && (
                            <blockquote onClick={() => void navigateToMark(m)}>
                              {m.quote}
                            </blockquote>
                          )}
                          {m.kind === "area" && (
                            <>
                              <button
                                className="area-reference"
                                onClick={() => void navigateToMark(m)}
                              >
                                {pdf && m.rects[0] && (
                                  <AreaSnippet
                                    pdf={pdf}
                                    page={m.page}
                                    rect={m.rects[0]}
                                    rotation={book.position.rotation}
                                  />
                                )}
                                <span>
                                  <Scan size={15} />
                                  查看框选区域
                                  <ArrowUpRight size={13} />
                                </span>
                              </button>
                              <div className="area-mark-actions">
                                <button
                                  type="button"
                                  className="text-button area-ocr-button"
                                  disabled={ocrBusyId === m.id || !pdf}
                                  onClick={() => void ocrAreaMark(m)}
                                >
                                  <ScanText size={13} />
                                  {ocrBusyId === m.id ? "正在识别…" : "OCR 识别"}
                                </button>
                              </div>
                            </>
                          )}
                          <textarea
                            aria-label={`第 ${m.page} 页的标注笔记`}
                            placeholder="添加一点想法…"
                            value={m.note}
                            onChange={(e) =>
                              updateBook((b) => ({
                                ...b,
                                marks: b.marks.map((mark) =>
                                  mark.id === m.id
                                    ? { ...mark, note: e.target.value }
                                    : mark,
                                ),
                              }))
                            }
                          />
                          <div className="note-tag-bar">
                            {PRESET_TAGS.map((tag) => {
                              const nextNote = toggleNoteTag(m.note, tag);
                              const active =
                                nextNote !==
                                (m.note.trim()
                                  ? `${m.note.trim()} #${tag}`
                                  : `#${tag}`);
                              return (
                                <button
                                  key={tag}
                                  type="button"
                                  className={`note-tag-chip ${active ? "active" : ""}`}
                                  onClick={() =>
                                    updateBook((b) => ({
                                      ...b,
                                      marks: b.marks.map((mark) =>
                                        mark.id === m.id
                                          ? { ...mark, note: nextNote }
                                          : mark,
                                      ),
                                    }))
                                  }
                                >
                                  #{tag}
                                </button>
                              );
                            })}
                          </div>
                        </article>
                      ))
                  ) : (
                    <div className="sidebar-empty">
                      <Highlighter size={29} strokeWidth={1.2} />
                      <p>让阅读留下痕迹</p>
                      <span>
                        选择“高亮”后拖选文字，
                        <br />
                        或用“框选”标记图表与扫描页。
                      </span>
                    </div>
                  )}
                </div>
              </aside>
            )}
          </div>
        </>
      )}
      {missingBook && (
        <div className="modal-backdrop">
          <section
            className="settings-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="relink-title"
          >
            <div className="modal-heading">
              <h2 id="relink-title">重新定位 PDF</h2>
              <button
                className="icon-button"
                title="关闭重新定位"
                onClick={() => setMissingBook(null)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="setting-section">
              <p>
                无法读取《{missingBook.title}
                》的原文件。书架、进度、笔记和目录已保留。
              </p>
              {missingBook.path && (
                <p className="file-path">原路径：{missingBook.path}</p>
              )}
              <p>
                请选择同一份 PDF
                的新位置，确认内容一致后恢复关联。升级软件不会移动或包含你的原
                PDF。
              </p>
              <button
                className="primary-button"
                onClick={() => void relocateBook()}
              >
                选择原 PDF 的新位置
              </button>
            </div>
          </section>
        </div>
      )}
      <div hidden={!settings}>
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSettings(false);
          }}
        >
          <section
            className="settings-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-title"
          >
            <div className="modal-heading">
              <h2 id="settings-title">阅读设置</h2>
              <button
                className="icon-button"
                title="关闭设置"
                onClick={() => setSettings(false)}
              >
                <X size={19} />
              </button>
            </div>
            <div className="setting-section">
              <h3>本地资料</h3>
              <p>
                备份包含书架、进度、书签与标注，不包含 PDF
                原文件。恢复时与现有资料合并。
              </p>
              <div className="setting-buttons">
                <button
                  className="secondary-button"
                  onClick={() => void backup()}
                >
                  <Download size={15} />
                  导出备份
                </button>
                <button
                  className="secondary-button"
                  onClick={() => backupInput.current?.click()}
                >
                  <Upload size={15} />
                  恢复备份
                </button>
              </div>
              {storageError && (
                <p className="error-text">
                  书库读取异常，自动保存已暂停。导出备份会保留原始数据，不会导出空书库。可重试读取或恢复有效备份。
                  <button
                    className="text-button"
                    onClick={() => void retryLoad()}
                  >
                    重试读取书库
                  </button>
                </p>
              )}
              {saved === "error" && !storageError && (
                <p className="error-text">
                  最新修改尚未保存，请先导出当前资料。
                  <button className="text-button" onClick={() => void flush()}>
                    重试保存
                  </button>
                </p>
              )}
            </div>
            <BackupPanel
              visible={settings}
              disabled={!initialized || !!busy || installingUpdate}
              storageError={storageError}
              preview={recoveryPreview}
              onPreview={setRecoveryPreview}
              onCreate={manualBackup}
              onRestore={recoverLibrary}
              onError={reportFailure}
            />
            {book && (
              <div className="setting-section">
                <h3>校准教材页码</h3>
                <p>
                  当前文件第 {book.position.page} 页，在教材上印刷的页码是：
                </p>
                <form
                  className="offset-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!/^\d+$/.test(offsetInput.trim())) {
                      notify("请输入有效的整数页码");
                      return;
                    }
                    updateBook((b) => ({
                      ...b,
                      pageOffset: b.position.page - Number(offsetInput),
                    }));
                    notify("页码已校准");
                  }}
                >
                  <input
                    aria-label="印刷页码"
                    value={offsetInput}
                    onChange={(e) => setOffsetInput(e.target.value)}
                    placeholder="例如 1"
                  />
                  <button className="secondary-button">应用</button>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      updateBook((b) => ({ ...b, pageOffset: 0 }));
                      notify("已恢复 PDF 默认页码");
                    }}
                  >
                    重置
                  </button>
                </form>
              </div>
            )}
            <div className="setting-section">
              <h3>
                <Keyboard size={16} />
                常用快捷键
              </h3>
              <div className="shortcut-grid">
                <span>打开 PDF</span>
                <kbd>{primaryKey} O</kbd>
                <span>全文搜索</span>
                <kbd>{primaryKey} F</kbd>
                <span>添加书签</span>
                <kbd>{primaryKey} B</kbd>
                <span>返回阅读位置</span>
                <kbd>Alt ←</kbd>
                <span>上一页 / 下一页</span>
                <kbd>← / →</kbd>
                <span>全屏阅读</span>
                <kbd>{isMac ? "⌃ ⌘ F" : "F11"}</kbd>
                <span>放大 / 缩小内容</span>
                <kbd>{primaryKey} + / -</kbd>
                <span>鼠标所在阅读区缩放</span>
                <kbd>{zoomGestureHint}</kbd>
              </div>
            </div>
            <UpdatePanel
              visible={settings}
              beforeInstall={saveBeforeUpdate}
              onInstallingChange={setInstallingUpdate}
              onAvailable={() =>
                notify("发现新版本，可在“设置与备份 → 软件更新”下载升级。")
              }
            />
            <div className="settings-foot">
              <Brand />
              <span>{appVersion} · 莱茵档案</span>
            </div>
            <BuildDetails />
            <details className="brand-attribution">
              <summary>关于莱茵档案</summary>
              <p>
                莱茵生命 Logo
                参考《明日方舟》，标志权利归各自权利人所有；本应用与官方无隶属关系。
              </p>
              <p>
                矢量复刻路径来源：LBEILC / RhineLabUI。相关代码 Copyright © 2026
                LBEILC，采用 MIT 许可。字体使用本机系统字体。
              </p>
            </details>
          </section>
        </div>
      </div>
      {passwordPrompt && (
        <div className="modal-backdrop">
          <form
            className="password-modal"
            onSubmit={(e) => {
              e.preventDefault();
              passwordPrompt.update(password);
              if (passwordPrompt.id === "opening") setBusy("正在解锁教材…");
              dismissPassword(passwordPrompt.id);
              setPassword("");
            }}
          >
            <h2>这本 PDF 需要密码</h2>
            <p>{passwordPrompt.title}</p>
            <p>
              {passwordPrompt.wrong
                ? "密码不正确，请重新输入。"
                : "密码只用于本次打开，不会保存。"}
            </p>
            <input
              type="password"
              autoFocus
              aria-label="PDF 密码"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <div className="setting-buttons">
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  passwordPrompt.cancel();
                  dismissPassword(passwordPrompt.id);
                }}
              >
                取消
              </button>
              <button className="primary-button" disabled={!password}>
                打开
              </button>
            </div>
          </form>
        </div>
      )}
      {(busy || !initialized) && !passwordPrompt && (
        <div className="loading-overlay">
          <div>
            <LoaderCircle size={24} className="spin" />
            <span>{busy || "正在整理书架…"}</span>
          </div>
        </div>
      )}
      {dragging && (
        <div className="drop-overlay">
          <FileText size={40} />
          <h2>松开，开始阅读</h2>
          <p>你的 PDF 会保留在本机</p>
        </div>
      )}
      {failure && (
        <ErrorNotice
          key={failure.at}
          failure={failure}
          onDismiss={() => setFailure(null)}
          onBackups={() => {
            setSettings(true);
            setFailure(null);
          }}
          onRetry={
            failure.operation === "save"
              ? flush
              : failure.operation === "load"
                ? retryLoad
                : undefined
          }
        />
      )}
      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.action && (
            <button
              className="toast-action"
              onClick={() => {
                toast.action!.run();
                setToast(null);
              }}
            >
              {toast.action.label}
            </button>
          )}
          <button aria-label="关闭提示" onClick={() => setToast(null)}>
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
