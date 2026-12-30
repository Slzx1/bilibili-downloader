import React, { useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Clipboard, X } from "lucide-react";
import type { BatchStatus, ParseResult, ProgressMessage } from "../lib/api";
import {
  detectPlatform,
  formatDuration,
  formatEta,
  formatFileSize,
  platformLabel,
  shortCodec,
  statusText,
} from "../lib/format";
import { BEZIER, SPRING } from "../lib/motion";
import { BatchQueueView } from "./BatchQueueView";
import { LoadingButton, RollingNumber, SpringSwitch } from "./Primitives";

export interface ActiveSingleCard {
  cardId: string;
  kind: "single";
  taskId: string;
  title: string;
  badge: string;
  audioOnly: boolean;
  progress: ProgressMessage;
}

export interface ActiveBatchCard {
  cardId: string;
  kind: "batch";
  batchId: string;
  title: string;
  badge: string;
  batch: BatchStatus | null;
}

export type ActiveCard = ActiveSingleCard | ActiveBatchCard;

export function DownloadPanel({
  parsedData,
  parsing,
  creatingTask,
  activeCards,
  onParse,
  onStartDownload,
  onCancelSingle,
  onRetrySingle,
  onCancelBatch,
  onCancelBatchTask,
  onRetryBatchTask,
  onDismissCard,
  onClearFinishedCards,
  onToast,
}: {
  parsedData: ParseResult | null;
  parsing: boolean;
  creatingTask: boolean;
  activeCards: ActiveCard[];
  onParse: (url: string) => void;
  onStartDownload: (opts: {
    audioOnly: boolean;
    formatId: string | null;
    formatLabel: string;
    downloadSubtitles: boolean;
    selectedPages: number[];
  }) => void;
  onCancelSingle: (taskId: string) => void;
  onRetrySingle: (taskId: string) => void;
  onCancelBatch: (batchId: string) => void;
  onCancelBatchTask: (taskId: string, batchId: string) => void;
  onRetryBatchTask: (taskId: string, batchId: string) => void;
  onDismissCard: (cardId: string) => void;
  onClearFinishedCards: () => void;
  onToast: (msg: string, type?: "info" | "success" | "error") => void;
}) {
  const [urlInput, setUrlInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const [selectedFormatId, setSelectedFormatId] = useState<string | null>(null);
  const [selectedPages, setSelectedPages] = useState<number[]>([]);
  const [downloadSubs, setDownloadSubs] = useState(false);

  // 解析结果变更时重置画质、分P勾选状态
  const parsedKey = parsedData ? `${parsedData.url}|${parsedData.title}` : "";
  const lastParsedKeyRef = useRef("");
  if (parsedKey !== lastParsedKeyRef.current) {
    lastParsedKeyRef.current = parsedKey;
    if (parsedData) {
      setSelectedFormatId(parsedData.formats?.[0]?.id ?? null);
      const curP = parsedData.current_page || 1;
      setSelectedPages((parsedData.pages || []).length > 1 ? [curP] : []);
      setDownloadSubs(false);
    }
  }

  const platform = useMemo(() => detectPlatform(urlInput), [urlInput]);

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setUrlInput(text.trim());
        inputRef.current?.focus();
      }
    } catch {
      inputRef.current?.focus();
      onToast("请使用 Ctrl+V 粘贴", "info");
    }
  };

  const handleSubmitParse = () => {
    const trimmed = urlInput.trim();
    if (!trimmed) {
      onToast("请输入视频链接", "error");
      inputRef.current?.focus();
      return;
    }
    onParse(trimmed);
  };

  const pages = parsedData?.pages || [];
  const hasPages = pages.length > 1;
  const subs = parsedData?.subtitles || [];
  const allPagesChecked = hasPages && selectedPages.length === pages.length;

  const togglePage = (p: number) => {
    setSelectedPages((prev) =>
      prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p].sort((a, b) => a - b)
    );
  };

  const toggleAllPages = () => {
    setSelectedPages(allPagesChecked ? [] : pages.map((p) => p.page));
  };

  const invertPages = () => {
    setSelectedPages((prev) => {
      const set = new Set(prev);
      return pages.map((p) => p.page).filter((p) => !set.has(p));
    });
  };

  const triggerDownload = (audioOnly: boolean) => {
    if (!parsedData) return;
    if (hasPages && selectedPages.length === 0) {
      onToast("请至少选择一个分P", "error");
      return;
    }
    const fmt = (parsedData.formats || []).find((f) => f.id === selectedFormatId);
    const fmtLabel = audioOnly
      ? "MP3"
      : (fmt?.resolution || "视频").toUpperCase();
    onStartDownload({
      audioOnly,
      formatId: audioOnly ? null : selectedFormatId,
      formatLabel: fmtLabel,
      downloadSubtitles: audioOnly ? false : downloadSubs,
      selectedPages,
    });
  };

  const hasClearableCards = activeCards.some((c) => {
    if (c.kind === "single") {
      const st = c.progress.status;
      return (
        c.progress.type === "completed" ||
        st === "completed" ||
        c.progress.type === "cancelled" ||
        st === "cancelled"
      );
    }
    if (!c.batch) return false;
    const done =
      (c.batch.completed || 0) + (c.batch.failed || 0) + (c.batch.cancelled || 0);
    return done >= c.batch.total && c.batch.total > 0 && (c.batch.failed || 0) === 0;
  });

  return (
    <div className="panel-stack">
      {/* 搜索/解析输入条 */}
      <div className="search-card">
        <div className="url-field">
          <AnimatePresence>
            {platform && (
              <motion.span
                key={platform}
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.8 }}
                transition={SPRING.micro}
                className={`platform-tag is-${platform}`}
              >
                {platform === "bilibili" ? "B站" : "YouTube"}
              </motion.span>
            )}
          </AnimatePresence>
          <input
            ref={inputRef}
            type="text"
            id="url-input"
            className="url-input"
            placeholder="粘贴链接或 BV 号"
            autoComplete="off"
            spellCheck={false}
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSubmitParse();
            }}
          />
          {urlInput && (
            <motion.button
              type="button"
              className="field-icon-btn"
              title="清空"
              aria-label="清空"
              whileTap={{ scale: 0.88 }}
              onClick={() => {
                setUrlInput("");
                inputRef.current?.focus();
              }}
            >
              <X size={15} />
            </motion.button>
          )}
          <motion.button
            type="button"
            className="field-icon-btn"
            title="粘贴"
            aria-label="粘贴"
            whileTap={{ scale: 0.88 }}
            onClick={handlePaste}
          >
            <Clipboard size={15} />
          </motion.button>
        </div>

        <LoadingButton
          loading={parsing}
          loadingText="解析中"
          variant="primary"
          className="parse-submit"
          onClick={handleSubmitParse}
        >
          解析
        </LoadingButton>
      </div>

      {/* 解析结果卡片 */}
      <AnimatePresence mode="popLayout">
        {parsedData && (
          <motion.div
            key={parsedKey}
            layout
            className="result-card"
            initial={{ opacity: 0, y: 12, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.985, transition: { duration: 0.18, ease: BEZIER.crispExit } }}
            transition={{ duration: 0.3, ease: BEZIER.emphasized, layout: SPRING.layout }}
          >
            <div className="video-header">
              {parsedData.thumbnail && (
                <div className="thumb-wrap">
                  <img
                    className="video-thumb"
                    src={parsedData.thumbnail}
                    alt=""
                    referrerPolicy="no-referrer"
                  />
                  <span className="thumb-duration">{formatDuration(parsedData.duration)}</span>
                </div>
              )}
              <div className="video-summary">
                <h2 className="video-title">{parsedData.title || "未命名视频"}</h2>
                <div className="video-meta-row">
                  <span className={`pill pill-${parsedData.platform}`}>
                    {platformLabel(parsedData.platform)}
                  </span>
                  {parsedData.uploader && <span>{parsedData.uploader}</span>}
                  {hasPages && <span>共 {pages.length}P</span>}
                </div>
              </div>
            </div>

            {/* 清晰度选择 */}
            <div className="option-block">
              <div className="block-head">
                <span className="block-label">清晰度</span>
              </div>
              <div className="format-grid">
                {(parsedData.formats || []).length > 0 ? (
                  parsedData.formats.map((f) => {
                    const selected = f.id === selectedFormatId;
                    const res = String(f.resolution || "未知").toUpperCase();
                    const metaParts: string[] = [];
                    const fps = Math.round(Number(f.fps) || 0);
                    if (fps >= 50) metaParts.push(`${fps}fps`);
                    const codec = shortCodec(f.vcodec);
                    if (codec) metaParts.push(codec);
                    const sz = formatFileSize(f.filesize);
                    if (sz) metaParts.push(sz);

                    return (
                      <motion.label
                        key={f.id}
                        whileTap={{ scale: 0.96 }}
                        transition={SPRING.micro}
                        className={`format-chip${selected ? " is-selected" : ""}`}
                      >
                        <input
                          type="radio"
                          name="format-id"
                          value={f.id}
                          checked={selected}
                          onChange={() => setSelectedFormatId(f.id)}
                        />
                        <span className="chip-res">{res}</span>
                        {metaParts.length > 0 && (
                          <span className="chip-meta">{metaParts.join(" · ")}</span>
                        )}
                      </motion.label>
                    );
                  })
                ) : (
                  <span className="muted-meta">无可用画质</span>
                )}
              </div>
            </div>

            {/* 多分P选择器 */}
            {hasPages && (
              <div className="option-block">
                <div className="block-head">
                  <span className="block-label">
                    分P · 已选 <RollingNumber value={selectedPages.length} /> /{" "}
                    <RollingNumber value={pages.length} />
                  </span>
                  <div className="block-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={toggleAllPages}
                    >
                      {allPagesChecked ? "取消全选" : "全选"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={invertPages}
                    >
                      反选
                    </button>
                  </div>
                </div>
                <div className="pages-grid">
                  {pages.map((p) => {
                    const checked = selectedPages.includes(p.page);
                    return (
                      <motion.label
                        key={p.page}
                        whileTap={{ scale: 0.98 }}
                        transition={SPRING.micro}
                        className={`page-chip${checked ? " is-checked" : ""}`}
                      >
                        <input
                          type="checkbox"
                          className="page-checkbox"
                          checked={checked}
                          onChange={() => togglePage(p.page)}
                        />
                        <span className="page-num">P{p.page}</span>
                        <span className="page-name" title={p.part}>
                          {p.part}
                        </span>
                        {p.duration ? (
                          <span className="page-dur">{formatDuration(p.duration)}</span>
                        ) : null}
                      </motion.label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 字幕预览 */}
            {subs.length > 0 && (
              <div className="option-block">
                <div className="block-head">
                  <span className="block-label">可用字幕</span>
                </div>
                <div className="sub-row">
                  {subs.slice(0, 6).map((s, idx) => {
                    const label =
                      typeof s === "string" ? s : s.name || s.lang || "";
                    const isAuto = typeof s === "object" && s.auto_generated;
                    return (
                      <span
                        key={`${label}-${idx}`}
                        className={`pill${isAuto ? " pill-muted" : ""}`}
                      >
                        {label}
                        {isAuto ? " · 自动" : ""}
                      </span>
                    );
                  })}
                  {subs.length > 6 && (
                    <span className="pill pill-muted">+{subs.length - 6}</span>
                  )}
                </div>
              </div>
            )}

            {/* 底部下载操作栏 */}
            <div className="action-bar">
              <div className="toolbar-left">
                {parsedData.platform !== "bilibili" && (
                  <SpringSwitch
                    id="download-subtitles"
                    checked={downloadSubs}
                    onChange={setDownloadSubs}
                    label="下载字幕"
                  />
                )}
              </div>
              <div className="toolbar-right">
                <LoadingButton
                  loading={creatingTask}
                  variant="secondary"
                  onClick={() => triggerDownload(true)}
                >
                  {selectedPages.length > 1
                    ? `仅音频 (${selectedPages.length}P)`
                    : "仅音频 MP3"}
                </LoadingButton>
                <LoadingButton
                  loading={creatingTask}
                  variant="primary"
                  onClick={() => triggerDownload(false)}
                >
                  {selectedPages.length > 1
                    ? `下载视频 (${selectedPages.length}P)`
                    : "下载视频"}
                </LoadingButton>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 独立下载任务列表（支持并发多任务，重新解析不覆盖） */}
      <AnimatePresence>
        {activeCards.length > 0 && (
          <motion.div
            key="active-tasks-card"
            layout
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6, transition: { duration: 0.2, ease: BEZIER.crispExit } }}
            transition={{ duration: 0.28, ease: BEZIER.emphasized, layout: SPRING.layout }}
            className="active-tasks surface-card"
          >
            <div className="active-tasks-head">
              <span className="block-label">
                下载任务 · <RollingNumber value={activeCards.length} />
              </span>
              {hasClearableCards && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={onClearFinishedCards}
                >
                  清除已结束
                </button>
              )}
            </div>

            <div className="active-tasks-list">
              <AnimatePresence mode="popLayout" initial={false}>
                {activeCards.map((card) => {
                  if (card.kind === "single") {
                    const p = card.progress;
                    const isDone = p.type === "completed" || p.status === "completed";
                    const isErr = p.type === "error" || p.status === "failed";
                    const isCancelled = p.type === "cancelled" || p.status === "cancelled";
                    const isRunning = !(isDone || isErr || isCancelled);
                    const pct = isDone
                      ? 100
                      : Math.max(0, Math.min(100, Math.round(Number(p.percent) || 0)));
                    const etaStr = isRunning ? formatEta(p.eta) : "";

                    return (
                      <motion.div
                        key={card.cardId}
                        layout
                        initial={{ opacity: 0, y: 10, scale: 0.97 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{
                          opacity: 0,
                          scale: 0.95,
                          y: -6,
                          transition: { duration: 0.18, ease: BEZIER.crispExit },
                        }}
                        transition={SPRING.layout}
                        className="active-task-card"
                      >
                        <div className="active-task-head">
                          <span className="active-task-title" title={card.title}>
                            {card.title}
                          </span>
                          {card.badge && <span className="pill">{card.badge}</span>}
                          {!isRunning && (
                            <motion.button
                              type="button"
                              className="task-dismiss-btn"
                              title="移除"
                              aria-label="移除"
                              whileTap={{ scale: 0.88 }}
                              onClick={() => onDismissCard(card.cardId)}
                            >
                              <X size={14} />
                            </motion.button>
                          )}
                        </div>

                        <div className="progress-panel">
                          <div className="progress-top">
                            <span className="progress-status">
                              {statusText(p.status, p.type)}
                            </span>
                            <div className="progress-metrics">
                              {isRunning && p.speed && (
                                <span className="progress-speed">{p.speed}</span>
                              )}
                              {etaStr && <span className="progress-eta">剩余 {etaStr}</span>}
                              <span className="progress-pct">
                                <RollingNumber value={pct} suffix="%" />
                              </span>
                              {isRunning && (
                                <motion.button
                                  type="button"
                                  whileTap={{ scale: 0.94 }}
                                  transition={SPRING.micro}
                                  className="btn btn-danger-ghost btn-xs"
                                  onClick={() => onCancelSingle(card.taskId)}
                                >
                                  取消
                                </motion.button>
                              )}
                            </div>
                          </div>

                          <div className="progress-track">
                            <motion.div
                              className={`progress-fill${
                                isDone
                                  ? " is-completed"
                                  : isErr
                                    ? " is-error"
                                    : isCancelled
                                      ? " is-cancelled"
                                      : " is-shimmer"
                              }`}
                              initial={false}
                              animate={{ width: `${pct}%` }}
                              transition={{ duration: 0.28, ease: BEZIER.emphasized }}
                            />
                          </div>

                          {isErr && (
                            <div className="progress-error-row">
                              <span className="progress-error-text">
                                {p.error || "下载失败"}
                              </span>
                              <div className="progress-row-actions">
                                <motion.button
                                  type="button"
                                  whileTap={{ scale: 0.94 }}
                                  transition={SPRING.micro}
                                  className="btn btn-secondary btn-xs"
                                  onClick={() => onRetrySingle(card.taskId)}
                                >
                                  断点续传
                                </motion.button>
                                <motion.button
                                  type="button"
                                  whileTap={{ scale: 0.94 }}
                                  transition={SPRING.micro}
                                  className="btn btn-danger-ghost btn-xs"
                                  onClick={() => onCancelSingle(card.taskId)}
                                >
                                  取消
                                </motion.button>
                              </div>
                            </div>
                          )}

                          {isCancelled && (
                            <div className="progress-error-row is-cancelled">
                              <span className="progress-error-text">已取消并清理缓存</span>
                              <div className="progress-row-actions">
                                <motion.button
                                  type="button"
                                  whileTap={{ scale: 0.94 }}
                                  transition={SPRING.micro}
                                  className="btn btn-secondary btn-xs"
                                  onClick={() => onRetrySingle(card.taskId)}
                                >
                                  重新下载
                                </motion.button>
                              </div>
                            </div>
                          )}
                        </div>
                      </motion.div>
                    );
                  }

                  // 多P 队列卡片
                  const b = card.batch;
                  const done = b
                    ? (b.completed || 0) + (b.failed || 0) + (b.cancelled || 0)
                    : 0;
                  const finished = !!b && done >= b.total && b.total > 0;

                  return (
                    <motion.div
                      key={card.cardId}
                      layout
                      initial={{ opacity: 0, y: 10, scale: 0.97 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{
                        opacity: 0,
                        scale: 0.95,
                        y: -6,
                        transition: { duration: 0.18, ease: BEZIER.crispExit },
                      }}
                      transition={SPRING.layout}
                      className="active-task-card"
                    >
                      <div className="active-task-head">
                        <span className="active-task-title" title={card.title}>
                          {card.title}
                        </span>
                        {card.badge && <span className="pill">{card.badge}</span>}
                        {finished && (
                          <motion.button
                            type="button"
                            className="task-dismiss-btn"
                            title="移除"
                            aria-label="移除"
                            whileTap={{ scale: 0.88 }}
                            onClick={() => onDismissCard(card.cardId)}
                          >
                            <X size={14} />
                          </motion.button>
                        )}
                      </div>
                      {b ? (
                        <BatchQueueView
                          batch={b}
                          onCancelAll={onCancelBatch}
                          onCancelTask={onCancelBatchTask}
                          onRetryTask={onRetryBatchTask}
                        />
                      ) : (
                        <span className="muted-meta">正在创建队列…</span>
                      )}
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
