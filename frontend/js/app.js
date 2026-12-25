// =========================================================
// app.js - 主应用编排：导航、解析下载、多P、批量、扫码登录、主题与设置
// =========================================================

document.addEventListener("DOMContentLoaded", () => {
  const state = {
    parsedData: null,
    currentES: null,
    singleBatchTimer: null,
    singleBatchId: null,
    batchTimer: null,
    batchId: null,
    qrTimer: null,
    qrKey: null,
    biliUser: null,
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

  const qrBox = document.getElementById("qr-box");
  const qrStatusText = document.getElementById("qr-status-text");
  const qrRefreshBtn = document.getElementById("qr-refresh-btn");
  const biliSessdataInput = document.getElementById("bili-sessdata-input");
  const biliSaveBtn = document.getElementById("bili-save-btn");

  const proxyInput = document.getElementById("proxy-input");
  const proxySaveBtn = document.getElementById("proxy-save-btn");
  const proxyClearBtn = document.getElementById("proxy-clear-btn");
  const proxyEffective = document.getElementById("proxy-effective");

  /* ---------- 主题切换 ---------- */
  themeToggleBtn.addEventListener("click", () => {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const next = isDark ? "light" : "dark";
    if (next === "dark") {
      document.documentElement.setAttribute("data-theme", "dark");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    try {
      localStorage.setItem("vf_theme", next);
    } catch (_) {}
  });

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
    document.getElementById("panel-single").hidden = tab !== "single";
    document.getElementById("panel-batch").hidden = tab !== "batch";
    document.getElementById("panel-library").hidden = tab !== "library";
    if (tab === "library") {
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

  /* ---------- 解析流程 ---------- */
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
    stopSingleSubscriptions();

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
  function getSelectedFormatId() {
    const checked = parseResult.querySelector('input[name="format-id"]:checked');
    return checked ? checked.value : null;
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
      return;
    }
    const retrySingle = e.target.closest("[data-retry-task]");
    if (retrySingle) {
      handleRetrySingleTask(retrySingle.dataset.retryTask);
      return;
    }
    const retryBatchTask = e.target.closest("[data-retry-batch-task]");
    if (retryBatchTask && state.singleBatchId) {
      handleRetryBatchTask(retryBatchTask.dataset.retryBatchTask, state.singleBatchId, "progress-container", true);
    }
  });

  function setSingleBtns(disabled) {
    const v = document.getElementById("download-btn");
    const a = document.getElementById("download-audio-btn");
    if (v) v.disabled = disabled;
    if (a) a.disabled = disabled;
  }

  function stopSingleSubscriptions() {
    if (state.currentES) {
      state.currentES.close();
      state.currentES = null;
    }
    if (state.singleBatchTimer) {
      clearInterval(state.singleBatchTimer);
      state.singleBatchTimer = null;
    }
    state.singleBatchId = null;
  }

  async function handleSingleDownload(audioOnly) {
    if (!state.parsedData) return;
    const url = state.parsedData.url;
    const formatId = audioOnly ? null : getSelectedFormatId();
    const subsCb = !audioOnly && document.getElementById("download-subtitles");
    const downloadSubs = !!(subsCb && subsCb.checked);
    const hasPages = (state.parsedData.pages || []).length > 1;
    const selectedPages = hasPages ? getSelectedPages() : [];

    if (hasPages && selectedPages.length === 0) {
      UI.showToast("请至少选择一个分P", "error");
      return;
    }

    setSingleBtns(true);
    stopSingleSubscriptions();

    // 勾选多个分P：自动走批量分P队列
    if (selectedPages.length > 1) {
      try {
        const { batch_id } = await API.batch([url], formatId, downloadSubs, audioOnly, selectedPages);
        state.singleBatchId = batch_id;
        pollBatch(batch_id, "progress-container", true);
      } catch (e) {
        UI.showToast(cleanError(e.message), "error");
        setSingleBtns(false);
      }
      return;
    }

    // 单视频或单个分P
    const page = selectedPages.length === 1 ? selectedPages[0] : (state.parsedData.current_page || null);
    try {
      const { task_id } = await API.download(url, formatId, downloadSubs, audioOnly, hasPages ? page : null);
      subscribeSingleTask(task_id, audioOnly);
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
      setSingleBtns(false);
    }
  }

  function subscribeSingleTask(taskId, audioOnly = false) {
    UI.renderProgress(taskId, { status: "pending", percent: 0, speed: "", eta: "" });
    state.currentES = API.subscribeProgress(
      taskId,
      (msg) => {
        UI.renderProgress(taskId, msg);
        if (msg.type === "completed") {
          UI.showToast(audioOnly ? "音频已保存" : "下载完成", "success");
          loadHistory();
          loadFiles();
        } else if (msg.type === "error") {
          UI.showToast(cleanError(msg.error), "error");
        }
      },
      (err) => UI.showToast(err.message || "进度连接异常", "error"),
      () => {
        state.currentES = null;
        setSingleBtns(false);
      }
    );
  }

  async function handleRetrySingleTask(taskId) {
    setSingleBtns(true);
    stopSingleSubscriptions();
    try {
      await API.retryTask(taskId);
      subscribeSingleTask(taskId, false);
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
      setSingleBtns(false);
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

  async function pollBatch(batchId, containerId, isSinglePanel) {
    const fetchOnce = async () => {
      try {
        const batch = await API.getBatchStatus(batchId);
        UI.renderBatchStatus(batch, containerId);
        if (batch.completed + batch.failed >= batch.total && batch.total > 0) {
          if (isSinglePanel) {
            clearInterval(state.singleBatchTimer);
            state.singleBatchTimer = null;
            setSingleBtns(false);
          } else {
            stopBatchPolling();
            setBatchBtns(false);
          }
          const ok = batch.failed === 0;
          UI.showToast(
            ok ? `已完成 ${batch.completed} 项` : `完成 ${batch.completed} 项，失败 ${batch.failed} 项`,
            ok ? "success" : "error"
          );
          loadHistory();
          loadFiles();
        }
      } catch (_) {}
    };

    await fetchOnce();
    const timer = setInterval(fetchOnce, 1200);
    if (isSinglePanel) state.singleBatchTimer = timer;
    else state.batchTimer = timer;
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

    setBatchBtns(true);
    stopBatchPolling();
    try {
      const { batch_id } = await API.batch(urls, formatId, downloadSubs, audioOnly);
      state.batchId = batch_id;
      await pollBatch(batch_id, "batch-status", false);
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
      setBatchBtns(false);
    }
  }

  async function handleRetryBatchTask(taskId, batchId, containerId, isSinglePanel) {
    try {
      await API.retryTask(taskId);
      if (isSinglePanel) {
        if (!state.singleBatchTimer) {
          setSingleBtns(true);
          pollBatch(batchId, containerId, true);
        }
      } else {
        if (!state.batchTimer) {
          setBatchBtns(true);
          pollBatch(batchId, containerId, false);
        }
      }
    } catch (e) {
      UI.showToast(cleanError(e.message), "error");
    }
  }

  batchDownloadBtn.addEventListener("click", () => handleBatchDownload(false));
  batchDownloadAudioBtn.addEventListener("click", () => handleBatchDownload(true));

  batchStatusEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-retry-batch-task]");
    if (btn && state.batchId) {
      handleRetryBatchTask(btn.dataset.retryBatchTask, state.batchId, "batch-status", false);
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

  /* ---------- B站账号（扫码登录 + 登录态） ---------- */
  function renderAccountState(status) {
    state.biliUser = status;
    const loggedIn = !!(status && status.logged_in);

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

    // 弹窗内部状态
    biliLoggedIn.hidden = !loggedIn;
    biliLoggedOut.hidden = loggedIn;

    if (loggedIn) {
      stopQrPolling();
      profileAvatar.src = status.face || "";
      profileAvatar.hidden = !status.face;
      profileUname.textContent = status.uname || "B站用户";
      if (status.vip_label) {
        profileVip.textContent = status.vip_label;
        profileVip.hidden = false;
      } else {
        profileVip.hidden = true;
      }
      profileStatus.textContent = status.need_refresh
        ? "登录态即将过期"
        : "登录有效";
      biliRescanBtn.hidden = !status.need_refresh;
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

  async function startQrLogin() {
    stopQrPolling();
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

  qrRefreshBtn.addEventListener("click", startQrLogin);
  biliRescanBtn.addEventListener("click", startQrLogin);

  biliLogoutBtn.addEventListener("click", async () => {
    try {
      await API.logoutBili();
      UI.showToast("已退出登录", "success");
      await loadBiliStatus();
      startQrLogin();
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
    modal.hidden = false;
    switchModalTab(tab);
  }

  function closeModal() {
    modal.hidden = true;
    stopQrPolling();
  }

  function switchModalTab(tab) {
    const isAccount = tab === "account";
    modalTabAccount.classList.toggle("is-active", isAccount);
    modalTabAccount.setAttribute("aria-selected", String(isAccount));
    modalTabNetwork.classList.toggle("is-active", !isAccount);
    modalTabNetwork.setAttribute("aria-selected", String(!isAccount));
    modalPaneAccount.hidden = !isAccount;
    modalPaneNetwork.hidden = isAccount;

    if (isAccount) {
      if (!state.biliUser || !state.biliUser.logged_in) {
        startQrLogin();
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
  syncUrlFieldUI();
  loadSettings();
  loadBiliStatus();
  loadHistory();
  loadFiles();
});
