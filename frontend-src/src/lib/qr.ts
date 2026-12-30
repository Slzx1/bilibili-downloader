// 引入已验证 0 差异的离线 ISO/IEC 18004 二维码 SVG 生成器
import "./qrcode.js";

declare global {
  interface Window {
    QRCodeSVG?: {
      toSvg(text: string): string;
    };
  }
}

export function renderQrSvg(text: string): string {
  if (window.QRCodeSVG && typeof window.QRCodeSVG.toSvg === "function") {
    return window.QRCodeSVG.toSvg(text);
  }
  return "";
}
