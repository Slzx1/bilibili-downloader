"""本地配置管理：持久化 B站登录凭据（Cookie/refresh_token）与应用设置（代理等）。

向后兼容旧版仅含 {"sessdata": "..."} 的 bili_config.json。
采用临时文件 + os.replace 原子写入，避免异常中断损坏配置。
"""
from __future__ import annotations

import json
import os
import threading

from ..config import BILI_CONFIG_FILE


class BiliConfigManager:
    """B站账号凭据与用户配置管理器：读写 bili_config.json。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()

    def _read_raw(self) -> dict:
        if not BILI_CONFIG_FILE.exists():
            return {}
        try:
            with open(BILI_CONFIG_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            return data if isinstance(data, dict) else {}
        except (json.JSONDecodeError, OSError):
            return {}

    def _write_raw(self, data: dict) -> None:
        BILI_CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = BILI_CONFIG_FILE.with_suffix(".json.tmp")
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp_path, BILI_CONFIG_FILE)

    # ---------- B站凭据 ----------

    def get_sessdata(self) -> str:
        """读取已保存的 SESSDATA，无配置返回空串。"""
        with self._lock:
            return str(self._read_raw().get("sessdata", "") or "")

    def get_cookies(self) -> dict[str, str]:
        """读取全部已保存的 B站登录 Cookie 字段（仅返回非空项）。"""
        with self._lock:
            data = self._read_raw()
        cookies: dict[str, str] = {}
        mapping = {
            "SESSDATA": data.get("sessdata"),
            "bili_jct": data.get("bili_jct"),
            "DedeUserID": data.get("dedeuserid"),
            "DedeUserID__ckMd5": data.get("dedeuserid_ckmd5"),
        }
        for k, v in mapping.items():
            s = str(v or "").strip()
            if s:
                cookies[k] = s
        return cookies

    def get_auth_data(self) -> dict:
        """读取完整 B站认证信息（含 refresh_token）。"""
        with self._lock:
            data = self._read_raw()
        return {
            "sessdata": str(data.get("sessdata", "") or ""),
            "bili_jct": str(data.get("bili_jct", "") or ""),
            "dedeuserid": str(data.get("dedeuserid", "") or ""),
            "dedeuserid_ckmd5": str(data.get("dedeuserid_ckmd5", "") or ""),
            "refresh_token": str(data.get("refresh_token", "") or ""),
        }

    def set_sessdata(self, value: str) -> None:
        """手动保存 SESSDATA；空串等价于清除登录态。"""
        value = (value or "").strip()
        with self._lock:
            data = self._read_raw()
            if not value:
                for k in ("sessdata", "bili_jct", "dedeuserid", "dedeuserid_ckmd5", "refresh_token"):
                    data.pop(k, None)
            else:
                data["sessdata"] = value
            self._write_raw(data)

    def set_auth_data(
        self,
        *,
        sessdata: str,
        bili_jct: str = "",
        dedeuserid: str = "",
        dedeuserid_ckmd5: str = "",
        refresh_token: str = "",
    ) -> None:
        """保存完整 B站扫码登录凭据。"""
        with self._lock:
            data = self._read_raw()
            data["sessdata"] = (sessdata or "").strip()
            if bili_jct:
                data["bili_jct"] = bili_jct.strip()
            if dedeuserid:
                data["dedeuserid"] = dedeuserid.strip()
            if dedeuserid_ckmd5:
                data["dedeuserid_ckmd5"] = dedeuserid_ckmd5.strip()
            if refresh_token:
                data["refresh_token"] = refresh_token.strip()
            self._write_raw(data)

    def clear_auth(self) -> None:
        """退出登录：清除所有 B站凭据，保留代理等其他设置。"""
        self.set_sessdata("")

    # ---------- 通用设置（如 YouTube 代理） ----------

    def get_proxy(self) -> str:
        """读取用户自定义的代理地址（空串表示自动检测系统代理）。"""
        with self._lock:
            return str(self._read_raw().get("proxy", "") or "")

    def set_proxy(self, value: str) -> None:
        """保存代理地址（空串表示恢复自动检测）。"""
        value = (value or "").strip()
        with self._lock:
            data = self._read_raw()
            if value:
                data["proxy"] = value
            else:
                data.pop("proxy", None)
            self._write_raw(data)

    def get_disclaimer_dismissed(self) -> bool:
        """是否已永久关闭免责声明弹窗。"""
        with self._lock:
            return bool(self._read_raw().get("disclaimer_dismissed", False))

    def set_disclaimer_dismissed(self, value: bool) -> None:
        """保存免责声明永久关闭状态。"""
        with self._lock:
            data = self._read_raw()
            data["disclaimer_dismissed"] = bool(value)
            self._write_raw(data)


# 模块级单例
bili_config = BiliConfigManager()
