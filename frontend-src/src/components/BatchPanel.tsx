import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { BatchStatus } from "../lib/api";
import { BEZIER } from "../lib/motion";
import { BatchQueueView } from "./BatchQueueView";
import { LoadingButton, SpringSwitch } from "./Primitives";

export function BatchPanel({
  hasYouTube,
  busy,
  batchStatus,
  onStartBatch,
  onCancelAll,
  onCancelTask,
  onRetryTask,
  onToast,
}: {
  hasYouTube: boolean;
  busy: boolean;
  batchStatus: BatchStatus | null;
  onStartBatch: (opts: {
    urls: string[];
    formatId: string | null;
    downloadSubtitles: boolean;
    audioOnly: boolean;
    expandPages: boolean;
  }) => void;
  onCancelAll: (batchId: string) => void;
  onCancelTask: (taskId: string, batchId: string) => void;
  onRetryTask: (taskId: string, batchId: string) => void;
  onToast: (msg: string, type?: "info" | "success" | "error") => void;
}) {
  const [rawUrls, setRawUrls] = useState("");
  const [quality, setQuality] = useState("");
  const [expandPages, setExpandPages] = useState(true);
  const [subtitles, setSubtitles] = useState(false);

  const submit = (audioOnly: boolean) => {
    const urls = rawUrls
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (urls.length === 0) {
      onToast("请输入至少一个链接", "error");
      return;
    }
    onStartBatch({
      urls,
      formatId: audioOnly ? null : quality || null,
      downloadSubtitles: audioOnly ? false : subtitles,
      audioOnly,
      expandPages,
    });
  };

  return (
    <div className="surface-card">
      <textarea
        id="batch-urls"
        className="textarea"
        rows={6}
        placeholder="每行一个链接"
        spellCheck={false}
        value={rawUrls}
        onChange={(e) => setRawUrls(e.target.value)}
      />

      <div className="action-bar batch-toolbar">
        <div className="toolbar-left">
          <select
            id="batch-quality-select"
            className="select"
            aria-label="清晰度"
            value={quality}
            onChange={(e) => setQuality(e.target.value)}
          >
            <option value="">最高画质</option>
            <option value="tier:1440">2K / 1080P+</option>
            <option value="tier:1080">1080P</option>
            <option value="tier:720">720P</option>
            <option value="tier:480">480P</option>
            <option value="tier:360">360P</option>
          </select>

          <SpringSwitch
            id="batch-expand-pages"
            checked={expandPages}
            onChange={setExpandPages}
            label="展开多P"
          />

          {hasYouTube && (
            <SpringSwitch
              id="batch-subtitles"
              checked={subtitles}
              onChange={setSubtitles}
              label="字幕"
            />
          )}
        </div>

        <div className="toolbar-right">
          <LoadingButton
            loading={busy}
            loadingText="队列进行中"
            variant="secondary"
            onClick={() => submit(true)}
          >
            仅音频
          </LoadingButton>
          <LoadingButton
            loading={busy}
            loadingText="队列进行中"
            variant="primary"
            onClick={() => submit(false)}
          >
            下载视频
          </LoadingButton>
        </div>
      </div>

      <AnimatePresence>
        {batchStatus && (
          <motion.div
            key={batchStatus.batch_id}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.25, ease: BEZIER.emphasized }}
            className="batch-status"
          >
            <BatchQueueView
              batch={batchStatus}
              onCancelAll={onCancelAll}
              onCancelTask={onCancelTask}
              onRetryTask={onRetryTask}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
