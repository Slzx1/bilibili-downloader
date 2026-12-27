// =========================================================
// ui.js - 纯渲染与格式化模块（简洁文案、安全转义、原地更新）
// =========================================================

const UI = {
  escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  },

  formatDuration(seconds) {
    const s = Number(seconds) || 0;
    if (s <= 0) return "00:00";
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
  },

  formatFileSize(bytes) {
    const b = Number(bytes) || 0;
    if (b <= 0) return "";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let i = 0;
    let val = b;
    while (val >= 1024 && i < units.length - 1) {
      val /= 1024;
      i++;
    }
    return val.toFixed(i === 0 ? 0 : 1) + " " + units[i];
  },

  formatTime(value) {
    if (!value && value !== 0) return "";
    const d = typeof value === "number" ? new Date(value * 1000) : new Date(value);
    if (isNaN(d.getTime())) return String(value);
    const now = new Date();
    const sameYear = d.getFullYear() === now.getFullYear();
    return d.toLocaleString("zh-CN", {
      ...(sameYear ? {} : { year: "numeric" }),
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  },

  shortCodec(vcodec) {
    const c = String(vcodec || "").toLowerCase();
    if (!c || c === "none" || c === "unknown") return "";
    if (c.includes("avc1") || c.includes("h264")) return "H.264";
    if (c.includes("hev1") || c.includes("hvc1") || c.includes("hevc")) return "HEVC";
    if (c.includes("av01")) return "AV1";
    if (c.includes("vp9") || c.includes("vp09")) return "VP9";
    return c.split(".")[0].toUpperCase();
  },

  platformLabel(platform) {
    if (platform === "bilibili") return "哔哩哔哩";
    if (platform === "youtube") return "YouTube";
    return platform || "";
  },

  statusText(status, type) {
    if (type === "completed") return "已完成";
    if (type === "error") return "失败";
    if (type === "cancelled") return "已取消";
    const map = {
      pending: "等待中",
      downloading: "下载中",
      merging: "处理中",
      completed: "已完成",
      failed: "失败",
      cancelled: "已取消",
    };
    return map[status] || "处理中";
  },

  formatEta(eta) {
    if (eta == null || eta === "") return "";
    const n = Number(eta);
    if (!isNaN(n) && n > 0) return UI.formatDuration(n);
    return String(eta);
  },

  /* ---------- 解析结果 ---------- */
  renderParseResult(data) {
    const el = document.getElementById("parse-result");
    if (!el) return;
    el.hidden = false;

    const platform = data.platform || "";
    const platformName = UI.platformLabel(platform);
    const duration = UI.formatDuration(data.duration);
    const formats = data.formats || [];
    const pages = data.pages || [];
    const currentPage = data.current_page || 1;
    const subs = data.subtitles || [];

    const formatsHtml = formats.length
      ? formats
          .map((f, i) => {
            const res = String(f.resolution || "未知").toUpperCase();
            const metaParts = [];
            const fps = Math.round(Number(f.fps) || 0);
            if (fps >= 50) metaParts.push(fps + "fps");
            const codec = UI.shortCodec(f.vcodec);
            if (codec) metaParts.push(codec);
            const sizeStr = UI.formatFileSize(f.filesize);
            if (sizeStr) metaParts.push(sizeStr);
            const selectedCls = i === 0 ? " is-selected" : "";
            const checked = i === 0 ? " checked" : "";
            return (
              `<label class="format-chip${selectedCls}">` +
              `<input type="radio" name="format-id" value="${UI.escapeHtml(f.id)}"${checked} />` +
              `<span class="chip-res">${UI.escapeHtml(res)}</span>` +
              (metaParts.length
                ? `<span class="chip-meta">${UI.escapeHtml(metaParts.join(" · "))}</span>`
                : "") +
              `</label>`
            );
          })
          .join("")
      : '<span class="muted-meta">无可用画质</span>';

    // 多分P选择区（仅当 pages.length > 1 时渲染）
    let pagesHtml = "";
    if (pages.length > 1) {
      const chips = pages
        .map((p) => {
          const isCur = p.page === currentPage;
          return (
            `<label class="page-chip${isCur ? " is-checked" : ""}">` +
            `<input type="checkbox" class="page-checkbox" value="${p.page}"${isCur ? " checked" : ""} />` +
            `<span class="page-num">P${p.page}</span>` +
            `<span class="page-name" title="${UI.escapeHtml(p.part)}">${UI.escapeHtml(p.part)}</span>` +
            (p.duration ? `<span class="page-dur">${UI.formatDuration(p.duration)}</span>` : "") +
            `</label>`
          );
        })
        .join("");
      pagesHtml =
        `<div class="option-block">` +
        `<div class="block-head">` +
        `<span class="block-label" id="pages-count-label">分P · 已选 1 / ${pages.length}</span>` +
        `<div class="block-actions">` +
        `<button type="button" class="btn btn-ghost btn-xs" id="pages-select-all">全选</button>` +
        `<button type="button" class="btn btn-ghost btn-xs" id="pages-select-invert">反选</button>` +
        `</div>` +
        `</div>` +
        `<div class="pages-grid" id="pages-grid">${chips}</div>` +
        `</div>`;
    }

    // 字幕区（仅当视频存在字幕时渲染）
    let subsHtml = "";
    if (subs.length > 0) {
      const badges = subs
        .slice(0, 8)
        .map((s) => {
          const label = typeof s === "string" ? s : s.name || s.lang || "";
          const auto = typeof s === "object" && s && s.auto_generated;
          return `<span class="pill">${UI.escapeHtml(label)}${auto ? " · 自动" : ""}</span>`;
        })
        .join("");
      subsHtml =
        `<div class="option-block">` +
        `<div class="block-head">` +
        `<label class="toggle-check"><input type="checkbox" id="download-subtitles" /><span>字幕</span></label>` +
        `</div>` +
        `<div class="sub-row">${badges}</div>` +
        `</div>`;
    }

    el.innerHTML =
      `<div class="video-header">` +
      (data.thumbnail
        ? `<div class="thumb-wrap">` +
          `<img class="video-thumb" src="${UI.escapeHtml(data.thumbnail)}" alt="" referrerpolicy="no-referrer" onerror="this.parentElement.remove()" />` +
          (data.duration ? `<span class="thumb-duration">${duration}</span>` : "") +
          `</div>`
        : "") +
      `<div class="video-summary">` +
      `<h2 class="video-title" title="${UI.escapeHtml(data.title || "")}">${UI.escapeHtml(data.title || "未命名视频")}</h2>` +
      `<div class="video-meta-row">` +
      (platformName
        ? `<span class="pill pill-${UI.escapeHtml(platform)}">${UI.escapeHtml(platformName)}</span>`
        : "") +
      (data.uploader ? `<span>${UI.escapeHtml(data.uploader)}</span>` : "") +
      (pages.length > 1 ? `<span>共 ${pages.length}P</span>` : "") +
      `</div>` +
      `</div>` +
      `</div>` +
      pagesHtml +
      `<div class="option-block">` +
      `<div class="block-head"><span class="block-label">画质</span></div>` +
      `<div class="format-grid" id="format-grid">${formatsHtml}</div>` +
      `</div>` +
      subsHtml +
      `<div class="action-bar">` +
      `<div class="toolbar-left"></div>` +
      `<div class="toolbar-right">` +
      `<button id="download-audio-btn" class="btn btn-secondary" type="button">仅音频 MP3</button>` +
      `<button id="download-btn" class="btn btn-primary" type="button">下载视频</button>` +
      `</div>` +
      `</div>`;
  },

  clearParseResult() {
    const el = document.getElementById("parse-result");
    if (el) {
      el.innerHTML = "";
      el.hidden = true;
    }
  },

  /* ---------- 独立任务卡片（多任务并行，重新解析不覆盖） ---------- */
  ensureActiveTaskCard(cardId, meta = {}) {
    const section = document.getElementById("active-tasks");
    const list = document.getElementById("active-tasks-list");
    if (!section || !list) return null;
    section.hidden = false;

    let card = list.querySelector('.active-task-card[data-card-id="' + cardId + '"]');
    if (!card) {
      card = document.createElement("div");
      card.className = "active-task-card";
      card.dataset.cardId = cardId;
      const title = meta.title || "下载任务";
      const badge = meta.badge ? `<span class="pill">${UI.escapeHtml(meta.badge)}</span>` : "";
      card.innerHTML =
        `<div class="active-task-head">` +
        `<span class="active-task-title" title="${UI.escapeHtml(title)}">${UI.escapeHtml(title)}</span>` +
        badge +
        `<button type="button" class="task-dismiss-btn" data-dismiss-card="${UI.escapeHtml(cardId)}" title="移除" aria-label="移除" hidden>` +
        `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>` +
        `</button>` +
        `</div>` +
        `<div class="active-task-body"></div>`;
      list.prepend(card);
    }
    return card;
  },

  removeActiveTaskCard(cardId) {
    const section = document.getElementById("active-tasks");
    const list = document.getElementById("active-tasks-list");
    if (!list) return;
    const card = list.querySelector('.active-task-card[data-card-id="' + cardId + '"]');
    if (card) card.remove();
    if (section && list.children.length === 0) {
      section.hidden = true;
    }
  },

  /* ---------- 单任务进度（原地更新，支持取消与断点续传） ---------- */
  renderProgress(task_id, progress, meta = {}) {
    const card = UI.ensureActiveTaskCard("task-" + task_id, meta);
    if (!card) return;
    const body = card.querySelector(".active-task-body");
    let panel = body.querySelector('.progress-panel[data-task-id="' + task_id + '"]');
    if (!panel) {
      body.innerHTML = "";
      panel = document.createElement("div");
      panel.className = "progress-panel";
      panel.dataset.taskId = task_id;
      panel.innerHTML =
        `<div class="progress-top">` +
        `<span class="progress-status"></span>` +
        `<div class="progress-metrics">` +
        `<span class="progress-speed"></span>` +
        `<span class="progress-eta"></span>` +
        `<span class="progress-pct">0%</span>` +
        `<button type="button" class="btn btn-danger-ghost btn-xs progress-cancel-btn" data-cancel-task="${UI.escapeHtml(task_id)}">取消</button>` +
        `</div>` +
        `</div>` +
        `<div class="progress-track"><div class="progress-fill"></div></div>` +
        `<div class="progress-error-row" hidden></div>`;
      body.appendChild(panel);
    }

    const isDone = progress.type === "completed" || progress.status === "completed";
    const isErr = progress.type === "error" || progress.status === "failed";
    const isCancelled = progress.type === "cancelled" || progress.status === "cancelled";
    const isRunning = !(isDone || isErr || isCancelled);
    const pct = isDone
      ? 100
      : Math.max(0, Math.min(100, Math.round(Number(progress.percent) || 0)));

    card.dataset.state = isDone
      ? "completed"
      : isErr
        ? "failed"
        : isCancelled
          ? "cancelled"
          : "running";
    const dismissBtn = card.querySelector(".task-dismiss-btn");
    if (dismissBtn) dismissBtn.hidden = isRunning;

    const cancelTopBtn = panel.querySelector(".progress-cancel-btn");
    if (cancelTopBtn) cancelTopBtn.hidden = !isRunning;

    panel.querySelector(".progress-status").textContent = UI.statusText(
      progress.status,
      progress.type
    );
    panel.querySelector(".progress-pct").textContent = pct + "%";

    const speedEl = panel.querySelector(".progress-speed");
    speedEl.textContent = isRunning && progress.speed ? String(progress.speed) : "";
    speedEl.hidden = !speedEl.textContent;

    const etaEl = panel.querySelector(".progress-eta");
    const etaStr = isRunning ? UI.formatEta(progress.eta) : "";
    etaEl.textContent = etaStr ? "剩余 " + etaStr : "";
    etaEl.hidden = !etaStr;

    const fill = panel.querySelector(".progress-fill");
    fill.style.width = pct + "%";
    fill.classList.toggle("is-completed", isDone);
    fill.classList.toggle("is-error", isErr);
    fill.classList.toggle("is-cancelled", isCancelled);

    const errRow = panel.querySelector(".progress-error-row");
    errRow.classList.toggle("is-cancelled", isCancelled);
    if (isErr) {
      errRow.hidden = false;
      errRow.innerHTML =
        `<span class="progress-error-text">${UI.escapeHtml(progress.error || "下载失败")}</span>` +
        `<div class="progress-row-actions">` +
        `<button type="button" class="btn btn-secondary btn-xs" data-retry-task="${UI.escapeHtml(task_id)}">断点续传</button>` +
        `<button type="button" class="btn btn-danger-ghost btn-xs" data-cancel-task="${UI.escapeHtml(task_id)}">取消</button>` +
        `</div>`;
    } else if (isCancelled) {
      errRow.hidden = false;
      errRow.innerHTML =
        `<span class="progress-error-text">已取消并清理缓存</span>` +
        `<div class="progress-row-actions">` +
        `<button type="button" class="btn btn-secondary btn-xs" data-retry-task="${UI.escapeHtml(task_id)}">重新下载</button>` +
        `</div>`;
    } else {
      errRow.hidden = true;
      errRow.innerHTML = "";
    }
  },

  /* ---------- 批量 / 多P 队列状态 ---------- */
  renderBatchStatus(batch, target = "batch-status", meta = null) {
    let el;
    let card = null;
    if (target === "active-card" && batch.batch_id) {
      card = UI.ensureActiveTaskCard("batch-" + batch.batch_id, meta || {});
      if (!card) return;
      el = card.querySelector(".active-task-body");
    } else {
      el = typeof target === "string" ? document.getElementById(target) : target;
    }
    if (!el) return;
    el.hidden = false;

    const total = batch.total || 0;
    const completed = batch.completed || 0;
    const failed = batch.failed || 0;
    const cancelled = batch.cancelled || 0;
    const done = completed + failed + cancelled;
    const activeCount = Math.max(0, total - done);
    const overallPct = total > 0 ? Math.round((done / total) * 100) : 0;
    const finished = done >= total && total > 0;
    const batchIdEsc = UI.escapeHtml(batch.batch_id || "");

    if (card) {
      card.dataset.state = finished
        ? failed > 0
          ? "failed"
          : completed > 0
            ? "completed"
            : "cancelled"
        : "running";
      const dismissBtn = card.querySelector(".task-dismiss-btn");
      if (dismissBtn) dismissBtn.hidden = !finished;
    }

    const itemsHtml = (batch.tasks || [])
      .map((t) => {
        const status = t.status || "pending";
        const pct =
          status === "completed"
            ? 100
            : Math.max(0, Math.min(100, Math.round(Number(t.progress && t.progress.percent) || 0)));
        const speed = t.progress && t.progress.speed ? String(t.progress.speed) : "";
        const title = t.title || t.url || "";
        const label = UI.statusText(status);
        const showPct = status === "downloading" || status === "merging";
        const isRunning = status === "pending" || status === "downloading" || status === "merging";
        const tidEsc = UI.escapeHtml(t.id || "");

        let actionsHtml = "";
        if (t.id) {
          if (isRunning) {
            actionsHtml = `<button type="button" class="btn btn-danger-ghost btn-xs" data-cancel-batch-task="${tidEsc}" data-batch-id="${batchIdEsc}">取消</button>`;
          } else if (status === "failed") {
            actionsHtml =
              `<button type="button" class="btn btn-secondary btn-xs" data-retry-batch-task="${tidEsc}" data-batch-id="${batchIdEsc}">续传</button>` +
              `<button type="button" class="btn btn-danger-ghost btn-xs" data-cancel-batch-task="${tidEsc}" data-batch-id="${batchIdEsc}">取消</button>`;
          } else if (status === "cancelled") {
            actionsHtml = `<button type="button" class="btn btn-secondary btn-xs" data-retry-batch-task="${tidEsc}" data-batch-id="${batchIdEsc}">重下</button>`;
          }
        }

        return (
          `<div class="queue-item">` +
          `<div class="queue-item-top">` +
          `<span class="queue-title" title="${UI.escapeHtml(title)}">${UI.escapeHtml(title)}</span>` +
          (showPct
            ? `<span class="queue-meta">${pct}%${speed ? " · " + UI.escapeHtml(speed) : ""}</span>`
            : "") +
          `<span class="pill pill-${UI.escapeHtml(status)}">${UI.escapeHtml(label)}</span>` +
          actionsHtml +
          `</div>` +
          (showPct
            ? `<div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>`
            : "") +
          (status === "failed" && t.error
            ? `<div class="queue-err">${UI.escapeHtml(t.error)}</div>`
            : "") +
          `</div>`
        );
      })
      .join("");

    const barStateCls = finished
      ? failed > 0
        ? " is-error"
        : completed > 0
          ? " is-completed"
          : " is-cancelled"
      : "";

    el.innerHTML =
      `<div class="batch-head">` +
      `<div class="batch-counts">` +
      `<span>完成 <b class="count-ok">${completed}</b> / ${total}</span>` +
      (failed > 0 ? `<span>失败 <b class="count-err">${failed}</b></span>` : "") +
      (cancelled > 0 ? `<span>取消 <b class="count-muted">${cancelled}</b></span>` : "") +
      `</div>` +
      `<div class="batch-head-right">` +
      `<span class="progress-pct">${overallPct}%</span>` +
      (activeCount > 0 && batch.batch_id
        ? `<button type="button" class="btn btn-danger-ghost btn-xs" data-cancel-batch="${batchIdEsc}">全部取消</button>`
        : "") +
      `</div>` +
      `</div>` +
      `<div class="progress-track"><div class="progress-fill${barStateCls}" style="width:${overallPct}%"></div></div>` +
      `<div class="queue-list">${itemsHtml}</div>`;
  },

  /* ---------- 历史记录 ---------- */
  renderHistory(items) {
    const el = document.getElementById("history-list");
    if (!el) return;
    if (!items || items.length === 0) {
      el.innerHTML = '<div class="empty-state">暂无记录</div>';
      return;
    }

    const toolbar =
      `<div class="list-toolbar">` +
      `<label class="toggle-check"><input type="checkbox" id="history-select-all" /><span>全选</span></label>` +
      `<button id="history-batch-delete-btn" class="btn btn-danger-ghost btn-xs" type="button" disabled>删除所选</button>` +
      `</div>`;

    const rows = items
      .map((item) => {
        const pName = UI.platformLabel(item.platform);
        return (
          `<div class="row-item">` +
          `<input type="checkbox" class="row-check history-checkbox" data-id="${UI.escapeHtml(item.id)}" />` +
          `<div class="row-main">` +
          `<span class="row-title" title="${UI.escapeHtml(item.title || "")}">${UI.escapeHtml(item.title || item.url || "未命名")}</span>` +
          `<div class="row-sub">` +
          (pName
            ? `<span class="pill pill-${UI.escapeHtml(item.platform)}">${UI.escapeHtml(pName)}</span>`
            : "") +
          `<span>${UI.formatTime(item.time)}</span>` +
          `</div>` +
          `</div>` +
          `<div class="row-actions">` +
          `<button class="btn btn-danger-ghost btn-xs history-delete" data-id="${UI.escapeHtml(item.id)}" type="button">删除</button>` +
          `</div>` +
          `</div>`
        );
      })
      .join("");

    el.innerHTML = toolbar + rows;
  },

  /* ---------- 本地文件 ---------- */
  renderFiles(files) {
    const el = document.getElementById("files-list");
    if (!el) return;
    if (!files || files.length === 0) {
      el.innerHTML = '<div class="empty-state">暂无文件</div>';
      return;
    }

    el.innerHTML = files
      .map((f) => {
        const name = f.name || "";
        const extMatch = /\.([a-z0-9]+)$/i.exec(name);
        const ext = extMatch ? extMatch[1].toLowerCase() : "file";
        const isAudio = ext === "mp3" || ext === "m4a" || ext === "flac" || ext === "wav";
        const dlUrl = API.getFileDownloadUrl(name);
        return (
          `<div class="row-item">` +
          `<span class="file-ext-badge${isAudio ? " is-audio" : ""}">${UI.escapeHtml(ext.slice(0, 4))}</span>` +
          `<div class="row-main">` +
          `<span class="row-title" title="${UI.escapeHtml(name)}">${UI.escapeHtml(name)}</span>` +
          `<div class="row-sub">` +
          `<span>${UI.formatFileSize(f.size) || "0 B"}</span>` +
          `<span>·</span>` +
          `<span>${UI.formatTime(f.mtime)}</span>` +
          `</div>` +
          `</div>` +
          `<div class="row-actions">` +
          `<a class="btn btn-ghost btn-xs" href="${UI.escapeHtml(dlUrl)}" download="${UI.escapeHtml(name)}">保存</a>` +
          `<button class="btn btn-danger-ghost btn-xs file-delete" data-name="${UI.escapeHtml(name)}" type="button">删除</button>` +
          `</div>` +
          `</div>`
        );
      })
      .join("");
  },

  /* ---------- Toast（单岛灵动胶囊：普通 1.5s / 错误 2.8s） ---------- */
  _toastHideTimer: null,
  _toastRemoveTimer: null,

  showToast(message, type = "info") {
    const container = document.getElementById("toast-container");
    if (!container) return;

    const topbar = document.querySelector(".topbar");
    if (topbar) {
      const h = Math.ceil(topbar.getBoundingClientRect().height);
      if (h > 0) document.documentElement.style.setProperty("--topbar-h", h + "px");
    }

    if (UI._toastHideTimer) {
      clearTimeout(UI._toastHideTimer);
      UI._toastHideTimer = null;
    }
    if (UI._toastRemoveTimer) {
      clearTimeout(UI._toastRemoveTimer);
      UI._toastRemoveTimer = null;
    }

    const dismiss = (el) => {
      if (!el || !el.isConnected) return;
      el.classList.remove("show", "is-morphing");
      UI._toastRemoveTimer = setTimeout(() => {
        if (el.isConnected) el.remove();
        UI._toastRemoveTimer = null;
      }, 250);
    };

    let toast = container.querySelector(".toast");
    if (toast) {
      const wasShowing = toast.classList.contains("show");
      // 单岛平滑替换：复用当前胶囊并轻弹变形，不堆叠
      toast.className = "toast toast-" + type + " show";
      const textEl = toast.querySelector(".toast-text");
      if (textEl) textEl.textContent = String(message == null ? "" : message);
      else toast.innerHTML = `<span class="toast-dot"></span><span class="toast-text">${UI.escapeHtml(message)}</span>`;
      if (wasShowing) {
        void toast.offsetWidth;
        toast.classList.add("is-morphing");
      }
    } else {
      toast = document.createElement("div");
      toast.className = "toast toast-" + type;
      toast.innerHTML =
        `<span class="toast-dot"></span><span class="toast-text">${UI.escapeHtml(message)}</span>`;
      toast.addEventListener("click", () => {
        if (UI._toastHideTimer) {
          clearTimeout(UI._toastHideTimer);
          UI._toastHideTimer = null;
        }
        dismiss(toast);
      });
      container.appendChild(toast);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => toast.classList.add("show"));
      });
    }

    const duration = type === "error" ? 2800 : 1500;
    UI._toastHideTimer = setTimeout(() => {
      UI._toastHideTimer = null;
      dismiss(toast);
    }, duration);
  },
};

window.UI = UI;
