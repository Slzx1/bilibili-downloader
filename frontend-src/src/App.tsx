import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { Settings } from "lucide-react";
import {
  API,
  type AppSettings,
  type BatchStatus,
  type BiliLoginStatus,
  type CrashLogData,
  type FileItem,
  type HistoryItem,
  type ParseResult,
} from "./lib/api";
import { cleanError } from "./lib/format";
import { BEZIER, SPRING } from "./lib/motion";
import { BatchPanel } from "./components/BatchPanel";
import { type ActiveCard, DownloadPanel } from "./components/DownloadPanel";
import { LibraryPanel } from "./components/LibraryPanel";
import { LiquidGlassFilters } from "./components/LiquidGlass";
import { AccountSettingsModal, DisclaimerModal } from "./components/Modals";
import {
  AnimatedThemeButton,
  DynamicIslandToast,
  SegmentedControl,
  type ThemeMode,
  type ToastPayload,
} from "./components/Primitives";

declare global {
  interface Window {
    AndroidBridge?: {
      isSystemDark?: () => boolean;
      onThemeChanged?: (isDark: boolean) => void;
    };
    __onSystemThemeChange?: (isDark: boolean) => void;
  }
}

const THEME_MODES: ThemeMode[] = ["auto", "light", "dark"];
const THEME_LABELS: Record<ThemeMode, string> = {
  auto: "主题：跟随系统",
  light: "主题：浅色",
  dark: "主题：深色",
};

function getSavedThemeMode(): ThemeMode {
  try {
    const m = localStorage.getItem("vf_theme_mode") as ThemeMode | null;
    if (m && THEME_MODES.includes(m)) return m;
    const legacy = localStorage.getItem("vf_theme");
    if (legacy === "light" || legacy === "dark") return legacy;
  } catch {
    // ignore
  }
  return "auto";
}

function getSystemDark(): boolean {
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.isSystemDark === "function") {
      return !!window.AndroidBridge.isSystemDark();
    }
  } catch {
    // ignore
  }
  return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

function applyDomTheme(mode: ThemeMode, overrideSysDark: boolean | null = null) {
  const sysDark = overrideSysDark !== null ? overrideSysDark : getSystemDark();
  const isDark = mode === "dark" || (mode === "auto" && sysDark);
  document.documentElement.setAttribute("data-theme-mode", mode);
  if (isDark) document.documentElement.setAttribute("data-theme", "dark");
  else document.documentElement.removeAttribute("data-theme");
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.onThemeChanged === "function") {
      window.AndroidBridge.onThemeChanged(isDark);
    }
  } catch {
    // ignore
  }
  return isDark;
}

function formatBatchSummary(batch: BatchStatus): {
  text: string;
  type: "info" | "success" | "error";
} {
  const c = batch.completed || 0;
  const f = batch.failed || 0;
  const x = batch.cancelled || 0;
  const parts: string[] = [];
  if (c > 0) parts.push(`完成 ${c} 项`);
  if (f > 0) parts.push(`失败 ${f} 项`);
  if (x > 0) parts.push(`取消 ${x} 项`);
  return {
    text: parts.join("，") || "队列已结束",
    type: f > 0 ? "error" : c > 0 ? "success" : "info",
  };
}

export default function App() {
  const isAndroid = typeof window !== "undefined" && !!window.AndroidBridge;

  // 导航与主题
  const [activeTab, setActiveTab] = useState<"single" | "batch" | "library">("single");
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getSavedThemeMode());
  const themeModeRef = useRef<ThemeMode>(themeMode);
  themeModeRef.current = themeMode;

  // 灵动岛 Toast
  const [toast, setToast] = useState<ToastPayload | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastSeqRef = useRef(0);

  const showToast = useCallback(
    (message: string, type: "info" | "success" | "error" = "info") => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      const id = ++toastSeqRef.current;
      setToast({ id, message, type });
      const duration = type === "error" ? 2800 : 1500;
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, duration);
    },
    []
  );

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }, []);

  // 应用设置、B站账号、崩溃日志、免责声明
  const [settings, setSettings] = useState<AppSettings>({
    platforms: ["bilibili", "youtube"],
    can_open_folder: false,
    proxy: "",
    effective_proxy: "",
  });
  const [biliUser, setBiliUser] = useState<BiliLoginStatus | null>(null);
  const [crashLog, setCrashLog] = useState<CrashLogData>({ available: false, log: "" });
  const [modalState, setModalState] = useState<{
    open: boolean;
    tab: "account" | "network";
  }>({ open: false, tab: "account" });
  const [disclaimerOpen, setDisclaimerOpen] = useState(false);

  // 解析 & 独立活跃任务卡片
  const [parsedData, setParsedData] = useState<ParseResult | null>(null);
  const [parsing, setParsing] = useState(false);
  const [creatingTask, setCreatingTask] = useState(false);
  const [activeCards, setActiveCards] = useState<ActiveCard[]>([]);
  const sseMapRef = useRef<Map<string, { close: () => void; cancelledByUser?: boolean }>>(
    new Map()
  );
  const cardBatchTimersRef = useRef<Map<string, number>>(new Map());

  // 批量页状态
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchStatus, setBatchStatus] = useState<BatchStatus | null>(null);
  const batchTimerRef = useRef<number | null>(null);

  // 记录与本地文件
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [refreshingLib, setRefreshingLib] = useState(false);

  const topbarRef = useRef<HTMLElement>(null);

  // 同步 Android 品牌标题 & --topbar-h 精确高度
  useEffect(() => {
    if (isAndroid) document.title = "BV Loader";
    const el = topbarRef.current;
    if (!el) return;
    const syncH = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 0) document.documentElement.style.setProperty("--topbar-h", `${h}px`);
    };
    syncH();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(syncH);
      ro.observe(el);
      return () => ro.disconnect();
    }
  }, [isAndroid]);

  // 三态主题实时同步（Android onConfigurationChanged + 桌面 prefers-color-scheme）
  useEffect(() => {
    applyDomTheme(themeMode);
  }, [themeMode]);

  useEffect(() => {
    const mq = window.matchMedia
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;
    const onMqChange = (e: MediaQueryListEvent) => {
      if (themeModeRef.current === "auto") applyDomTheme("auto", e.matches);
    };
    if (mq) {
      if (typeof mq.addEventListener === "function") mq.addEventListener("change", onMqChange);
      else if (typeof mq.addListener === "function") mq.addListener(onMqChange);
    }
    window.__onSystemThemeChange = (isDark: boolean) => {
      if (themeModeRef.current === "auto") applyDomTheme("auto", !!isDark);
    };
    return () => {
      if (mq) {
        if (typeof mq.removeEventListener === "function")
          mq.removeEventListener("change", onMqChange);
        else if (typeof mq.removeListener === "function") mq.removeListener(onMqChange);
      }
    };
  }, []);

  // Magic UI 风格：View Transitions 圆形扩散切换深浅色
  const handleToggleTheme = useCallback(
    (origin: { x: number; y: number }) => {
      const idx = THEME_MODES.indexOf(themeModeRef.current);
      const next = THEME_MODES[(idx + 1) % THEME_MODES.length];
      try {
        localStorage.setItem("vf_theme_mode", next);
        localStorage.removeItem("vf_theme");
      } catch {
        // ignore
      }

      const prevDark = document.documentElement.getAttribute("data-theme") === "dark";
      const nextDark = next === "dark" || (next === "auto" && getSystemDark());
      const doc = document as Document & {
        startViewTransition?: (cb: () => void) => { ready: Promise<void> };
      };

      const commit = () => {
        setThemeMode(next);
        applyDomTheme(next);
      };

      if (
        prevDark !== nextDark &&
        typeof doc.startViewTransition === "function" &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        const maxRadius = Math.hypot(
          Math.max(origin.x, window.innerWidth - origin.x),
          Math.max(origin.y, window.innerHeight - origin.y)
        );
        const vt = doc.startViewTransition(commit);
        vt.ready
          .then(() => {
            document.documentElement.animate(
              {
                clipPath: [
                  `circle(0px at ${origin.x}px ${origin.y}px)`,
                  `circle(${maxRadius}px at ${origin.x}px ${origin.y}px)`,
                ],
              },
              {
                duration: 420,
                easing: "cubic-bezier(0.22, 1, 0.36, 1)",
                pseudoElement: "::view-transition-new(root)",
              }
            );
          })
          .catch(() => {});
      } else {
        commit();
      }
      showToast(THEME_LABELS[next], "info");
    },
    [showToast]
  );

  // 数据加载
  const loadHistory = useCallback(async () => {
    try {
      const { items } = await API.getHistory(100, 0);
      setHistoryItems(items || []);
    } catch {
      // ignore
    }
  }, []);

  const loadFiles = useCallback(async () => {
    try {
      const list = await API.getFiles();
      setFiles(list || []);
    } catch {
      // ignore
    }
  }, []);

  const refreshLibrary = useCallback(
    async (animate = true) => {
      if (animate) setRefreshingLib(true);
      await Promise.all([loadHistory(), loadFiles()]);
      if (animate) window.setTimeout(() => setRefreshingLib(false), 360);
    },
    [loadHistory, loadFiles]
  );

  const loadCrashLog = useCallback(async () => {
    try {
      const res = await API.getCrashLog();
      setCrashLog(res);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const maybeShowDisclaimer = (backendDismissed: boolean) => {
      let dismissed = backendDismissed;
      try {
        if (
          localStorage.getItem("vf_disclaimer_dismissed") === "permanent" ||
          sessionStorage.getItem("vf_disclaimer_dismissed") === "session"
        ) {
          dismissed = true;
        }
      } catch {
        // ignore
      }
      if (!dismissed) setDisclaimerOpen(true);
    };

    API.getSettings()
      .then((s) => {
        setSettings(s);
        maybeShowDisclaimer(!!s.disclaimer_dismissed);
      })
      .catch(() => maybeShowDisclaimer(false));

    API.getBiliStatus()
      .then((st) => setBiliUser(st))
      .catch(() => {});

    loadCrashLog();
    loadHistory();
    loadFiles();

    return () => {
      sseMapRef.current.forEach((entry) => entry.close());
      sseMapRef.current.clear();
      cardBatchTimersRef.current.forEach((t) => window.clearInterval(t));
      cardBatchTimersRef.current.clear();
      if (batchTimerRef.current) window.clearInterval(batchTimerRef.current);
    };
  }, [loadCrashLog, loadHistory, loadFiles]);

  // 单任务 SSE 订阅
  const subscribeSingleTask = useCallback(
    (
      taskId: string,
      meta: { title: string; badge: string; audioOnly: boolean },
      initialPercent = 0
    ) => {
      const cardId = `task-${taskId}`;
      const prev = sseMapRef.current.get(cardId);
      if (prev) prev.close();

      setActiveCards((cards) => {
        const nextCard: ActiveCard = {
          cardId,
          kind: "single",
          taskId,
          title: meta.title,
          badge: meta.badge,
          audioOnly: meta.audioOnly,
          progress: {
            status: "pending",
            percent: initialPercent,
            speed: initialPercent > 0 ? "断点续传中" : "",
            eta: "",
          },
        };
        const exists = cards.some((c) => c.cardId === cardId);
        return exists
          ? cards.map((c) => (c.cardId === cardId ? nextCard : c))
          : [nextCard, ...cards];
      });

      const handle = { close: () => {}, cancelledByUser: false };
      const sub = API.subscribeProgress(
        taskId,
        (msg) => {
          setActiveCards((cards) =>
            cards.map((c) =>
              c.cardId === cardId && c.kind === "single"
                ? { ...c, progress: { ...c.progress, ...msg } }
                : c
            )
          );
          if (msg.type === "completed") {
            showToast(meta.audioOnly ? "音频已保存" : "下载完成", "success");
            loadHistory();
            loadFiles();
          } else if (msg.type === "cancelled") {
            if (!handle.cancelledByUser) showToast("已取消下载", "info");
          } else if (msg.type === "error") {
            showToast(cleanError(msg.error), "error");
          }
        },
        (err) => {
          showToast(err.message || "进度连接异常", "error");
        },
        () => {
          sseMapRef.current.delete(cardId);
        }
      );
      handle.close = sub.close;
      sseMapRef.current.set(cardId, handle);
    },
    [showToast, loadHistory, loadFiles]
  );

  // 单页多P 队列轮询
  const startActiveBatchPolling = useCallback(
    (batchId: string, meta: { title: string; badge: string }) => {
      const cardId = `batch-${batchId}`;
      const oldTimer = cardBatchTimersRef.current.get(cardId);
      if (oldTimer) window.clearInterval(oldTimer);

      setActiveCards((cards) => {
        if (cards.some((c) => c.cardId === cardId)) return cards;
        return [
          { cardId, kind: "batch", batchId, title: meta.title, badge: meta.badge, batch: null },
          ...cards,
        ];
      });

      const fetchOnce = async () => {
        try {
          const b = await API.getBatchStatus(batchId);
          setActiveCards((cards) =>
            cards.map((c) =>
              c.cardId === cardId && c.kind === "batch" ? { ...c, batch: b } : c
            )
          );
          const done = (b.completed || 0) + (b.failed || 0) + (b.cancelled || 0);
          if (done >= b.total && b.total > 0) {
            const t = cardBatchTimersRef.current.get(cardId);
            if (t) {
              window.clearInterval(t);
              cardBatchTimersRef.current.delete(cardId);
            }
            const summary = formatBatchSummary(b);
            showToast(summary.text, summary.type);
            loadHistory();
            loadFiles();
          }
        } catch {
          // ignore
        }
      };

      fetchOnce();
      const timer = window.setInterval(fetchOnce, 1200);
      cardBatchTimersRef.current.set(cardId, timer);
    },
    [showToast, loadHistory, loadFiles]
  );

  // 解析
  const handleParse = async (url: string) => {
    setParsing(true);
    try {
      const data = await API.parse(url);
      setParsedData(data);
    } catch (e) {
      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
      setParsedData(null);
    } finally {
      setParsing(false);
    }
  };

  // 单视频 / 多P 启动下载
  const handleStartSingleDownload = async (opts: {
    audioOnly: boolean;
    formatId: string | null;
    formatLabel: string;
    downloadSubtitles: boolean;
    selectedPages: number[];
  }) => {
    if (!parsedData) return;
    const hasPages = (parsedData.pages || []).length > 1;
    setCreatingTask(true);
    try {
      if (opts.selectedPages.length > 1) {
        const { batch_id } = await API.batch(
          [parsedData.url],
          opts.formatId,
          opts.downloadSubtitles,
          opts.audioOnly,
          opts.selectedPages,
          false
        );
        startActiveBatchPolling(batch_id, {
          title: parsedData.title || parsedData.url,
          badge: `${opts.selectedPages.length}P · ${opts.formatLabel}`,
        });
        showToast(`已加入下载队列 (${opts.selectedPages.length}P)`, "info");
        return;
      }

      const page =
        opts.selectedPages.length === 1
          ? opts.selectedPages[0]
          : parsedData.current_page || null;
      const { task_id } = await API.download(
        parsedData.url,
        opts.formatId,
        opts.downloadSubtitles,
        opts.audioOnly,
        hasPages ? page : null
      );
      let taskTitle = parsedData.title || parsedData.url;
      if (hasPages && page) {
        const pInfo = (parsedData.pages || []).find((p) => p.page === page);
        taskTitle = pInfo
          ? `${taskTitle} · P${page} ${pInfo.part}`
          : `${taskTitle} · P${page}`;
      }
      subscribeSingleTask(task_id, {
        title: taskTitle,
        badge: opts.formatLabel,
        audioOnly: opts.audioOnly,
      });
    } catch (e) {
      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
    } finally {
      setCreatingTask(false);
    }
  };

  // 单任务取消 & 重试
  const handleCancelSingle = async (taskId: string) => {
    const cardId = `task-${taskId}`;
    const entry = sseMapRef.current.get(cardId);
    if (entry) {
      entry.cancelledByUser = true;
      entry.close();
      sseMapRef.current.delete(cardId);
    }
    try {
      await API.cancelTask(taskId);
      setActiveCards((cards) =>
        cards.map((c) =>
          c.cardId === cardId && c.kind === "single"
            ? {
                ...c,
                progress: {
                  ...c.progress,
                  type: "cancelled",
                  status: "cancelled",
                  speed: "",
                  eta: "",
                },
              }
            : c
        )
      );
      showToast("已取消下载", "info");
    } catch (e) {
      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
    }
  };

  const handleRetrySingle = async (taskId: string) => {
    const cardId = `task-${taskId}`;
    const card = activeCards.find((c) => c.cardId === cardId);
    if (!card || card.kind !== "single") return;
    const isResume =
      card.progress.status === "failed" || card.progress.type === "error";
    const initPct = isResume ? Number(card.progress.percent) || 0 : 0;
    try {
      await API.retryTask(taskId);
      subscribeSingleTask(
        taskId,
        { title: card.title, badge: card.badge, audioOnly: card.audioOnly },
        initPct
      );
      showToast(isResume ? "正在断点续传" : "已重新开始下载", "info");
    } catch (e) {
      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
    }
  };

  const handleCancelActiveBatch = async (batchId: string) => {
    const cardId = `batch-${batchId}`;
    const timer = cardBatchTimersRef.current.get(cardId);
    if (timer) {
      window.clearInterval(timer);
      cardBatchTimersRef.current.delete(cardId);
    }
    try {
      const b = await API.cancelBatch(batchId);
      setActiveCards((cards) =>
        cards.map((c) =>
          c.cardId === cardId && c.kind === "batch" ? { ...c, batch: b } : c
        )
      );
      showToast("已取消队列任务", "info");
    } catch (e) {
      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
    }
  };

  const handleCancelActiveBatchTask = async (taskId: string, batchId: string) => {
    const cardId = `batch-${batchId}`;
    try {
      await API.cancelTask(taskId);
      const b = await API.getBatchStatus(batchId);
      setActiveCards((cards) =>
        cards.map((c) =>
          c.cardId === cardId && c.kind === "batch" ? { ...c, batch: b } : c
        )
      );
      showToast("已取消该任务", "info");
    } catch (e) {
      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
    }
  };

  const handleRetryActiveBatchTask = async (taskId: string, batchId: string) => {
    const cardId = `batch-${batchId}`;
    const card = activeCards.find((c) => c.cardId === cardId);
    try {
      await API.retryTask(taskId);
      if (!cardBatchTimersRef.current.has(cardId)) {
        startActiveBatchPolling(batchId, {
          title: card?.title || "下载队列",
          badge: card?.badge || "",
        });
      }
      showToast("已重新加入下载", "info");
    } catch (e) {
      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
    }
  };

  const handleDismissCard = (cardId: string) => {
    const card = activeCards.find((c) => c.cardId === cardId);
    const sse = sseMapRef.current.get(cardId);
    if (sse) {
      sse.close();
      sseMapRef.current.delete(cardId);
    }
    const timer = cardBatchTimersRef.current.get(cardId);
    if (timer) {
      window.clearInterval(timer);
      cardBatchTimersRef.current.delete(cardId);
    }
    if (card?.kind === "single") {
      if (card.progress.status === "failed" || card.progress.type === "error") {
        API.cancelTask(card.taskId).catch(() => {});
      }
    } else if (card?.kind === "batch" && (card.batch?.failed || 0) > 0) {
      API.cancelBatch(card.batchId).catch(() => {});
    }
    setActiveCards((cards) => cards.filter((c) => c.cardId !== cardId));
  };

  const handleClearFinishedCards = () => {
    setActiveCards((cards) =>
      cards.filter((c) => {
        if (c.kind === "single") {
          const st = c.progress.status;
          return !(
            c.progress.type === "completed" ||
            st === "completed" ||
            c.progress.type === "cancelled" ||
            st === "cancelled"
          );
        }
        if (!c.batch) return true;
        const done =
          (c.batch.completed || 0) + (c.batch.failed || 0) + (c.batch.cancelled || 0);
        return !(done >= c.batch.total && c.batch.total > 0 && (c.batch.failed || 0) === 0);
      })
    );
  };

  // 批量页轮询与操作
  const stopBatchPolling = () => {
    if (batchTimerRef.current) {
      window.clearInterval(batchTimerRef.current);
      batchTimerRef.current = null;
    }
  };

  const startBatchPolling = useCallback(
    async (batchId: string) => {
      stopBatchPolling();
      const fetchOnce = async () => {
        try {
          const b = await API.getBatchStatus(batchId);
          setBatchStatus(b);
          const done = (b.completed || 0) + (b.failed || 0) + (b.cancelled || 0);
          if (done >= b.total && b.total > 0) {
            stopBatchPolling();
            setBatchBusy(false);
            const summary = formatBatchSummary(b);
            showToast(summary.text, summary.type);
            loadHistory();
            loadFiles();
          }
        } catch {
          // ignore
        }
      };
      await fetchOnce();
      batchTimerRef.current = window.setInterval(fetchOnce, 1200);
    },
    [showToast, loadHistory, loadFiles]
  );

  const handleStartBatch = async (opts: {
    urls: string[];
    formatId: string | null;
    downloadSubtitles: boolean;
    audioOnly: boolean;
    expandPages: boolean;
  }) => {
    setBatchBusy(true);
    stopBatchPolling();
    try {
      const { batch_id, count } = await API.batch(
        opts.urls,
        opts.formatId,
        opts.downloadSubtitles,
        opts.audioOnly,
        null,
        opts.expandPages
      );
      if (count > opts.urls.length) {
        showToast(`已自动展开为 ${count} 个分P任务`, "info");
      }
      await startBatchPolling(batch_id);
    } catch (e) {
      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
      setBatchBusy(false);
    }
  };

  const handleCancelBatchAll = async (batchId: string) => {
    try {
      const b = await API.cancelBatch(batchId);
      stopBatchPolling();
      setBatchBusy(false);
      setBatchStatus(b);
      showToast("已取消队列任务", "info");
    } catch (e) {
      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
    }
  };

  const handleCancelBatchItem = async (taskId: string, batchId: string) => {
    try {
      await API.cancelTask(taskId);
      const b = await API.getBatchStatus(batchId);
      setBatchStatus(b);
      const done = (b.completed || 0) + (b.failed || 0) + (b.cancelled || 0);
      if (done >= b.total && b.total > 0) {
        stopBatchPolling();
        setBatchBusy(false);
      }
      showToast("已取消该任务", "info");
    } catch (e) {
      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
    }
  };

  const handleRetryBatchItem = async (taskId: string, batchId: string) => {
    try {
      await API.retryTask(taskId);
      if (!batchTimerRef.current) {
        setBatchBusy(true);
        startBatchPolling(batchId);
      }
      showToast("已重新加入下载", "info");
    } catch (e) {
      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
    }
  };

  // 顶栏账号入口状态
  const loggedIn = !!biliUser?.logged_in;
  const hasAvatar = loggedIn && !!biliUser?.face;
  const hasYouTube =
    Array.isArray(settings.platforms) && settings.platforms.includes("youtube");
  const showSettingsBtn = hasYouTube || crashLog.available;

  return (
    <MotionConfig reducedMotion="user">
      <LiquidGlassFilters />
      <DynamicIslandToast toast={toast} onDismiss={dismissToast} />

      <div className="app-shell">
        <header ref={topbarRef} className="topbar liquid-topbar">
          <div className="topbar-inner">
            <div className="brand">
              <h1 className="brand-name">{isAndroid ? "BV Loader" : "VideoFetcher"}</h1>
            </div>

            <SegmentedControl
              variant="nav"
              layoutId="main-nav-pill"
              ariaLabel="功能导航"
              value={activeTab}
              onChange={(next) => {
                setActiveTab(next);
                if (next === "library") refreshLibrary(false);
              }}
              options={[
                { value: "single", label: "下载" },
                { value: "batch", label: "批量" },
                { value: "library", label: "记录" },
              ]}
            />

            <div className="topbar-actions">
              <motion.button
                type="button"
                id="account-btn"
                className={`account-pill${hasAvatar ? " is-avatar-only" : ""}`}
                title={loggedIn && biliUser?.uname ? biliUser.uname : "B站账号"}
                aria-label="B站账号"
                whileTap={{ scale: 0.94 }}
                transition={SPRING.micro}
                onClick={() => setModalState({ open: true, tab: "account" })}
              >
                {(!hasAvatar || biliUser?.need_refresh) && (
                  <span
                    className={`status-dot${
                      loggedIn
                        ? biliUser?.need_refresh
                          ? " is-warn"
                          : " is-online"
                        : biliUser?.expired
                          ? " is-warn"
                          : ""
                    }`}
                  />
                )}
                {hasAvatar ? (
                  <img
                    className="account-avatar"
                    src={biliUser!.face}
                    alt=""
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="account-label">
                    {loggedIn ? "已登录" : biliUser?.expired ? "已过期" : "登录"}
                  </span>
                )}
              </motion.button>

              {showSettingsBtn && (
                <motion.button
                  type="button"
                  id="settings-btn"
                  className="icon-btn"
                  title={hasYouTube ? "设置" : "诊断与日志"}
                  aria-label={hasYouTube ? "设置" : "诊断与日志"}
                  whileTap={{ scale: 0.9 }}
                  transition={SPRING.micro}
                  onClick={() => setModalState({ open: true, tab: "network" })}
                >
                  <Settings size={17} strokeWidth={1.9} />
                </motion.button>
              )}

              <AnimatedThemeButton mode={themeMode} onToggle={handleToggleTheme} />
            </div>
          </div>
        </header>

        <main className="main-content">
          <AnimatePresence mode="wait" initial={false}>
            {activeTab === "single" && (
              <motion.section
                key="panel-single"
                className="tab-panel"
                role="tabpanel"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -5, transition: { duration: 0.14, ease: BEZIER.crispExit } }}
                transition={{ duration: 0.24, ease: BEZIER.emphasized }}
              >
                <DownloadPanel
                  parsedData={parsedData}
                  parsing={parsing}
                  creatingTask={creatingTask}
                  activeCards={activeCards}
                  onParse={handleParse}
                  onStartDownload={handleStartSingleDownload}
                  onCancelSingle={handleCancelSingle}
                  onRetrySingle={handleRetrySingle}
                  onCancelBatch={handleCancelActiveBatch}
                  onCancelBatchTask={handleCancelActiveBatchTask}
                  onRetryBatchTask={handleRetryActiveBatchTask}
                  onDismissCard={handleDismissCard}
                  onClearFinishedCards={handleClearFinishedCards}
                  onToast={showToast}
                />
              </motion.section>
            )}

            {activeTab === "batch" && (
              <motion.section
                key="panel-batch"
                className="tab-panel"
                role="tabpanel"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -5, transition: { duration: 0.14, ease: BEZIER.crispExit } }}
                transition={{ duration: 0.24, ease: BEZIER.emphasized }}
              >
                <BatchPanel
                  hasYouTube={hasYouTube}
                  busy={batchBusy}
                  batchStatus={batchStatus}
                  onStartBatch={handleStartBatch}
                  onCancelAll={handleCancelBatchAll}
                  onCancelTask={handleCancelBatchItem}
                  onRetryTask={handleRetryBatchItem}
                  onToast={showToast}
                />
              </motion.section>
            )}

            {activeTab === "library" && (
              <motion.section
                key="panel-library"
                className="tab-panel"
                role="tabpanel"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -5, transition: { duration: 0.14, ease: BEZIER.crispExit } }}
                transition={{ duration: 0.24, ease: BEZIER.emphasized }}
              >
                <LibraryPanel
                  historyItems={historyItems}
                  files={files}
                  canOpenFolder={!!settings.can_open_folder}
                  refreshing={refreshingLib}
                  onRefresh={() => refreshLibrary(true)}
                  onOpenDir={async () => {
                    try {
                      await API.openDownloadDir();
                    } catch (e) {
                      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
                    }
                  }}
                  onDeleteHistory={async (id) => {
                    try {
                      await API.deleteHistory(id);
                      showToast("已删除", "success");
                      await Promise.all([loadHistory(), loadFiles()]);
                    } catch (e) {
                      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
                    }
                  }}
                  onBatchDeleteHistory={async (ids) => {
                    try {
                      const { deleted } = await API.batchDeleteHistory(ids);
                      showToast(`已删除 ${deleted} 条`, "success");
                      await Promise.all([loadHistory(), loadFiles()]);
                    } catch (e) {
                      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
                    }
                  }}
                  onDeleteFile={async (name) => {
                    try {
                      await API.deleteFile(name);
                      showToast("已删除文件", "success");
                      await loadFiles();
                    } catch (e) {
                      showToast(cleanError(e instanceof Error ? e.message : ""), "error");
                    }
                  }}
                  onToast={showToast}
                />
              </motion.section>
            )}
          </AnimatePresence>
        </main>
      </div>

      <AccountSettingsModal
        open={modalState.open}
        initialTab={modalState.tab}
        biliUser={biliUser}
        settings={settings}
        crashLog={crashLog}
        onClose={() => setModalState((s) => ({ ...s, open: false }))}
        onBiliUserChange={setBiliUser}
        onSettingsChange={setSettings}
        onRefreshCrashLog={loadCrashLog}
        onClearCrashLog={async () => {
          const res = await API.clearCrashLog();
          setCrashLog(res);
        }}
        onToast={showToast}
      />

      <DisclaimerModal
        open={disclaimerOpen}
        onCloseSession={() => {
          try {
            sessionStorage.setItem("vf_disclaimer_dismissed", "session");
          } catch {
            // ignore
          }
          setDisclaimerOpen(false);
        }}
        onClosePermanent={async () => {
          try {
            localStorage.setItem("vf_disclaimer_dismissed", "permanent");
          } catch {
            // ignore
          }
          setDisclaimerOpen(false);
          try {
            await API.saveSettings({ disclaimer_dismissed: true });
          } catch {
            // ignore
          }
        }}
      />
    </MotionConfig>
  );
}
