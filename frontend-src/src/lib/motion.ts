import BezierEasing from "bezier-easing";
import type { Transition } from "motion/react";

/**
 * 统一动效缓动与物理系统（Bézier Easing + Motion Spring）
 * 所有缓动控制点经过统一微调，保持克制、顺滑、无廉价弹跳感。
 */

export const BEZIER = {
  /** 标准减速：卡片入场、面板切换、数字滚动 */
  emphasized: [0.22, 1, 0.36, 1] as const,
  /** 轻弹性展开：灵动岛弹出、弹窗显现 */
  islandEnter: [0.22, 1.24, 0.36, 1] as const,
  /** 干脆收起：灵动岛退场、卡片移除 */
  crispExit: [0.4, 0, 1, 1] as const,
  /** 平滑进出：进度条填充、色值过渡 */
  smooth: [0.25, 0.1, 0.25, 1] as const,
};

/** gre/bezier-easing 可采样函数，供 JS 动效/光学折射阻尼复用 */
export const easingFn = {
  emphasized: BezierEasing(...BEZIER.emphasized),
  smooth: BezierEasing(...BEZIER.smooth),
  crispExit: BezierEasing(...BEZIER.crispExit),
  tactile: BezierEasing(0.34, 1.38, 0.64, 1),
};

/** Motion 弹簧预设：针对不同体量元素精细匹配刚度、阻尼与质量 */
export const SPRING = {
  /** 顶栏 / 分段器滑动胶囊：响应敏捷、零多余晃动 */
  tab: { type: "spring", stiffness: 480, damping: 36, mass: 0.85 } satisfies Transition,
  /** Animate UI 弹性开关：清脆回弹手感 */
  switch: { type: "spring", stiffness: 580, damping: 34, mass: 0.68 } satisfies Transition,
  /** 任务卡片 / 列表布局重排：自然让位不跳变 */
  layout: { type: "spring", stiffness: 390, damping: 33, mass: 0.9 } satisfies Transition,
  /** 弹窗入场：稳重有质感 */
  modal: { type: "spring", stiffness: 430, damping: 34, mass: 0.85 } satisfies Transition,
  /** 灵动岛胶囊：轻弹性弹出与原地替换微弹 */
  island: { type: "spring", stiffness: 470, damping: 30, mass: 0.78 } satisfies Transition,
  /** 微交互图标（复制成功、按钮加载态切换） */
  micro: { type: "spring", stiffness: 520, damping: 32, mass: 0.65 } satisfies Transition,
};

/** NumberFlow 滚字时序（与 Bézier 曲线统一节奏） */
export const NUMBER_FLOW_TIMING = {
  transformTiming: { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  spinTiming: { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  opacityTiming: { duration: 220, easing: "cubic-bezier(0.25, 0.1, 0.25, 1)" },
};
