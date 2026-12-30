import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import NumberFlow from "@number-flow/react";
import { Check, Copy, Contrast, Loader2, Moon, Sun } from "lucide-react";
import { BEZIER, NUMBER_FLOW_TIMING, SPRING } from "../lib/motion";

/* =========================================================
   NumberFlow 封装：数字丝滑滚动 + 符号等宽对齐
   ========================================================= */
export function RollingNumber({
  value,
  suffix = "",
  prefix = "",
  className = "",
}: {
  value: number;
  suffix?: string;
  prefix?: string;
  className?: string;
}) {
  return (
    <NumberFlow
      value={value}
      prefix={prefix}
      suffix={suffix}
      className={`rolling-num ${className}`.trim()}
      transformTiming={NUMBER_FLOW_TIMING.transformTiming}
      spinTiming={NUMBER_FLOW_TIMING.spinTiming}
      opacityTiming={NUMBER_FLOW_TIMING.opacityTiming}
    />
  );
}

/* =========================================================
   Motion layoutId 弹簧分段指示器
   ========================================================= */
export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  hidden?: boolean;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  layoutId,
  variant = "segmented",
  ariaLabel,
}: {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  layoutId: string;
  variant?: "nav" | "segmented";
  ariaLabel?: string;
}) {
  const visible = options.filter((o) => !o.hidden);
  const wrapCls = variant === "nav" ? "nav-tabs" : "segmented";
  const btnCls = variant === "nav" ? "nav-tab" : "seg-btn";
  const indCls = variant === "nav" ? "nav-tab-pill" : "seg-pill";

  return (
    <div className={wrapCls} role="tablist" aria-label={ariaLabel}>
      {visible.map((opt) => {
        const active = opt.value === value;
        return (
          <motion.button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            className={`${btnCls}${active ? " is-active" : ""}`}
            onClick={() => onChange(opt.value)}
            whileTap={{ scale: 0.96 }}
            transition={SPRING.micro}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                className={indCls}
                transition={SPRING.tab}
                aria-hidden="true"
              />
            )}
            <span className="tab-label-text">{opt.label}</span>
          </motion.button>
        );
      })}
    </div>
  );
}

/* =========================================================
   Animate UI 风格：弹性回弹开关（SpringSwitch）
   ========================================================= */
export function SpringSwitch({
  checked,
  onChange,
  label,
  id,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  id?: string;
}) {
  const [pressed, setPressed] = useState(false);

  return (
    <label
      htmlFor={id}
      className={`spring-switch-wrap${checked ? " is-checked" : ""}`}
      onPointerDown={() => setPressed(true)}
      onPointerUp={() => setPressed(false)}
      onPointerLeave={() => setPressed(false)}
      onPointerCancel={() => setPressed(false)}
    >
      <input
        id={id}
        type="checkbox"
        className="sr-only"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className={`spring-switch-track${checked ? " is-on" : ""}`} aria-hidden="true">
        <motion.span
          className="spring-switch-thumb"
          layout
          animate={{
            width: pressed ? 18 : 14,
          }}
          transition={SPRING.switch}
        />
      </span>
      <span className="spring-switch-label">{label}</span>
    </label>
  );
}

/* =========================================================
   Animate UI 风格：内置弹性加载态按钮（LoadingButton）
   ========================================================= */
export function LoadingButton({
  loading = false,
  loadingText,
  variant = "primary",
  size = "md",
  className = "",
  disabled = false,
  children,
  onClick,
  type = "button",
  title,
}: {
  loading?: boolean;
  loadingText?: string;
  variant?: "primary" | "secondary" | "ghost" | "danger" | "danger-ghost";
  size?: "md" | "sm" | "xs";
  className?: string;
  disabled?: boolean;
  children: React.ReactNode;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  type?: "button" | "submit";
  title?: string;
}) {
  const sizeCls = size === "sm" ? " btn-sm" : size === "xs" ? " btn-xs" : "";
  return (
    <motion.button
      type={type}
      title={title}
      disabled={disabled || loading}
      onClick={onClick}
      whileTap={disabled || loading ? undefined : { scale: 0.965 }}
      transition={SPRING.micro}
      className={`btn btn-${variant}${sizeCls}${loading ? " is-loading" : ""} ${className}`.trim()}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        {loading ? (
          <motion.span
            key="loading"
            className="btn-inner"
            initial={{ opacity: 0, y: 6, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.92 }}
            transition={{ duration: 0.18, ease: BEZIER.emphasized }}
          >
            <Loader2 size={14} className="btn-spinner" />
            <span>{loadingText || children}</span>
          </motion.span>
        ) : (
          <motion.span
            key="idle"
            className="btn-inner"
            initial={{ opacity: 0, y: -6, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.95 }}
            transition={{ duration: 0.18, ease: BEZIER.emphasized }}
          >
            {children}
          </motion.span>
        )}
      </AnimatePresence>
    </motion.button>
  );
}

/* =========================================================
   Magic UI 风格：一键复制微交互按钮（Copy -> Check 弹性切换）
   ========================================================= */
export function CopyButton({
  text,
  label,
  title = "复制",
  onCopied,
  className = "",
}: {
  text: string;
  label?: string;
  title?: string;
  onCopied?: () => void;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        // ignore
      }
      ta.remove();
    }
    setCopied(true);
    onCopied?.();
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <motion.button
      type="button"
      title={copied ? "已复制" : title}
      aria-label={copied ? "已复制" : title}
      onClick={handleCopy}
      whileTap={{ scale: 0.92 }}
      transition={SPRING.micro}
      className={`${label ? "btn btn-ghost btn-xs" : "icon-btn icon-btn-sm"} copy-btn${
        copied ? " is-copied" : ""
      } ${className}`.trim()}
    >
      <AnimatePresence mode="wait" initial={false}>
        {copied ? (
          <motion.span
            key="check"
            className="copy-icon-wrap"
            initial={{ scale: 0.5, rotate: -30, opacity: 0 }}
            animate={{ scale: 1, rotate: 0, opacity: 1 }}
            exit={{ scale: 0.5, opacity: 0 }}
            transition={SPRING.micro}
          >
            <Check size={14} strokeWidth={2.3} />
          </motion.span>
        ) : (
          <motion.span
            key="copy"
            className="copy-icon-wrap"
            initial={{ scale: 0.7, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.7, opacity: 0 }}
            transition={SPRING.micro}
          >
            <Copy size={14} strokeWidth={1.9} />
          </motion.span>
        )}
      </AnimatePresence>
      {label && <span>{copied ? "已复制" : label}</span>}
    </motion.button>
  );
}

/* =========================================================
   两步内联确认危险按钮（替代 window.confirm）
   ========================================================= */
export function ConfirmDangerButton({
  label,
  confirmLabel = "确认删除",
  onConfirm,
  disabled = false,
  size = "xs",
  className = "",
}: {
  label: string;
  confirmLabel?: string;
  onConfirm: () => void | Promise<void>;
  disabled?: boolean;
  size?: "sm" | "xs";
  className?: string;
}) {
  const [armed, setArmed] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleClick = () => {
    if (armed) {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      setArmed(false);
      onConfirm();
      return;
    }
    setArmed(true);
    timerRef.current = window.setTimeout(() => setArmed(false), 3000);
  };

  return (
    <motion.button
      type="button"
      disabled={disabled}
      onClick={handleClick}
      whileTap={disabled ? undefined : { scale: 0.95 }}
      transition={SPRING.micro}
      className={`btn ${armed ? "btn-danger" : "btn-danger-ghost"} btn-${size} ${className}`.trim()}
    >
      {armed ? confirmLabel : label}
    </motion.button>
  );
}

/* =========================================================
   Magic UI 风格：三态主题按钮（View Transitions 圆形扩散 + 图标弹性切换）
   ========================================================= */
export type ThemeMode = "auto" | "light" | "dark";

const THEME_LABELS: Record<ThemeMode, string> = {
  auto: "主题：跟随系统",
  light: "主题：浅色",
  dark: "主题：深色",
};

export function AnimatedThemeButton({
  mode,
  onToggle,
}: {
  mode: ThemeMode;
  onToggle: (origin: { x: number; y: number }) => void;
}) {
  const btnRef = useRef<HTMLButtonElement>(null);

  const handleClick = () => {
    const rect = btnRef.current?.getBoundingClientRect();
    const x = rect ? rect.left + rect.width / 2 : window.innerWidth - 28;
    const y = rect ? rect.top + rect.height / 2 : 28;
    onToggle({ x, y });
  };

  return (
    <motion.button
      ref={btnRef}
      id="theme-toggle-btn"
      type="button"
      className="icon-btn"
      title={THEME_LABELS[mode]}
      aria-label={THEME_LABELS[mode]}
      onClick={handleClick}
      whileTap={{ scale: 0.9 }}
      transition={SPRING.micro}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={mode}
          className="theme-icon-wrap"
          initial={{ scale: 0.55, rotate: -45, opacity: 0 }}
          animate={{ scale: 1, rotate: 0, opacity: 1 }}
          exit={{ scale: 0.55, rotate: 45, opacity: 0 }}
          transition={SPRING.micro}
        >
          {mode === "auto" ? (
            <Contrast size={17} strokeWidth={1.9} />
          ) : mode === "light" ? (
            <Sun size={17} strokeWidth={1.9} />
          ) : (
            <Moon size={17} strokeWidth={1.9} />
          )}
        </motion.span>
      </AnimatePresence>
    </motion.button>
  );
}

/* =========================================================
   液态玻璃灵动岛单岛提示（始终位于顶栏下方，弹出/替换/收起弹簧动画）
   ========================================================= */
export interface ToastPayload {
  id: number;
  message: string;
  type: "info" | "success" | "error";
}

export function DynamicIslandToast({
  toast,
  onDismiss,
}: {
  toast: ToastPayload | null;
  onDismiss: () => void;
}) {
  return (
    <div id="toast-container" className="toast-container" aria-live="polite">
      <AnimatePresence>
        {toast && (
          <motion.div
            key="island-pill"
            layout
            role="status"
            onClick={onDismiss}
            className={`toast liquid-island toast-${toast.type}`}
            initial={{ opacity: 0, y: -10, scaleX: 0.74, scaleY: 0.78, filter: "blur(4px)" }}
            animate={{ opacity: 1, y: 0, scaleX: 1, scaleY: 1, filter: "blur(0px)" }}
            exit={{
              opacity: 0,
              y: -9,
              scaleX: 0.82,
              scaleY: 0.8,
              filter: "blur(3px)",
              transition: { duration: 0.22, ease: BEZIER.crispExit },
            }}
            transition={{
              opacity: { duration: 0.2, ease: BEZIER.emphasized },
              filter: { duration: 0.22, ease: BEZIER.emphasized },
              layout: SPRING.island,
              default: SPRING.island,
            }}
          >
            <motion.span
              key={`dot-${toast.type}`}
              className="toast-dot"
              initial={{ scale: 0.6 }}
              animate={{ scale: 1 }}
              transition={SPRING.micro}
            />
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={toast.id}
                className="toast-text"
                initial={{ opacity: 0, y: 5, filter: "blur(2px)" }}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                exit={{ opacity: 0, y: -5, filter: "blur(2px)" }}
                transition={{ duration: 0.2, ease: BEZIER.emphasized }}
              >
                {toast.message}
              </motion.span>
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
