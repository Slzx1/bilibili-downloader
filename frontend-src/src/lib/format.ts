export function formatDuration(seconds?: number | null): string {
  const s = Number(seconds) || 0;
  if (s <= 0) return "00:00";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export function formatFileSize(bytes?: number | null): string {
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
}

export function formatTime(value?: string | number | null): string {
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
}

export function shortCodec(vcodec?: string | null): string {
  const c = String(vcodec || "").toLowerCase();
  if (!c || c === "none" || c === "unknown") return "";
  if (c.includes("avc1") || c.includes("h264")) return "H.264";
  if (c.includes("hev1") || c.includes("hvc1") || c.includes("hevc")) return "HEVC";
  if (c.includes("av01")) return "AV1";
  if (c.includes("vp9") || c.includes("vp09")) return "VP9";
  return c.split(".")[0].toUpperCase();
}

export function platformLabel(platform?: string | null): string {
  if (platform === "bilibili") return "哔哩哔哩";
  if (platform === "youtube") return "YouTube";
  return platform || "";
}

export function statusText(status?: string, type?: string): string {
  if (type === "completed") return "已完成";
  if (type === "error") return "失败";
  if (type === "cancelled") return "已取消";
  const map: Record<string, string> = {
    pending: "等待中",
    downloading: "下载中",
    merging: "处理中",
    completed: "已完成",
    failed: "失败",
    cancelled: "已取消",
  };
  return (status && map[status]) || "处理中";
}

export function formatEta(eta?: string | number | null): string {
  if (eta == null || eta === "") return "";
  const n = Number(eta);
  if (!isNaN(n) && n > 0) return formatDuration(n);
  return String(eta);
}

export function detectPlatform(raw: string): "bilibili" | "youtube" | "" {
  const text = (raw || "").trim();
  const low = text.toLowerCase();
  if (low.includes("youtube.com") || low.includes("youtu.be")) return "youtube";
  if (low.includes("bilibili.com") || low.includes("b23.tv") || /\bBV[0-9A-Za-z]{10}\b/.test(text)) {
    return "bilibili";
  }
  return "";
}

export function cleanError(msg?: unknown): string {
  if (!msg || typeof msg !== "string") return "操作失败";
  return msg.replace(/^\[[a-z_]+\]\s*/i, "");
}
