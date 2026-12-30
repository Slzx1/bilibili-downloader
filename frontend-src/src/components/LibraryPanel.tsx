import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { FolderOpen, RefreshCw } from "lucide-react";
import { API, type FileItem, type HistoryItem } from "../lib/api";
import { formatFileSize, formatTime, platformLabel } from "../lib/format";
import { BEZIER, SPRING } from "../lib/motion";
import {
  ConfirmDangerButton,
  CopyButton,
  RollingNumber,
  SegmentedControl,
} from "./Primitives";

export function LibraryPanel({
  historyItems,
  files,
  canOpenFolder,
  refreshing,
  onRefresh,
  onOpenDir,
  onDeleteHistory,
  onBatchDeleteHistory,
  onDeleteFile,
  onToast,
}: {
  historyItems: HistoryItem[];
  files: FileItem[];
  canOpenFolder: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenDir: () => void;
  onDeleteHistory: (id: string) => Promise<void>;
  onBatchDeleteHistory: (ids: string[]) => Promise<void>;
  onDeleteFile: (name: string) => Promise<void>;
  onToast: (msg: string, type?: "info" | "success" | "error") => void;
}) {
  const [subTab, setSubTab] = useState<"history" | "files">("history");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const validSelected = selectedIds.filter((id) =>
    historyItems.some((item) => item.id === id)
  );
  const allSelected =
    historyItems.length > 0 && validSelected.length === historyItems.length;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleSelectAll = () => {
    setSelectedIds(allSelected ? [] : historyItems.map((i) => i.id));
  };

  return (
    <div className="surface-card">
      <div className="library-head">
        <SegmentedControl
          layoutId="library-seg-pill"
          ariaLabel="记录视图"
          value={subTab}
          onChange={setSubTab}
          options={[
            { value: "history", label: "历史" },
            { value: "files", label: "本地文件" },
          ]}
        />

        <div className="library-actions">
          {canOpenFolder && (
            <motion.button
              type="button"
              className="btn btn-ghost btn-sm"
              whileTap={{ scale: 0.95 }}
              transition={SPRING.micro}
              onClick={onOpenDir}
            >
              <FolderOpen size={14} />
              <span>打开目录</span>
            </motion.button>
          )}
          <motion.button
            type="button"
            className={`icon-btn icon-btn-sm${refreshing ? " is-spinning" : ""}`}
            title="刷新"
            aria-label="刷新"
            whileTap={{ scale: 0.9 }}
            transition={SPRING.micro}
            onClick={onRefresh}
          >
            <RefreshCw size={15} />
          </motion.button>
        </div>
      </div>

      <AnimatePresence mode="wait" initial={false}>
        {subTab === "history" ? (
          <motion.div
            key="history-view"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4, transition: { duration: 0.14, ease: BEZIER.crispExit } }}
            transition={{ duration: 0.22, ease: BEZIER.emphasized }}
          >
            {historyItems.length === 0 ? (
              <div className="empty-state">暂无记录</div>
            ) : (
              <>
                <div className="list-toolbar">
                  <label className="toggle-check">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleSelectAll}
                    />
                    <span>全选</span>
                  </label>
                  <ConfirmDangerButton
                    disabled={validSelected.length === 0}
                    label={
                      validSelected.length > 0
                        ? `删除 (${validSelected.length})`
                        : "删除所选"
                    }
                    confirmLabel={`确认删除 ${validSelected.length} 项`}
                    onConfirm={async () => {
                      await onBatchDeleteHistory(validSelected);
                      setSelectedIds([]);
                    }}
                  />
                </div>

                <div className="item-list">
                  <AnimatePresence mode="popLayout" initial={false}>
                    {historyItems.map((item) => {
                      const checked = validSelected.includes(item.id);
                      const pName = platformLabel(item.platform);
                      return (
                        <motion.div
                          key={item.id}
                          layout
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{
                            opacity: 0,
                            scale: 0.97,
                            transition: { duration: 0.16, ease: BEZIER.crispExit },
                          }}
                          transition={SPRING.layout}
                          className="row-item"
                        >
                          <input
                            type="checkbox"
                            className="row-check"
                            checked={checked}
                            onChange={() => toggleSelect(item.id)}
                          />
                          <div className="row-main">
                            <span className="row-title" title={item.title || item.url}>
                              {item.title || item.url}
                            </span>
                            <div className="row-sub">
                              {pName && (
                                <span className={`pill pill-sm pill-${item.platform || ""}`}>
                                  {pName}
                                </span>
                              )}
                              <span>{formatTime(item.time)}</span>
                            </div>
                          </div>
                          <div className="row-actions">
                            {item.url && (
                              <CopyButton
                                text={item.url}
                                title="复制链接"
                                onCopied={() => onToast("已复制链接", "success")}
                              />
                            )}
                            <ConfirmDangerButton
                              label="删除"
                              confirmLabel="确认删除"
                              onConfirm={() => onDeleteHistory(item.id)}
                            />
                          </div>
                        </motion.div>
                      );
                    })}
                  </AnimatePresence>
                </div>
              </>
            )}
          </motion.div>
        ) : (
          <motion.div
            key="files-view"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4, transition: { duration: 0.14, ease: BEZIER.crispExit } }}
            transition={{ duration: 0.22, ease: BEZIER.emphasized }}
          >
            {files.length === 0 ? (
              <div className="empty-state">暂无文件</div>
            ) : (
              <div className="item-list">
                <div className="list-toolbar-lite">
                  <span className="muted-meta">
                    共 <RollingNumber value={files.length} /> 个文件
                  </span>
                </div>
                <AnimatePresence mode="popLayout" initial={false}>
                  {files.map((f) => {
                    const extMatch = /\.([a-z0-9]+)$/i.exec(f.name || "");
                    const ext = extMatch ? extMatch[1].toLowerCase() : "file";
                    const isAudio = ["mp3", "m4a", "flac", "wav"].includes(ext);
                    return (
                      <motion.div
                        key={f.name}
                        layout
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{
                          opacity: 0,
                          scale: 0.97,
                          transition: { duration: 0.16, ease: BEZIER.crispExit },
                        }}
                        transition={SPRING.layout}
                        className="row-item"
                      >
                        <span className={`file-ext-badge${isAudio ? " is-audio" : ""}`}>
                          {ext.slice(0, 4)}
                        </span>
                        <div className="row-main">
                          <span className="row-title" title={f.name}>
                            {f.name}
                          </span>
                          <div className="row-sub">
                            <span>{formatFileSize(f.size) || "0 B"}</span>
                            <span>·</span>
                            <span>{formatTime(f.mtime)}</span>
                          </div>
                        </div>
                        <div className="row-actions">
                          <a
                            className="btn btn-ghost btn-xs"
                            href={API.getFileDownloadUrl(f.name)}
                            download={f.name}
                          >
                            保存
                          </a>
                          <ConfirmDangerButton
                            label="删除"
                            confirmLabel="确认删除"
                            onConfirm={() => onDeleteFile(f.name)}
                          />
                        </div>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
