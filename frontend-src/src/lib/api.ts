export interface VideoFormat {
  id: string;
  resolution: string;
  height?: number;
  ext?: string;
  filesize?: number;
  vcodec?: string;
  acodec?: string;
  fps?: number;
}

export interface VideoPage {
  page: number;
  cid: number;
  part: string;
  duration?: number;
}

export interface SubtitleItem {
  lang: string;
  name?: string;
  auto_generated?: boolean;
}

export interface ParseResult {
  title: string;
  part_title?: string;
  thumbnail?: string;
  duration?: number;
  uploader?: string;
  url: string;
  platform: string;
  formats: VideoFormat[];
  subtitles?: Array<string | SubtitleItem>;
  pages?: VideoPage[];
  current_page?: number;
}

export interface ProgressMessage {
  type?: "progress" | "completed" | "error" | "cancelled" | "heartbeat";
  status?: string;
  percent?: number;
  speed?: string;
  eta?: string;
  file_path?: string;
  error?: string;
}

export interface TaskStatus {
  id: string;
  url: string;
  title?: string;
  platform?: string;
  page?: number | null;
  status: string;
  progress?: {
    status?: string;
    percent?: number;
    speed?: string;
    eta?: string;
  };
  error?: string | null;
  file_path?: string | null;
}

export interface BatchStatus {
  batch_id: string;
  total: number;
  completed: number;
  failed: number;
  cancelled?: number;
  tasks: TaskStatus[];
}

export interface HistoryItem {
  id: string;
  url: string;
  title: string;
  file_path: string;
  platform?: string;
  time: string;
}

export interface FileItem {
  name: string;
  size: number;
  path: string;
  mtime: number;
}

export interface BiliAccountSummary {
  uid: string;
  mid: number;
  uname: string;
  face: string;
  vip_label: string;
  active: boolean;
}

export interface BiliLoginStatus {
  logged_in: boolean;
  has_sessdata?: boolean;
  expired?: boolean;
  need_refresh?: boolean;
  uid?: string;
  uname?: string;
  face?: string;
  mid?: number;
  vip_label?: string;
  accounts?: BiliAccountSummary[];
}

export interface AppSettings {
  proxy?: string;
  effective_proxy?: string;
  disclaimer_dismissed?: boolean;
  platforms?: string[];
  can_open_folder?: boolean;
  ffmpeg?: boolean;
}

export interface CrashLogData {
  available: boolean;
  log: string;
}

async function request<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const fetchOpts: RequestInit = { method: opts.method || "GET", headers: {} };
  if (opts.body !== undefined) {
    (fetchOpts.headers as Record<string, string>)["Content-Type"] = "application/json";
    fetchOpts.body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(path, fetchOpts);
  } catch {
    throw new Error("连接服务失败");
  }
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      msg = data.detail || data.message || msg;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  if (res.status === 204) return null as T;
  return res.json() as Promise<T>;
}

export const API = {
  parse(url: string, page: number | null = null) {
    const body: Record<string, unknown> = { url };
    if (page != null) body.page = page;
    return request<ParseResult>("/api/parse", { method: "POST", body });
  },

  download(
    url: string,
    format_id: string | null,
    download_subtitles: boolean,
    audio_only: boolean,
    page: number | null = null
  ) {
    const body: Record<string, unknown> = {
      url,
      format_id: format_id || null,
      download_subtitles: !!download_subtitles,
      audio_only: !!audio_only,
    };
    if (page != null) body.page = page;
    return request<{ task_id: string }>("/api/download", { method: "POST", body });
  },

  batch(
    urls: string[],
    format_id: string | null,
    download_subtitles: boolean,
    audio_only: boolean,
    pages: number[] | null = null,
    expand_pages = true
  ) {
    const body: Record<string, unknown> = {
      urls,
      format_id: format_id || null,
      download_subtitles: !!download_subtitles,
      audio_only: !!audio_only,
      expand_pages: !!expand_pages,
    };
    if (pages && pages.length) body.pages = pages;
    return request<{ batch_id: string; count: number }>("/api/batch", { method: "POST", body });
  },

  retryTask(task_id: string) {
    return request<{ task_id: string; status: string }>(
      `/api/tasks/${encodeURIComponent(task_id)}/retry`,
      { method: "POST" }
    );
  },

  cancelTask(task_id: string) {
    return request<{ task_id: string; status: string }>(
      `/api/tasks/${encodeURIComponent(task_id)}/cancel`,
      { method: "POST" }
    );
  },

  cancelBatch(batch_id: string) {
    return request<BatchStatus>(`/api/batch/${encodeURIComponent(batch_id)}/cancel`, {
      method: "POST",
    });
  },

  getBatchStatus(batch_id: string) {
    return request<BatchStatus>(`/api/batch/${encodeURIComponent(batch_id)}`);
  },

  getHistory(limit = 100, offset = 0) {
    return request<{ total: number; items: HistoryItem[] }>(
      `/api/history?limit=${limit}&offset=${offset}`
    );
  },

  deleteHistory(record_id: string) {
    return request<null>(`/api/history/${encodeURIComponent(record_id)}`, { method: "DELETE" });
  },

  batchDeleteHistory(ids: string[]) {
    return request<{ deleted: number }>("/api/history/batch-delete", {
      method: "POST",
      body: { ids },
    });
  },

  getFiles() {
    return request<FileItem[]>("/api/files");
  },

  deleteFile(filename: string) {
    return request<null>(`/api/files/${encodeURIComponent(filename)}`, { method: "DELETE" });
  },

  getFileDownloadUrl(filename: string) {
    return `/api/files/${encodeURIComponent(filename)}/download`;
  },

  openDownloadDir() {
    return request<{ ok: boolean }>("/api/files/open-dir", { method: "POST" });
  },

  getBiliStatus() {
    return request<BiliLoginStatus>("/api/bili/status");
  },

  generateBiliQr() {
    return request<{ url: string; qrcode_key: string }>("/api/bili/qrcode/generate");
  },

  pollBiliQr(qrcode_key: string) {
    return request<{ status: string; message?: string; user?: BiliLoginStatus }>(
      `/api/bili/qrcode/poll?qrcode_key=${encodeURIComponent(qrcode_key)}`
    );
  },

  logoutBili() {
    return request<BiliLoginStatus>("/api/bili/logout", { method: "POST" });
  },

  switchBiliAccount(uid: string) {
    return request<BiliLoginStatus>("/api/bili/accounts/switch", {
      method: "POST",
      body: { uid },
    });
  },

  removeBiliAccount(uid: string) {
    return request<BiliLoginStatus>(`/api/bili/accounts/${encodeURIComponent(uid)}`, {
      method: "DELETE",
    });
  },

  saveBiliConfig(sessdata: string) {
    return request<{ ok: boolean }>("/api/bili/config", {
      method: "POST",
      body: { sessdata },
    });
  },

  getSettings() {
    return request<AppSettings>("/api/settings");
  },

  saveSettings(payload: string | { proxy?: string; disclaimer_dismissed?: boolean }) {
    const body = typeof payload === "string" ? { proxy: payload } : payload;
    return request<AppSettings>("/api/settings", { method: "POST", body });
  },

  getCrashLog() {
    return request<CrashLogData>("/api/debug/crash-log");
  },

  clearCrashLog() {
    return request<CrashLogData>("/api/debug/crash-log", { method: "DELETE" });
  },

  subscribeProgress(
    task_id: string,
    onMessage: (msg: ProgressMessage) => void,
    onError?: (err: Error) => void,
    onClose?: () => void
  ) {
    const url = `/api/tasks/${encodeURIComponent(task_id)}/progress`;
    let aborted = false;
    const controller = new AbortController();

    function processEvent(raw: string): boolean {
      if (raw.startsWith(":") || !raw.startsWith("data: ")) return false;
      let data: ProgressMessage;
      try {
        data = JSON.parse(raw.slice(6));
      } catch {
        return false;
      }
      try {
        onMessage(data);
      } catch {
        // ignore
      }
      return data.type === "completed" || data.type === "error" || data.type === "cancelled";
    }

    async function run() {
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok || !res.body) throw new Error(`进度连接失败 (${res.status})`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            if (buffer.trim() && processEvent(buffer)) {
              onClose?.();
              return;
            }
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split(/\r?\n\r?\n/);
          buffer = parts.pop() || "";
          for (const raw of parts) {
            if (processEvent(raw)) {
              onClose?.();
              return;
            }
          }
        }
        if (!aborted) onClose?.();
      } catch (err) {
        if (aborted) return;
        onError?.(err instanceof Error ? err : new Error("进度连接异常"));
        onClose?.();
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
