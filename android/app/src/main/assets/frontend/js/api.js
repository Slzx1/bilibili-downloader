// =========================================================
// api.js - 统一 HTTP 请求封装与 SSE 实时进度订阅
// =========================================================

const API = {
  async _request(path, { method = "GET", body } = {}) {
    const opts = { method, headers: {} };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch (e) {
      throw new Error("连接服务失败");
    }
    if (!res.ok) {
      let msg = "请求失败 (" + res.status + ")";
      try {
        const data = await res.json();
        msg = data.detail || data.message || msg;
      } catch (_) {}
      throw new Error(msg);
    }
    if (res.status === 204) return null;
    return res.json();
  },

  /* ---------- 解析与下载 ---------- */
  parse(url, page = null) {
    const body = { url };
    if (page != null) body.page = page;
    return this._request("/api/parse", { method: "POST", body });
  },

  download(url, format_id, download_subtitles, audio_only, page = null) {
    const body = {
      url,
      format_id: format_id || null,
      download_subtitles: !!download_subtitles,
      audio_only: !!audio_only,
    };
    if (page != null) body.page = page;
    return this._request("/api/download", { method: "POST", body });
  },

  batch(urls, format_id, download_subtitles, audio_only, pages = null, expand_pages = true) {
    const body = {
      urls,
      format_id: format_id || null,
      download_subtitles: !!download_subtitles,
      audio_only: !!audio_only,
      expand_pages: !!expand_pages,
    };
    if (pages && pages.length) body.pages = pages;
    return this._request("/api/batch", { method: "POST", body });
  },

  retryTask(task_id) {
    return this._request("/api/tasks/" + encodeURIComponent(task_id) + "/retry", {
      method: "POST",
    });
  },

  cancelTask(task_id) {
    return this._request("/api/tasks/" + encodeURIComponent(task_id) + "/cancel", {
      method: "POST",
    });
  },

  cancelBatch(batch_id) {
    return this._request("/api/batch/" + encodeURIComponent(batch_id) + "/cancel", {
      method: "POST",
    });
  },

  getBatchStatus(batch_id) {
    return this._request("/api/batch/" + encodeURIComponent(batch_id));
  },

  /* ---------- 历史与文件 ---------- */
  getHistory(limit = 50, offset = 0) {
    return this._request("/api/history?limit=" + limit + "&offset=" + offset);
  },

  deleteHistory(record_id) {
    return this._request("/api/history/" + encodeURIComponent(record_id), {
      method: "DELETE",
    });
  },

  batchDeleteHistory(ids) {
    return this._request("/api/history/batch-delete", {
      method: "POST",
      body: { ids },
    });
  },

  getFiles() {
    return this._request("/api/files");
  },

  deleteFile(filename) {
    return this._request("/api/files/" + encodeURIComponent(filename), {
      method: "DELETE",
    });
  },

  getFileDownloadUrl(filename) {
    return "/api/files/" + encodeURIComponent(filename) + "/download";
  },

  openDownloadDir() {
    return this._request("/api/files/open-dir", { method: "POST" });
  },

  /* ---------- B站认证与设置 ---------- */
  getBiliStatus() {
    return this._request("/api/bili/status");
  },

  generateBiliQr() {
    return this._request("/api/bili/qrcode/generate");
  },

  pollBiliQr(qrcode_key) {
    return this._request(
      "/api/bili/qrcode/poll?qrcode_key=" + encodeURIComponent(qrcode_key)
    );
  },

  logoutBili() {
    return this._request("/api/bili/logout", { method: "POST" });
  },

  switchBiliAccount(uid) {
    return this._request("/api/bili/accounts/switch", {
      method: "POST",
      body: { uid },
    });
  },

  removeBiliAccount(uid) {
    return this._request("/api/bili/accounts/" + encodeURIComponent(uid), {
      method: "DELETE",
    });
  },

  saveBiliConfig(sessdata) {
    return this._request("/api/bili/config", {
      method: "POST",
      body: { sessdata },
    });
  },

  getSettings() {
    return this._request("/api/settings");
  },

  saveSettings(payload) {
    const body = typeof payload === "string" ? { proxy: payload } : payload;
    return this._request("/api/settings", {
      method: "POST",
      body,
    });
  },

  /* ---------- SSE 实时进度订阅（fetch + ReadableStream） ---------- */
  subscribeProgress(task_id, onMessage, onError, onClose) {
    const url = "/api/tasks/" + encodeURIComponent(task_id) + "/progress";
    let aborted = false;
    const controller = new AbortController();

    function processEvent(raw) {
      if (raw.startsWith(":")) return false;
      if (!raw.startsWith("data: ")) return false;
      let data;
      try {
        data = JSON.parse(raw.slice(6));
      } catch (_) {
        return false;
      }
      try {
        if (onMessage) onMessage(data);
      } catch (_) {}
      return data.type === "completed" || data.type === "error" || data.type === "cancelled";
    }

    function splitEvents(buffer) {
      const events = buffer.split(/\r?\n\r?\n/);
      return [events, events.pop()];
    }

    async function run() {
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error("进度连接失败 (" + res.status + ")");
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            if (buffer.trim() && processEvent(buffer)) {
              if (onClose) onClose();
              return;
            }
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const [events, rest] = splitEvents(buffer);
          buffer = rest;
          for (const raw of events) {
            if (processEvent(raw)) {
              if (onClose) onClose();
              return;
            }
          }
        }
        if (!aborted && onClose) onClose();
      } catch (err) {
        if (aborted) return;
        if (onError) onError(err);
        if (onClose) onClose();
      }
    }

    run();
    return {
      close() {
        aborted = true;
        controller.abort();
      },
    };
  },
};

window.API = API;
