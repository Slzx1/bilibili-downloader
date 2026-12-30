import { useEffect, useState } from "react";
import { easingFn } from "../lib/motion";

/**
 * 苹果风格液态玻璃光学折射滤镜（Liquid Glass SVG feDisplacementMap）：
 * - 在离屏 Canvas 上按 SDF 圆角边缘生成平滑折射法线贴图（中间平坦、边缘弯曲）
 * - 使用 Bézier 缓动曲线精细控制边缘折射衰减，确保文字经过顶栏与灵动岛边缘时产生自然弯曲，
 *   而中心区域始终清晰锐利。
 * - 仅在 Chromium / Android WebView 启用 backdrop-filter SVG 折射，Safari/Firefox 自动降级为纯净磨砂。
 */

function generateBezelDisplacementMap(width: number, height: number, bezelPx: number): string {
  if (typeof document === "undefined") return "";
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  const img = ctx.createImageData(width, height);
  const data = img.data;
  const radius = Math.min(height / 2, bezelPx * 1.6);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // 到边缘的距离（上下左右）
      const dxLeft = x;
      const dxRight = width - 1 - x;
      const dyTop = y;
      const dyBottom = height - 1 - y;

      let nx = 0;
      let ny = 0;

      // 水平边缘折射（左右圆弧边缘）
      if (dxLeft < radius) {
        const t = 1 - dxLeft / radius;
        nx = easingFn.emphasized(t);
      } else if (dxRight < radius) {
        const t = 1 - dxRight / radius;
        nx = -easingFn.emphasized(t);
      }

      // 垂直边缘折射（顶部与底部边缘）
      if (dyTop < bezelPx) {
        const t = 1 - dyTop / bezelPx;
        ny = easingFn.emphasized(t);
      } else if (dyBottom < bezelPx) {
        const t = 1 - dyBottom / bezelPx;
        ny = -easingFn.emphasized(t);
      }

      const idx = (y * width + x) * 4;
      // feDisplacementMap 中性值为 128；R 通道控制 X 位移，G 通道控制 Y 位移
      data[idx] = Math.round(128 + nx * 96);
      data[idx + 1] = Math.round(128 + ny * 96);
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

function isChromiumEngine(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /Chrome|Chromium|Android|Edg/i.test(ua) && !/Firefox/i.test(ua);
}

export function LiquidGlassFilters() {
  const [maps, setMaps] = useState<{ island: string; bar: string } | null>(null);

  useEffect(() => {
    if (!isChromiumEngine()) return;
    try {
      const island = generateBezelDisplacementMap(220, 44, 14);
      const bar = generateBezelDisplacementMap(320, 64, 12);
      if (island && bar) {
        setMaps({ island, bar });
        document.documentElement.classList.add("has-liquid-glass");
      }
    } catch {
      // 降级为标准磨砂玻璃
    }
    return () => {
      document.documentElement.classList.remove("has-liquid-glass");
    };
  }, []);

  if (!maps) return null;

  return (
    <svg
      aria-hidden="true"
      width="0"
      height="0"
      style={{ position: "fixed", width: 0, height: 0, pointerEvents: "none" }}
    >
      <defs>
        {/* 灵动岛液态玻璃折射滤镜（更明显的胶囊边缘折射弯曲） */}
        <filter
          id="vf-liquid-island"
          x="0%"
          y="0%"
          width="100%"
          height="100%"
          colorInterpolationFilters="sRGB"
        >
          <feImage
            href={maps.island}
            x="0"
            y="0"
            width="100%"
            height="100%"
            preserveAspectRatio="none"
            result="dispMap"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="dispMap"
            scale="10"
            xChannelSelector="R"
            yChannelSelector="G"
            result="refracted"
          />
          <feGaussianBlur in="refracted" stdDeviation="0.25" />
        </filter>

        {/* 顶栏液态玻璃滤镜（极细腻边缘折射，保障长列表滚动 60fps+ 清晰可读） */}
        <filter
          id="vf-liquid-bar"
          x="0%"
          y="0%"
          width="100%"
          height="100%"
          colorInterpolationFilters="sRGB"
        >
          <feImage
            href={maps.bar}
            x="0"
            y="0"
            width="100%"
            height="100%"
            preserveAspectRatio="none"
            result="dispMap"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="dispMap"
            scale="5"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </defs>
    </svg>
  );
}
