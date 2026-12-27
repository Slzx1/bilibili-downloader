// =========================================================
// app.js - 主应用编排：导航、解析下载、多P、批量、扫码登录、主题与设置
// =========================================================

document.addEventListener("DOMContentLoaded", () => {
  const state = {
    parsedData: null,
    activeTasks: new Map(), // cardId -> { kind: "single"|"batch", id, es?, timer?, meta }
    batchTimer: null,
    batchId: null,
    qrTimer: null,
    qrKey: null,
    biliUser: null,
    addingAccount: false,
    themeMode: "auto",
    settings: { platforms: ["bilibili", "youtube"], can_open_folder: false, proxy: "", effective_proxy: "" },
    activeTab: "single",
    activeLib: "history",
  };

  /* ---------- DOM 引用 ---------- */
  const urlInput = document.getElementById("url-input");
  const platformTag = document.getElementById("platform-tag");
  const clearUrlBtn = document.getElementById("clear-url-btn");
  const pasteUrlBtn = document.getElementById("paste-url-btn");
  const parseBtn = document.getElementById("parse-btn");
  const parseResult = document.getElementById("parse-result");
  const activeTasksSection = document.getElementById("active-tasks");
  const activeTasksList = document.getElementById("active-tasks-list");
  const clearDoneTasksBtn = document.getElementById("clear-done-tasks-btn");

  const batchUrls = document.getElementById("batch-urls");
  const batchQualitySelect = document.getElementById("batch-quality-select");
  const batchSubtitles = document.getElementById("batch-subtitles");
  const batchDownloadBtn = document.getElementById("batch-download-btn");
  const batchDownloadAudioBtn = document.getElementById("batch-download-audio-btn");
  const batchStatusEl = document.getElementById("batch-status");

  const historyList = document.getElementById("history-list");
  const filesList = document.getElementById("files-list");
  const historyView = document.getElementById("history-view");
  const filesView = document.getElementById("files-view");
  const openDirBtn = document.getElementById("open-dir-btn");
  const refreshLibraryBtn = document.getElementById("refresh-library-btn");

  const accountBtn = document.getElementById("account-btn");
  const accountDot = document.getElementById("account-dot");
  const accountAvatar = document.getElementById("account-avatar");
  const accountLabel = document.getElementById("account-label");
  const settingsBtn = document.getElementById("settings-btn");
  const themeToggleBtn = document.getElementById("theme-toggle-btn");

  const modal = document.getElementById("settings-modal");
  const modalCloseBtn = document.getElementById("modal-close-btn");
  const modalTabAccount = document.getElementById("modal-tab-account");
  const modalTabNetwork = document.getElementById("modal-tab-network");
  const modalPaneAccount = document.getElementById("modal-pane-account");
  const modalPaneNetwork = document.getElementById("modal-pane-network");

  const biliLoggedIn = document.getElementById("bili-logged-in");
  const biliLoggedOut = document.getElementById("bili-logged-out");
  const profileAvatar = document.getElementById("profile-avatar");
  const profileUname = document.getElementById("profile-uname");
  const profileVip = document.getElementById("profile-vip");
  const profileStatus = document.getElementById("profile-status");
  const biliRescanBtn = document.getElementById("bili-rescan-btn");
  const biliLogoutBtn = document.getElementById("bili-logout-btn");
  const biliAccountsList = document.getElementById("bili-accounts-list");
  const biliAddAccountBtn = document.getElementById("bili-add-account-btn");
  const qrBackRow = document.getElementById("qr-back-row");
  const qrBackBtn = document.getElementById("qr-back-btn");

  const qrBox = document.getElementById("qr-box");
  const qrStatusText = document.getElementById("qr-status-text");
  const qrRefreshBtn = document.getElementById("qr-refresh-btn");
  const biliSessdataInput = document.getElementById("bili-sessdata-input");
  const biliSaveBtn = document.getElementById("bili-save-btn");

  const proxyInput = document.getElementById("proxy-input");
  const proxySaveBtn = document.getElementById("proxy-save-btn");
  const proxyClearBtn = document.getElementById("proxy-clear-btn");
  const proxyEffective = document.getElementById("proxy-effective");

  /* ---------- 滑动标签指示器 ---------- */
  const navTabsEl = document.querySelector(".nav-tabs");
  const libSegmentedEl = document.querySelector("#panel-library .segmented");
  const modalSegmentedEl = document.querySelector("#settings-modal .segmented");

  function syncTabIndicator(container, instant = false) {
    if (!container) return;
    const indicator = container.querySelector(".tab-indicator");
    const activeBtn = container.querySelector(".is-active:not([hidden])");
    if (!indicator || !activeBtn) return;
    const width = activeBtn.offsetWidth;
    if (!width) return;
    if (instant) {
      indicator.style.transition = "none";
    }
    indicator.style.width = width + "px";
    indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
    indicator.classList.add("is-ready");
    if (instant) {
      indicator.offsetWidth; // 强制回流后再恢复过渡，避免首次加载滑入
      indicator.style.transition = "";
    }
  }

  function syncAllVisibleIndicators(instant = false) {
    syncTabIndicator(navTabsEl, instant);
    if (!document.getElementById("panel-library").hidden) {
      syncTabIndicator(libSegmentedEl, instant);
    }
    if (!modal.hidden) {
      syncTabIndicator(modalSegmentedEl, instant);
    }
  }

  window.addEventListener("resize", () => syncAllVisibleIndicators(true));

  /* ---------- 三态主题切换（跟随系统 / 浅色 / 深色） ---------- */
  const THEME_MODES = ["auto", "light", "dark"];
  const THEME_LABELS = {
    auto: "主题：跟随系统",
    light: "主题：浅色",
    dark: "主题：深色",
  };
  const darkMediaQuery = window.matchMedia
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

  function getSavedThemeMode() {
    try {
      const m = localStorage.getItem("vf_theme_mode");
      if (THEME_MODES.includes(m)) return m;
      const legacy = localStorage.getItem("vf_theme");
      if (legacy === "light" || legacy === "dark") return legacy;
    } catch (_) {}
    return "auto";
  }

  function getSystemDark() {
    try {
      if (window.AndroidBridge && typeof window.AndroidBridge.isSystemDark === "function") {
        return !!window.AndroidBridge.isSystemDark();
      }
    } catch (_) {}
    return !!(darkMediaQuery && darkMediaQuery.matches);
  }

  function applyTheme(mode, overrideSystemDark = null) {
    const safeMode = THEME_MODES.includes(mode) ? mode : "auto";
    state.themeMode = safeMode;
    const sysDark = overrideSystemDark !== null ? !!overrideSystemDark : getSystemDark();
    const isDark = safeMode === "dark" || (safeMode === "auto" && sysDark);

    document.documentElement.setAttribute("data-theme-mode", safeMode);
    if (isDark) {
      document.documentElement.setAttribute("data-theme", "dark");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }

    const label = THEME_LABELS[safeMode];
    themeToggleBtn.title = label;
    themeToggleBtn.setAttribute("aria-label", label);

    try {
      if (window.AndroidBridge && typeof window.AndroidBridge.onThemeChanged === "function") {
        window.AndroidBridge.onThemeChanged(isDark);
      }
    } catch (_) {}
  }

  state.themeMode = getSavedThemeMode();
  applyTheme(state.themeMode);

  themeToggleBtn.addEventListener("click", () => {
    const idx = THEME_MODES.indexOf(state.themeMode);
    const next = THEME_MODES[(idx + 1) % THEME_MODES.length];
    try {
      localStorage.setItem("vf_theme_mode", next);
      localStorage.removeItem("vf_theme");
    } catch (_) {}
    applyTheme(next);
    UI.showToast(THEME_LABELS[next], "info");
  });

  // 监听桌面端浏览器系统深浅色切换
  if (darkMediaQuery) {
    const handleMediaChange = (e) => {
      if (state.themeMode === "auto") {
        applyTheme("auto", e.matches);
      }
    };
    if (typeof darkMediaQuery.addEventListener === "function") {
      darkMediaQuery.addEventListener("change", handleMediaChange);
    } else if (typeof darkMediaQuery.addListener === "function") {
      darkMediaQuery.addListener(handleMediaChange);
    }
  }

  // 接收 Android 原生 onConfigurationChanged 实时推送
  window.__onSystemThemeChange = (isDark) => {
    if (state.themeMode === "auto") {
      applyTheme("auto", !!isDark);
    }
  };

  /* ---------- 顶部主导航 ---------- */
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    syncTabIndicator(navTabsEl);
    document.getElementById("panel-single").hidden = tab !== "single";
    document.getElementById("panel-batch").hidden = tab !== "batch";
    document.getElementById("panel-library").hidden = tab !== "library";
    if (tab === "library") {
      requestAnimationFrame(() => syncTabIndicator(libSegmentedEl, true));
      refreshLibrary(false);
    }
  }

  /* ---------- 记录子标签 ---------- */
  document.querySelectorAll("[data-lib]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeLib = btn.dataset.lib;
      document.querySelectorAll("[data-lib]").forEach((b) => {
        const active = b.dataset.lib === state.activeLib;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      syncTabIndicator(libSegmentedEl);
      historyView.hidden = state.activeLib !== "history";
      filesView.hidden = state.activeLib !== "files";
    });
  });

  /* ---------- 平台识别 ---------- */
  function detectPlatform(raw) {
    const text = (raw || "").trim();
    const low = text.toLowerCase();
    if (low.includes("youtube.com") || low.includes("youtu.be")) return "youtube";
    if (low.includes("bilibili.com") || low.includes("b23.tv") || /\bBV[0-9A-Za-z]{10}\b/.test(text)) {
      return "bilibili";
    }
    return "";
  }

  function syncUrlFieldUI() {
    const val = urlInput.value;
    clearUrlBtn.hidden = !val;
    const p = detectPlatform(val);
    if (p) {
      platformTag.hidden = false;
      platformTag.textContent = p === "bilibili" ? "B站" : "YouTube";
      platformTag.className = "platform-tag is-" + p;
    } else {
      platformTag.hidden = true;
    }
  }

  urlInput.addEventListener("input", syncUrlFieldUI);
  urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") handleParse();
  });

  clearUrlBtn.addEventListener("click", () => {
    urlInput.value = "";
    syncUrlFieldUI();
    urlInput.focus();
  });

  pasteUrlBtn.addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        urlInput.value = text.trim();
        syncUrlFieldUI();
        urlInput.focus();
      }
    } catch (_) {
      urlInput.focus();
      UI.showToast("请使用 Ctrl+V 粘贴", "info");
    }
  });

  /* ---------- 错误文案简化 ---------- */
  function cleanError(msg) {
    if (!msg || typeof msg !== "string") return "操作失败";
    return msg.replace(/^\[[a-z_]+\]\s*/i, "");
  }

  /* ---------- 解析流程（不影响下方正在进行的下载任务） ---------- */
  parseBtn.addEventListener("click", handleParse);

  async function handleParse() {
    const url = urlInput.value.trim();
    if (!url) {
      UI.showToast("请输入视频链接", "error");
      urlInput.focus();
      return;
    }
    parseBtn.disabled = true;
    parseBtn.textContent = "解析中…";

    try {
      const data = await API.parse(url);
      state.parsedData = data;
      UI.renderParseResult(data);
      updatePageSelectionSummary();
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
      UI.clearParseResult();
      state.parsedData = null;
    } finally {
      parseBtn.disabled = false;
      parseBtn.textContent = "解析";
    }
  }

  /* ---------- 单视频 / 多P 交互 ---------- */
  function getSelectedFormat() {
    const checked = parseResult.querySelector('input[name="format-id"]:checked');
    if (!checked) return { id: null, label: "" };
    const chip = checked.closest(".format-chip");
    const resEl = chip ? chip.querySelector(".chip-res") : null;
    return { id: checked.value, label: resEl ? resEl.textContent : "" };
  }

  function getSelectedPages() {
    const boxes = parseResult.querySelectorAll(".page-checkbox:checked");
    return Array.from(boxes)
      .map((cb) => parseInt(cb.value, 10))
      .filter((n) => !isNaN(n) && n >= 1);
  }

  function updatePageSelectionSummary() {
    const grid = document.getElementById("pages-grid");
    if (!grid) return;
    const all = grid.querySelectorAll(".page-checkbox");
    const checked = grid.querySelectorAll(".page-checkbox:checked");
    const label = document.getElementById("pages-count-label");
    if (label) {
      label.textContent = `分P · 已选 ${checked.length} / ${all.length}`;
    }
    const dlBtn = document.getElementById("download-btn");
    const audioBtn = document.getElementById("download-audio-btn");
    if (dlBtn) {
      dlBtn.textContent = checked.length > 1 ? `下载视频 (${checked.length}P)` : "下载视频";
    }
    if (audioBtn) {
      audioBtn.textContent = checked.length > 1 ? `仅音频 (${checked.length}P)` : "仅音频 MP3";
    }
  }

  parseResult.addEventListener("change", (e) => {
    if (e.target.name === "format-id") {
      parseResult.querySelectorAll(".format-chip").forEach((chip) => {
        const input = chip.querySelector("input");
        chip.classList.toggle("is-selected", !!(input && input.checked));
      });
    } else if (e.target.classList.contains("page-checkbox")) {
      const chip = e.target.closest(".page-chip");
      if (chip) chip.classList.toggle("is-checked", e.target.checked);
      updatePageSelectionSummary();
    }
  });

  parseResult.addEventListener("click", (e) => {
    const dlBtn = e.target.closest("#download-btn");
    if (dlBtn) {
      handleSingleDownload(false);
      return;
    }
    const audioBtn = e.target.closest("#download-audio-btn");
    if (audioBtn) {
      handleSingleDownload(true);
      return;
    }
    const selectAllBtn = e.target.closest("#pages-select-all");
    if (selectAllBtn) {
      const boxes = parseResult.querySelectorAll(".page-checkbox");
      const allChecked = Array.from(boxes).every((b) => b.checked);
      boxes.forEach((b) => {
        b.checked = !allChecked;
        const chip = b.closest(".page-chip");
        if (chip) chip.classList.toggle("is-checked", b.checked);
      });
      selectAllBtn.textContent = allChecked ? "全选" : "取消全选";
      updatePageSelectionSummary();
      return;
    }
    const invertBtn = e.target.closest("#pages-select-invert");
    if (invertBtn) {
      parseResult.querySelectorAll(".page-checkbox").forEach((b) => {
        b.checked = !b.checked;
        const chip = b.closest(".page-chip");
        if (chip) chip.classList.toggle("is-checked", b.checked);
      });
      updatePageSelectionSummary();
    }
  });

  function setSingleBtns(disabled) {
    const v = document.getElementById("download-btn");
    const a = document.getElementById("download-audio-btn");
    if (v) v.disabled = disabled;
    if (a) a.disabled = disabled;
  }

  const batchExpandPages = document.getElementById("batch-expand-pages");

  function syncClearDoneBtn() {
    if (!clearDoneTasksBtn || !activeTasksList) return;
    const hasDone = !!activeTasksList.querySelector(
      '.active-task-card[data-state="completed"], .active-task-card[data-state="cancelled"]'
    );
    clearDoneTasksBtn.hidden = !hasDone;
  }

  function dismissActiveCard(cardId) {
    const entry = state.activeTasks.get(cardId);
    const card = activeTasksList
      ? activeTasksList.querySelector('.active-task-card[data-card-id="' + cardId + '"]')
      : null;
    const wasFailed = card && card.dataset.state === "failed";
    if (entry) {
      if (entry.es) entry.es.close();
      if (entry.timer) clearInterval(entry.timer);
      // 移除失败卡片时一并清理保留的断点分片缓存，避免占用磁盘空间
      if (wasFailed) {
        if (entry.kind === "single") API.cancelTask(entry.id).catch(() => {});
        else if (entry.kind === "batch") API.cancelBatch(entry.id).catch(() => {});
      }
      state.activeTasks.delete(cardId);
    }
    UI.removeActiveTaskCard(cardId);
    syncClearDoneBtn();
  }

  if (clearDoneTasksBtn) {
    clearDoneTasksBtn.addEventListener("click", () => {
      activeTasksList
        .querySelectorAll(
          '.active-task-card[data-state="completed"], .active-task-card[data-state="cancelled"]'
        )
        .forEach((card) => dismissActiveCard(card.dataset.cardId));
    });
  }

  if (activeTasksList) {
    activeTasksList.addEventListener("click", (e) => {
      const dismissBtn = e.target.closest("[data-dismiss-card]");
      if (dismissBtn) {
        dismissActiveCard(dismissBtn.dataset.dismissCard);
        return;
      }
      const cancelSingle = e.target.closest("[data-cancel-task]");
      if (cancelSingle) {
        handleCancelSingleTask(cancelSingle.dataset.cancelTask);
        return;
      }
      const retrySingle = e.target.closest("[data-retry-task]");
      if (retrySingle) {
        handleRetrySingleTask(retrySingle.dataset.retryTask);
        return;
      }
      const cancelBatchBtn = e.target.closest("[data-cancel-batch]");
      if (cancelBatchBtn) {
        handleCancelActiveBatch(cancelBatchBtn.dataset.cancelBatch);
        return;
      }
      const cancelBatchTask = e.target.closest("[data-cancel-batch-task]");
      if (cancelBatchTask) {
        const bId = cancelBatchTask.dataset.batchId;
        if (bId) handleCancelActiveBatchTask(cancelBatchTask.dataset.cancelBatchTask, bId);
        return;
      }
      const retryBatchTask = e.target.closest("[data-retry-batch-task]");
      if (retryBatchTask) {
        const bId = retryBatchTask.dataset.batchId;
        if (bId) handleRetryActiveBatchTask(retryBatchTask.dataset.retryBatchTask, bId);
      }
    });
  }

  async function handleSingleDownload(audioOnly) {
    if (!state.parsedData) return;
    const data = state.parsedData;
    const url = data.url;
    const fmt = audioOnly ? { id: null, label: "MP3" } : getSelectedFormat();
    const subsCb = !audioOnly && document.getElementById("download-subtitles");
    const downloadSubs = !!(subsCb && subsCb.checked);
    const hasPages = (data.pages || []).length > 1;
    const selectedPages = hasPages ? getSelectedPages() : [];

    if (hasPages && selectedPages.length === 0) {
      UI.showToast("请至少选择一个分P", "error");
      return;
    }

    setSingleBtns(true);
    try {
      // 勾选多个分P：创建独立多P队列卡片
      if (selectedPages.length > 1) {
        const { batch_id } = await API.batch(
          [url],
          fmt.id,
          downloadSubs,
          audioOnly,
          selectedPages,
          false
        );
        const meta = {
          title: data.title || url,
          badge: `${selectedPages.length}P · ${audioOnly ? "MP3" : fmt.label || "视频"}`,
        };
        startActiveBatchPolling(batch_id, meta);
        UI.showToast(`已加入下载队列 (${selectedPages.length}P)`, "info");
        return;
      }

      // 单视频或单个分P：创建独立任务卡片，不阻塞继续解析其他链接
      const page = selectedPages.length === 1 ? selectedPages[0] : (data.current_page || null);
      const { task_id } = await API.download(url, fmt.id, downloadSubs, audioOnly, hasPages ? page : null);
      let taskTitle = data.title || url;
      if (hasPages && page) {
        const pInfo = (data.pages || []).find((p) => p.page === page);
        taskTitle = pInfo ? `${taskTitle} · P${page} ${pInfo.part}` : `${taskTitle} · P${page}`;
      }
      const meta = { title: taskTitle, badge: audioOnly ? "MP3" : fmt.label || "视频", audioOnly };
      subscribeSingleTask(task_id, meta);
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    } finally {
      // 任务创建后立即恢复按钮，支持继续解析与并发下载其他视频
      setSingleBtns(false);
    }
  }

  function subscribeSingleTask(taskId, meta = {}, initialPercent = 0) {
    const cardId = "task-" + taskId;
    const prev = state.activeTasks.get(cardId);
    if (prev && prev.es) prev.es.close();

    UI.renderProgress(
      taskId,
      { status: "pending", percent: initialPercent, speed: initialPercent > 0 ? "断点续传中" : "", eta: "" },
      meta
    );
    syncClearDoneBtn();

    const entry = { kind: "single", id: taskId, meta, es: null, lastPercent: initialPercent, cancelledByUser: false };
    state.activeTasks.set(cardId, entry);

    entry.es = API.subscribeProgress(
      taskId,
      (msg) => {
        if (typeof msg.percent === "number") entry.lastPercent = msg.percent;
        UI.renderProgress(taskId, msg, meta);
        if (msg.type === "completed") {
          UI.showToast(meta.audioOnly ? "音频已保存" : "下载完成", "success");
          syncClearDoneBtn();
          loadHistory();
          loadFiles();
        } else if (msg.type === "cancelled") {
          if (!entry.cancelledByUser) UI.showToast("已取消下载", "info");
          syncClearDoneBtn();
        } else if (msg.type === "error") {
          UI.showToast(cleanError(msg.error), "error");
          syncClearDoneBtn();
        }
      },
      (err) => {
        UI.showToast(err.message || "进度连接异常", "error");
        syncClearDoneBtn();
      },
      () => {
        entry.es = null;
        syncClearDoneBtn();
      }
    );
  }

  async function handleCancelSingleTask(taskId) {
    const cardId = "task-" + taskId;
    const entry = state.activeTasks.get(cardId);
    if (entry) {
      entry.cancelledByUser = true;
      if (entry.es) {
        entry.es.close();
        entry.es = null;
      }
    }
    try {
      await API.cancelTask(taskId);
      const pct = entry ? entry.lastPercent || 0 : 0;
      UI.renderProgress(
        taskId,
        { type: "cancelled", status: "cancelled", percent: pct, speed: "", eta: "" },
        (entry && entry.meta) || {}
      );
      syncClearDoneBtn();
      UI.showToast("已取消下载", "info");
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    }
  }

  async function handleRetrySingleTask(taskId) {
    const cardId = "task-" + taskId;
    const existing = state.activeTasks.get(cardId);
    const meta = (existing && existing.meta) || {};
    const card = activeTasksList
      ? activeTasksList.querySelector('.active-task-card[data-card-id="' + cardId + '"]')
      : null;
    const isResume = card && card.dataset.state === "failed";
    const initPct = isResume && existing ? existing.lastPercent || 0 : 0;
    try {
      await API.retryTask(taskId);
      subscribeSingleTask(taskId, meta, initPct);
      UI.showToast(isResume ? "正在断点续传" : "已重新开始下载", "info");
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    }
  }

  function formatBatchDoneToast(batch) {
    const c = batch.completed || 0;
    const f = batch.failed || 0;
    const x = batch.cancelled || 0;
    const parts = [];
    if (c > 0) parts.push(`完成 ${c} 项`);
    if (f > 0) parts.push(`失败 ${f} 项`);
    if (x > 0) parts.push(`取消 ${x} 项`);
    return {
      text: parts.join("，") || "队列已结束",
      type: f > 0 ? "error" : c > 0 ? "success" : "info",
    };
  }

  function startActiveBatchPolling(batchId, meta = {}) {
    const cardId = "batch-" + batchId;
    const prev = state.activeTasks.get(cardId);
    if (prev && prev.timer) clearInterval(prev.timer);

    const entry = { kind: "batch", id: batchId, meta, timer: null };
    state.activeTasks.set(cardId, entry);

    const fetchOnce = async () => {
      try {
        const batch = await API.getBatchStatus(batchId);
        UI.renderBatchStatus(batch, "active-card", meta);
        syncClearDoneBtn();
        const done = (batch.completed || 0) + (batch.failed || 0) + (batch.cancelled || 0);
        if (done >= batch.total && batch.total > 0) {
          if (entry.timer) {
            clearInterval(entry.timer);
            entry.timer = null;
          }
          const summary = formatBatchDoneToast(batch);
          UI.showToast(summary.text, summary.type);
          loadHistory();
          loadFiles();
        }
      } catch (_) {}
    };

    fetchOnce();
    entry.timer = setInterval(fetchOnce, 1200);
  }

  async function handleRetryActiveBatchTask(taskId, batchId) {
    const cardId = "batch-" + batchId;
    const entry = state.activeTasks.get(cardId);
    try {
      await API.retryTask(taskId);
      if (!entry || !entry.timer) {
        startActiveBatchPolling(batchId, (entry && entry.meta) || {});
      }
      UI.showToast("已重新加入下载", "info");
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    }
  }

  async function handleCancelActiveBatchTask(taskId, batchId) {
    const cardId = "batch-" + batchId;
    const entry = state.activeTasks.get(cardId);
    try {
      await API.cancelTask(taskId);
      const batch = await API.getBatchStatus(batchId);
      UI.renderBatchStatus(batch, "active-card", (entry && entry.meta) || {});
      syncClearDoneBtn();
      UI.showToast("已取消该任务", "info");
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    }
  }

  async function handleCancelActiveBatch(batchId) {
    const cardId = "batch-" + batchId;
    const entry = state.activeTasks.get(cardId);
    try {
      const batch = await API.cancelBatch(batchId);
      if (entry && entry.timer) {
        clearInterval(entry.timer);
        entry.timer = null;
      }
      UI.renderBatchStatus(batch, "active-card", (entry && entry.meta) || {});
      syncClearDoneBtn();
      UI.showToast("已取消队列任务", "info");
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    }
  }

  /* ---------- 批量下载 ---------- */
  function setBatchBtns(disabled) {
    batchDownloadBtn.disabled = disabled;
    batchDownloadAudioBtn.disabled = disabled;
  }

  function stopBatchPolling() {
    if (state.batchTimer) {
      clearInterval(state.batchTimer);
      state.batchTimer = null;
    }
  }

  async function pollBatch(batchId) {
    const fetchOnce = async () => {
      try {
        const batch = await API.getBatchStatus(batchId);
        UI.renderBatchStatus(batch, "batch-status");
        const done = (batch.completed || 0) + (batch.failed || 0) + (batch.cancelled || 0);
        if (done >= batch.total && batch.total > 0) {
          stopBatchPolling();
          setBatchBtns(false);
          const summary = formatBatchDoneToast(batch);
          UI.showToast(summary.text, summary.type);
          loadHistory();
          loadFiles();
        }
      } catch (_) {}
    };

    await fetchOnce();
    state.batchTimer = setInterval(fetchOnce, 1200);
  }

  async function handleBatchDownload(audioOnly) {
    const urls = batchUrls.value
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (urls.length === 0) {
      UI.showToast("请输入至少一个链接", "error");
      batchUrls.focus();
      return;
    }
    const formatId = audioOnly ? null : batchQualitySelect.value || null;
    const downloadSubs = audioOnly ? false : batchSubtitles.checked;
    const expandPages = batchExpandPages ? batchExpandPages.checked : true;

    setBatchBtns(true);
    stopBatchPolling();
    try {
      const { batch_id, count } = await API.batch(
        urls,
        formatId,
        downloadSubs,
        audioOnly,
        null,
        expandPages
      );
      state.batchId = batch_id;
      if (count > urls.length) {
        UI.showToast(`已自动展开为 ${count} 个分P任务`, "info");
      }
      await pollBatch(batch_id);
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
      setBatchBtns(false);
    }
  }

  async function handleRetryBatchTask(taskId, batchId) {
    try {
      await API.retryTask(taskId);
      if (!state.batchTimer) {
        setBatchBtns(true);
        pollBatch(batchId);
      }
      UI.showToast("已重新加入下载", "info");
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    }
  }

  async function handleCancelBatchTask(taskId, batchId) {
    try {
      await API.cancelTask(taskId);
      const batch = await API.getBatchStatus(batchId);
      UI.renderBatchStatus(batch, "batch-status");
      const done = (batch.completed || 0) + (batch.failed || 0) + (batch.cancelled || 0);
      if (done >= batch.total && batch.total > 0) {
        stopBatchPolling();
        setBatchBtns(false);
      }
      UI.showToast("已取消该任务", "info");
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    }
  }

  async function handleCancelWholeBatch(batchId) {
    try {
      const batch = await API.cancelBatch(batchId);
      stopBatchPolling();
      setBatchBtns(false);
      UI.renderBatchStatus(batch, "batch-status");
      UI.showToast("已取消队列任务", "info");
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    }
  }

  batchDownloadBtn.addEventListener("click", () => handleBatchDownload(false));
  batchDownloadAudioBtn.addEventListener("click", () => handleBatchDownload(true));

  batchStatusEl.addEventListener("click", (e) => {
    const cancelAllBtn = e.target.closest("[data-cancel-batch]");
    if (cancelAllBtn && state.batchId) {
      handleCancelWholeBatch(cancelAllBtn.dataset.cancelBatch || state.batchId);
      return;
    }
    const cancelItemBtn = e.target.closest("[data-cancel-batch-task]");
    if (cancelItemBtn && state.batchId) {
      handleCancelBatchTask(cancelItemBtn.dataset.cancelBatchTask, state.batchId);
      return;
    }
    const retryBtn = e.target.closest("[data-retry-batch-task]");
    if (retryBtn && state.batchId) {
      handleRetryBatchTask(retryBtn.dataset.retryBatchTask, state.batchId);
    }
  });

  /* ---------- 两步点击确认（替代 window.confirm） ---------- */
  function confirmInline(btn, confirmText, onConfirm) {
    if (btn.dataset.armed === "1") {
      clearTimeout(Number(btn.dataset.armTimer));
      btn.dataset.armed = "";
      onConfirm();
      return;
    }
    const prevText = btn.textContent;
    btn.dataset.armed = "1";
    btn.textContent = confirmText;
    btn.classList.remove("btn-danger-ghost");
    btn.classList.add("btn-danger");
    const timer = setTimeout(() => {
      btn.dataset.armed = "";
      btn.textContent = prevText;
      btn.classList.remove("btn-danger");
      btn.classList.add("btn-danger-ghost");
    }, 3000);
    btn.dataset.armTimer = String(timer);
  }

  /* ---------- 历史与本地文件 ---------- */
  async function loadHistory() {
    try {
      const { items } = await API.getHistory(100, 0);
      UI.renderHistory(items);
    } catch (_) {
      historyList.innerHTML = '<div class="empty-state">加载失败</div>';
    }
  }

  async function loadFiles() {
    try {
      const files = await API.getFiles();
      UI.renderFiles(files);
    } catch (_) {
      filesList.innerHTML = '<div class="empty-state">加载失败</div>';
    }
  }

  async function refreshLibrary(animate = true) {
    if (animate) refreshLibraryBtn.classList.add("is-spinning");
    await Promise.all([loadHistory(), loadFiles()]);
    if (animate) setTimeout(() => refreshLibraryBtn.classList.remove("is-spinning"), 350);
  }

  refreshLibraryBtn.addEventListener("click", () => refreshLibrary(true));

  openDirBtn.addEventListener("click", async () => {
    try {
      await API.openDownloadDir();
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    }
  });

  function syncBatchDeleteBtn() {
    const checked = historyList.querySelectorAll(".history-checkbox:checked");
    const all = historyList.querySelectorAll(".history-checkbox");
    const btn = document.getElementById("history-batch-delete-btn");
    const selectAll = document.getElementById("history-select-all");
    if (btn) {
      btn.disabled = checked.length === 0;
      if (btn.dataset.armed !== "1") {
        btn.textContent = checked.length > 0 ? `删除 (${checked.length})` : "删除所选";
      }
    }
    if (selectAll && all.length > 0) {
      selectAll.checked = checked.length === all.length;
    }
  }

  historyList.addEventListener("click", (e) => {
    const delBtn = e.target.closest(".history-delete");
    if (delBtn) {
      confirmInline(delBtn, "确认删除", async () => {
        try {
          await API.deleteHistory(delBtn.dataset.id);
          UI.showToast("已删除", "success");
          loadHistory();
          loadFiles();
        } catch (err) {
          UI.showToast(cleanError(err.message), "error");
        }
      });
      return;
    }

    const batchDelBtn = e.target.closest("#history-batch-delete-btn");
    if (batchDelBtn && !batchDelBtn.disabled) {
      const checked = historyList.querySelectorAll(".history-checkbox:checked");
      if (!checked.length) return;
      confirmInline(batchDelBtn, `确认删除 ${checked.length} 项`, async () => {
        const ids = Array.from(checked).map((cb) => cb.dataset.id);
        try {
          const { deleted } = await API.batchDeleteHistory(ids);
          UI.showToast(`已删除 ${deleted} 条`, "success");
          loadHistory();
          loadFiles();
        } catch (err) {
          UI.showToast(cleanError(err.message), "error");
        }
      });
      return;
    }

    const selectAll = e.target.closest("#history-select-all");
    if (selectAll) {
      historyList.querySelectorAll(".history-checkbox").forEach((cb) => {
        cb.checked = selectAll.checked;
      });
      syncBatchDeleteBtn();
    }
  });

  historyList.addEventListener("change", (e) => {
    if (e.target.classList.contains("history-checkbox")) {
      syncBatchDeleteBtn();
    }
  });

  filesList.addEventListener("click", (e) => {
    const delBtn = e.target.closest(".file-delete");
    if (delBtn) {
      confirmInline(delBtn, "确认删除", async () => {
        try {
          await API.deleteFile(delBtn.dataset.name);
          UI.showToast("已删除文件", "success");
          loadFiles();
        } catch (err) {
          UI.showToast(cleanError(err.message), "error");
        }
      });
    }
  });

  /* ---------- B站账号（多账号管理 + 扫码登录） ---------- */
  function renderSavedAccounts(accounts) {
    if (!biliAccountsList) return;
    biliAccountsList.innerHTML = "";
    const list = Array.isArray(accounts) ? accounts : [];
    for (const acc of list) {
      const row = document.createElement("div");
      row.className = "account-row" + (acc.active ? " is-active" : "");

      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.className = "account-row-main";
      mainBtn.dataset.switchUid = acc.uid;

      if (acc.face) {
        const img = document.createElement("img");
        img.className = "account-row-avatar";
        img.src = acc.face;
        img.alt = "";
        img.referrerPolicy = "no-referrer";
        mainBtn.appendChild(img);
      } else {
        const fb = document.createElement("span");
        fb.className = "account-row-fallback";
        fb.textContent = ((acc.uname || "B").trim().charAt(0) || "B").toUpperCase();
        mainBtn.appendChild(fb);
      }

      const info = document.createElement("div");
      info.className = "account-row-info";

      const nameEl = document.createElement("span");
      nameEl.className = "account-row-name";
      nameEl.textContent = acc.uname || (acc.mid ? `UID ${acc.mid}` : "B站账号");
      info.appendChild(nameEl);

      if (acc.vip_label) {
        const vipEl = document.createElement("span");
        vipEl.className = "pill pill-vip";
        vipEl.textContent = acc.vip_label;
        info.appendChild(vipEl);
      }

      if (acc.active) {
        const activeTag = document.createElement("span");
        activeTag.className = "account-row-active-tag";
        activeTag.textContent = "当前";
        info.appendChild(activeTag);
      }

      mainBtn.appendChild(info);
      row.appendChild(mainBtn);

      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "btn btn-danger-ghost btn-xs account-row-remove";
      rmBtn.dataset.removeUid = acc.uid;
      rmBtn.textContent = "移除";
      row.appendChild(rmBtn);

      biliAccountsList.appendChild(row);
    }
  }

  function renderAccountState(status) {
    state.biliUser = status;
    const loggedIn = !!(status && status.logged_in);
    const accounts = Array.isArray(status && status.accounts) ? status.accounts : [];
    const hasAccounts = accounts.length > 0 || loggedIn;

    // 顶栏账号入口：已登录仅显示头像（避免长昵称挤占导航栏），完整昵称在弹窗内展示
    accountDot.className = "status-dot";
    accountBtn.classList.remove("is-avatar-only");
    accountBtn.removeAttribute("title");
    if (loggedIn) {
      if (status.uname) accountBtn.title = status.uname;
      if (status.face) {
        accountBtn.classList.add("is-avatar-only");
        accountAvatar.src = status.face;
        accountAvatar.hidden = false;
        accountLabel.hidden = true;
        accountDot.classList.add(status.need_refresh ? "is-warn" : "is-online");
        accountDot.hidden = !status.need_refresh;
      } else {
        accountAvatar.hidden = true;
        accountLabel.hidden = false;
        accountLabel.textContent = "已登录";
        accountDot.classList.add(status.need_refresh ? "is-warn" : "is-online");
        accountDot.hidden = false;
      }
    } else if (status && status.expired) {
      accountDot.classList.add("is-warn");
      accountDot.hidden = false;
      accountAvatar.hidden = true;
      accountLabel.hidden = false;
      accountLabel.textContent = "已过期";
    } else {
      accountDot.hidden = false;
      accountAvatar.hidden = true;
      accountLabel.hidden = false;
      accountLabel.textContent = "登录";
    }

    if (!hasAccounts) {
      state.addingAccount = false;
    }

    renderSavedAccounts(accounts);
    if (qrBackRow) {
      qrBackRow.hidden = !hasAccounts;
    }

    const showOverview = hasAccounts && !state.addingAccount;
    biliLoggedIn.hidden = !showOverview;
    biliLoggedOut.hidden = showOverview;

    if (showOverview) {
      stopQrPolling();
      profileAvatar.src = (status && status.face) || "";
      profileAvatar.hidden = !(status && status.face);
      profileUname.textContent =
        (status && status.uname) || (status && status.mid ? `UID ${status.mid}` : "B站用户");
      if (status && status.vip_label) {
        profileVip.textContent = status.vip_label;
        profileVip.hidden = false;
      } else {
        profileVip.hidden = true;
      }
      if (loggedIn) {
        profileStatus.textContent = status.need_refresh ? "登录态即将过期" : "登录有效";
      } else if (status && status.expired) {
        profileStatus.textContent = "登录已过期";
      } else {
        profileStatus.textContent = "离线状态";
      }
      biliRescanBtn.hidden = !(status && (status.need_refresh || status.expired));
    }
  }

  async function loadBiliStatus() {
    try {
      const status = await API.getBiliStatus();
      renderAccountState(status);
    } catch (_) {}
  }

  function stopQrPolling() {
    if (state.qrTimer) {
      clearInterval(state.qrTimer);
      state.qrTimer = null;
    }
    state.qrKey = null;
  }

  async function startQrLogin(asAddAccount = false) {
    stopQrPolling();
    const hasAccounts =
      state.biliUser &&
      ((Array.isArray(state.biliUser.accounts) && state.biliUser.accounts.length > 0) ||
        state.biliUser.logged_in);
    state.addingAccount = !!asAddAccount && !!hasAccounts;
    if (qrBackRow) {
      qrBackRow.hidden = !hasAccounts;
    }
    biliLoggedIn.hidden = true;
    biliLoggedOut.hidden = false;
    qrBox.innerHTML = '<div class="qr-placeholder">加载中…</div>';
    qrStatusText.className = "qr-status-text";
    qrStatusText.textContent = "正在生成二维码…";

    try {
      const { url, qrcode_key } = await API.generateBiliQr();
      state.qrKey = qrcode_key;
      qrBox.innerHTML = window.QRCodeSVG.toSvg(url);
      qrStatusText.textContent = "哔哩哔哩 App 扫码";

      state.qrTimer = setInterval(async () => {
        if (!state.qrKey || modal.hidden) {
          stopQrPolling();
          return;
        }
        try {
          const res = await API.pollBiliQr(state.qrKey);
          if (res.status === "waiting") {
            qrStatusText.className = "qr-status-text";
            qrStatusText.textContent = "哔哩哔哩 App 扫码";
          } else if (res.status === "scanned") {
            qrStatusText.className = "qr-status-text is-scanned";
            qrStatusText.textContent = "已扫码，请在手机确认";
          } else if (res.status === "expired") {
            stopQrPolling();
            qrStatusText.className = "qr-status-text is-expired";
            qrStatusText.textContent = "二维码已过期";
          } else if (res.status === "confirmed") {
            stopQrPolling();
            state.addingAccount = false;
            UI.showToast("登录成功", "success");
            if (res.user) renderAccountState(res.user);
            else await loadBiliStatus();
          } else if (res.status === "error") {
            stopQrPolling();
            qrStatusText.className = "qr-status-text is-expired";
            qrStatusText.textContent = res.message || "登录失败";
          }
        } catch (_) {}
      }, 2000);
    } catch (e) {
      qrBox.innerHTML = '<div class="qr-placeholder">生成失败</div>';
      qrStatusText.className = "qr-status-text is-expired";
      qrStatusText.textContent = cleanError(e.message);
    }
  }

  qrRefreshBtn.addEventListener("click", () => startQrLogin(state.addingAccount));
  biliRescanBtn.addEventListener("click", () => startQrLogin(true));
  if (biliAddAccountBtn) {
    biliAddAccountBtn.addEventListener("click", () => startQrLogin(true));
  }
  if (qrBackBtn) {
    qrBackBtn.addEventListener("click", () => {
      state.addingAccount = false;
      stopQrPolling();
      if (state.biliUser) renderAccountState(state.biliUser);
    });
  }

  if (biliAccountsList) {
    biliAccountsList.addEventListener("click", async (e) => {
      const rmBtn = e.target.closest("[data-remove-uid]");
      if (rmBtn) {
        const uid = rmBtn.dataset.removeUid;
        confirmInline(rmBtn, "确认移除", async () => {
          try {
            const status = await API.removeBiliAccount(uid);
            state.addingAccount = false;
            renderAccountState(status);
            UI.showToast("已移除账号", "success");
            const remaining = Array.isArray(status && status.accounts) ? status.accounts.length : 0;
            if (remaining === 0 && !modal.hidden) {
              startQrLogin(false);
            }
          } catch (err) {
            UI.showToast(cleanError(err.message), "error");
          }
        });
        return;
      }

      const switchBtn = e.target.closest("[data-switch-uid]");
      if (switchBtn) {
        const uid = switchBtn.dataset.switchUid;
        if (state.biliUser && state.biliUser.uid === uid && state.biliUser.logged_in) {
          return;
        }
        switchBtn.disabled = true;
        try {
          const status = await API.switchBiliAccount(uid);
          state.addingAccount = false;
          renderAccountState(status);
          UI.showToast(
            status && status.uname ? `已切换至 ${status.uname}` : "已切换账号",
            "success"
          );
        } catch (err) {
          UI.showToast(cleanError(err.message), "error");
        } finally {
          switchBtn.disabled = false;
        }
      }
    });
  }

  biliLogoutBtn.addEventListener("click", async () => {
    try {
      const status = await API.logoutBili();
      state.addingAccount = false;
      UI.showToast("已退出当前账号", "success");
      if (status && typeof status.logged_in === "boolean") {
        renderAccountState(status);
      } else {
        await loadBiliStatus();
      }
      const remaining =
        state.biliUser && Array.isArray(state.biliUser.accounts)
          ? state.biliUser.accounts.length
          : 0;
      if (remaining === 0) {
        startQrLogin(false);
      }
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    }
  });

  biliSaveBtn.addEventListener("click", async () => {
    const val = biliSessdataInput.value.trim();
    biliSaveBtn.disabled = true;
    try {
      await API.saveBiliConfig(val);
      biliSessdataInput.value = "";
      state.addingAccount = false;
      UI.showToast(val ? "已保存" : "已清除", "success");
      await loadBiliStatus();
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    } finally {
      biliSaveBtn.disabled = false;
    }
  });

  /* ---------- 设置与代理 ---------- */
  async function loadSettings() {
    try {
      const s = await API.getSettings();
      state.settings = s;
      openDirBtn.hidden = !s.can_open_folder;
      const hasYouTube = Array.isArray(s.platforms) && s.platforms.includes("youtube");
      modalTabNetwork.hidden = !hasYouTube;
      settingsBtn.hidden = !hasYouTube;
      renderProxyState(s);
      maybeShowDisclaimer(!!s.disclaimer_dismissed);
    } catch (_) {
      maybeShowDisclaimer(false);
    }
  }

  function renderProxyState(s) {
    proxyInput.value = s.proxy || "";
    proxyClearBtn.hidden = !s.proxy;
    proxyEffective.textContent = s.effective_proxy
      ? "当前生效：" + s.effective_proxy
      : "当前：直连";
  }

  proxySaveBtn.addEventListener("click", async () => {
    proxySaveBtn.disabled = true;
    try {
      const res = await API.saveSettings(proxyInput.value.trim());
      renderProxyState(res);
      UI.showToast("已保存", "success");
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    } finally {
      proxySaveBtn.disabled = false;
    }
  });

  proxyClearBtn.addEventListener("click", async () => {
    try {
      const res = await API.saveSettings("");
      renderProxyState(res);
      UI.showToast("已恢复自动检测", "success");
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    }
  });

  /* ---------- 弹窗控制 ---------- */
  function openModal(tab = "account") {
    state.addingAccount = false;
    modal.hidden = false;
    if (state.biliUser) renderAccountState(state.biliUser);
    switchModalTab(tab, true);
  }

  function closeModal() {
    modal.hidden = true;
    state.addingAccount = false;
    stopQrPolling();
  }

  function switchModalTab(tab, instant = false) {
    const isAccount = tab === "account";
    modalTabAccount.classList.toggle("is-active", isAccount);
    modalTabAccount.setAttribute("aria-selected", String(isAccount));
    modalTabNetwork.classList.toggle("is-active", !isAccount);
    modalTabNetwork.setAttribute("aria-selected", String(!isAccount));
    modalPaneAccount.hidden = !isAccount;
    modalPaneNetwork.hidden = isAccount;
    requestAnimationFrame(() => syncTabIndicator(modalSegmentedEl, instant));

    if (isAccount) {
      const hasAccounts =
        state.biliUser &&
        ((Array.isArray(state.biliUser.accounts) && state.biliUser.accounts.length > 0) ||
          state.biliUser.logged_in);
      if (!hasAccounts) {
        startQrLogin(false);
      }
    } else {
      stopQrPolling();
    }
  }

  accountBtn.addEventListener("click", () => openModal("account"));
  settingsBtn.addEventListener("click", () => openModal("network"));
  modalCloseBtn.addEventListener("click", closeModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.hidden) closeModal();
  });
  modalTabAccount.addEventListener("click", () => switchModalTab("account"));
  modalTabNetwork.addEventListener("click", () => switchModalTab("network"));

  /* ---------- 首次启动免责声明弹窗 ---------- */
  const disclaimerModal = document.getElementById("disclaimer-modal");
  const disclaimerSessionBtn = document.getElementById("disclaimer-close-session");
  const disclaimerPermanentBtn = document.getElementById("disclaimer-close-permanent");

  function maybeShowDisclaimer(backendDismissed) {
    if (!disclaimerModal) return;
    let dismissed = !!backendDismissed;
    try {
      if (
        localStorage.getItem("vf_disclaimer_dismissed") === "permanent" ||
        sessionStorage.getItem("vf_disclaimer_dismissed") === "session"
      ) {
        dismissed = true;
      }
    } catch (_) {}
    if (!dismissed) {
      disclaimerModal.hidden = false;
    }
  }

  if (disclaimerSessionBtn) {
    disclaimerSessionBtn.addEventListener("click", () => {
      try {
        sessionStorage.setItem("vf_disclaimer_dismissed", "session");
      } catch (_) {}
      disclaimerModal.hidden = true;
    });
  }

  if (disclaimerPermanentBtn) {
    disclaimerPermanentBtn.addEventListener("click", async () => {
      try {
        localStorage.setItem("vf_disclaimer_dismissed", "permanent");
      } catch (_) {}
      disclaimerModal.hidden = true;
      try {
        await API.saveSettings({ disclaimer_dismissed: true });
      } catch (_) {}
    });
  }

  /* ---------- 初始化 ---------- */
  if (window.AndroidBridge) {
    document.title = "BV Loader";
    const brandEl = document.querySelector(".brand-name");
    if (brandEl) brandEl.textContent = "BV Loader";
  }
  const topbarEl = document.querySelector(".topbar");
  const syncTopbarHeight = () => {
    if (!topbarEl) return;
    const h = Math.ceil(topbarEl.getBoundingClientRect().height);
    if (h > 0) document.documentElement.style.setProperty("--topbar-h", h + "px");
  };
  syncTopbarHeight();
  if (topbarEl && typeof ResizeObserver !== "undefined") {
    new ResizeObserver(syncTopbarHeight).observe(topbarEl);
  }
  syncUrlFieldUI();
  requestAnimationFrame(() => syncTabIndicator(navTabsEl, true));
  loadSettings();
  loadBiliStatus();
  loadHistory();
  loadFiles();
});
