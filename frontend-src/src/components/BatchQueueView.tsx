import { AnimatePresence, motion } from "motion/react";
import type { BatchStatus } from "../lib/api";
import { statusText } from "../lib/format";
import { BEZIER, SPRING } from "../lib/motion";
import { RollingNumber } from "./Primitives";

export function BatchQueueView({
  batch,
  onCancelAll,
  onCancelTask,
  onRetryTask,
}: {
  batch: BatchStatus;
  onCancelAll: (batchId: string) => void;
  onCancelTask: (taskId: string, batchId: string) => void;
  onRetryTask: (taskId: string, batchId: string) => void;
}) {
  const total = batch.total || 0;
  const completed = batch.completed || 0;
  const failed = batch.failed || 0;
  const cancelled = batch.cancelled || 0;
  const done = completed + failed + cancelled;
  const activeCount = Math.max(0, total - done);
  const overallPct = total > 0 ? Math.round((done / total) * 100) : 0;
  const finished = done >= total && total > 0;

  const barStateCls = finished
    ? failed > 0
      ? " is-error"
      : completed > 0
        ? " is-completed"
        : " is-cancelled"
    : " is-shimmer";

  return (
    <div className="batch-view">
      <div className="batch-head">
        <div className="batch-counts">
          <span>
            完成 <b className="count-ok"><RollingNumber value={completed} /></b> /{" "}
            <RollingNumber value={total} />
          </span>
          {failed > 0 && (
            <span>
              失败 <b className="count-err"><RollingNumber value={failed} /></b>
            </span>
          )}
          {cancelled > 0 && (
            <span>
              取消 <b className="count-muted"><RollingNumber value={cancelled} /></b>
            </span>
          )}
        </div>
        <div className="batch-head-right">
          <span className="progress-pct">
            <RollingNumber value={overallPct} suffix="%" />
          </span>
          {activeCount > 0 && batch.batch_id && (
            <motion.button
              type="button"
              whileTap={{ scale: 0.94 }}
              transition={SPRING.micro}
              className="btn btn-danger-ghost btn-xs"
              onClick={() => onCancelAll(batch.batch_id)}
            >
              全部取消
            </motion.button>
          )}
        </div>
      </div>

      <div className="progress-track">
        <motion.div
          className={`progress-fill${barStateCls}`}
          initial={false}
          animate={{ width: `${overallPct}%` }}
          transition={{ duration: 0.32, ease: BEZIER.emphasized }}
        />
      </div>

      <div className="queue-list">
        <AnimatePresence initial={false}>
          {(batch.tasks || []).map((t) => {
            const status = t.status || "pending";
            const pct =
              status === "completed"
                ? 100
                : Math.max(0, Math.min(100, Math.round(Number(t.progress?.percent) || 0)));
            const speed = t.progress?.speed ? String(t.progress.speed) : "";
            const title = t.title || t.url || "";
            const label = statusText(status);
            const showPct = status === "downloading" || status === "merging";
            const isRunning =
              status === "pending" || status === "downloading" || status === "merging";

            return (
              <motion.div
                key={t.id}
                layout
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={SPRING.layout}
                className="queue-item"
              >
                <div className="queue-item-top">
                  <span className="queue-title" title={title}>
                    {title}
                  </span>
                  {showPct && (
                    <span className="queue-meta">
                      <RollingNumber value={pct} suffix="%" />
                      {speed ? ` · ${speed}` : ""}
                    </span>
                  )}
                  <span className={`pill pill-${status}`}>{label}</span>
                  {isRunning && (
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.94 }}
                      transition={SPRING.micro}
                      className="btn btn-danger-ghost btn-xs"
                      onClick={() => onCancelTask(t.id, batch.batch_id)}
                    >
                      取消
                    </motion.button>
                  )}
                  {status === "failed" && (
                    <>
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.94 }}
                        transition={SPRING.micro}
                        className="btn btn-secondary btn-xs"
                        onClick={() => onRetryTask(t.id, batch.batch_id)}
                      >
                        续传
                      </motion.button>
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.94 }}
                        transition={SPRING.micro}
                        className="btn btn-danger-ghost btn-xs"
                        onClick={() => onCancelTask(t.id, batch.batch_id)}
                      >
                        取消
                      </motion.button>
                    </>
                  )}
                  {status === "cancelled" && (
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.94 }}
                      transition={SPRING.micro}
                      className="btn btn-secondary btn-xs"
                      onClick={() => onRetryTask(t.id, batch.batch_id)}
                    >
                      重下
                    </motion.button>
                  )}
                </div>

                {showPct && (
                  <div className="progress-track">
                    <motion.div
                      className="progress-fill is-shimmer"
                      initial={false}
                      animate={{ width: `${pct}%` }}
                      transition={{ duration: 0.28, ease: BEZIER.emphasized }}
                    />
                  </div>
                )}

                {status === "failed" && t.error && (
                  <div className="queue-err">{t.error}</div>
                )}
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </div>
  );
}
