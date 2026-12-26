"""本地配置管理：持久化多 B站账号凭据与应用设置（代理、免责声明状态等）。

向后兼容旧版单账号 bili_config.json（自动迁移至 accounts 列表）。
采用临时文件 + os.replace 原子写入，避免异常中断损坏配置。
"""
from __future__ import annotations

import hashlib
import json
import os
import threading

from ..config import BILI_CONFIG_FILE


def _fallback_uid(sessdata: str) -> str:
    digest = hashlib.sha1(sessdata.encode("utf-8")).hexdigest()[:10]
    return f"acc_{digest}"


class BiliConfigManager:
    """多账号 B站凭据与用户配置管理器：读写 bili_config.json。"""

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

    def _ensure_migrated(self, data: dict) -> tuple[list[dict], str]:
        """兼容旧版单账号顶层 sessdata 字段，自动迁移为 accounts 列表。"""
        accounts = data.get("accounts")
        if not isinstance(accounts, list):
            accounts = []
        active_uid = str(data.get("active_uid") or "")

        legacy_sess = str(data.get("sessdata") or "").strip()
        if not accounts and legacy_sess:
            uid = str(data.get("dedeuserid") or "").strip() or _fallback_uid(legacy_sess)
            accounts.append({
                "uid": uid,
                "mid": int(uid) if uid.isdigit() else 0,
                "uname": "",
                "face": "",
                "vip_status": 0,
                "vip_type": 0,
                "vip_label": "",
                "sessdata": legacy_sess,
                "bili_jct": str(data.get("bili_jct") or "").strip(),
                "dedeuserid": str(data.get("dedeuserid") or "").strip(),
                "dedeuserid_ckmd5": str(data.get("dedeuserid_ckmd5") or "").strip(),
                "refresh_token": str(data.get("refresh_token") or "").strip(),
            })
            active_uid = uid

        if accounts and not any(str(a.get("uid")) == active_uid for a in accounts):
            active_uid = str(accounts[0].get("uid") or "")
        elif not accounts:
            active_uid = ""
        return accounts, active_uid

    def _sync_legacy_fields(self, data: dict, accounts: list[dict], active_uid: str) -> None:
        """同步顶层字段，保持对旧代码的只读兼容。"""
        data["accounts"] = accounts
        data["active_uid"] = active_uid
        active = next((a for a in accounts if str(a.get("uid")) == active_uid), None)
        if active:
            data["sessdata"] = active.get("sessdata", "")
            data["bili_jct"] = active.get("bili_jct", "")
            data["dedeuserid"] = active.get("dedeuserid", "")
            data["dedeuserid_ckmd5"] = active.get("dedeuserid_ckmd5", "")
            data["refresh_token"] = active.get("refresh_token", "")
        else:
            for k in ("sessdata", "bili_jct", "dedeuserid", "dedeuserid_ckmd5", "refresh_token"):
                data.pop(k, None)

    # ---------- 多账号管理 ----------

    def get_active_account(self) -> dict | None:
        with self._lock:
            data = self._read_raw()
            accounts, active_uid = self._ensure_migrated(data)
            return next((dict(a) for a in accounts if str(a.get("uid")) == active_uid), None)

    def list_accounts_public(self) -> list[dict]:
        """返回不含敏感 Cookie 的账号摘要列表，供前端展示切换。"""
        with self._lock:
            data = self._read_raw()
            accounts, active_uid = self._ensure_migrated(data)
        return [
            {
                "uid": str(a.get("uid") or ""),
                "mid": int(a.get("mid") or 0),
                "uname": str(a.get("uname") or ""),
                "face": str(a.get("face") or ""),
                "vip_label": str(a.get("vip_label") or ""),
                "active": str(a.get("uid") or "") == active_uid,
            }
            for a in accounts
        ]

    def upsert_account(
        self,
        *,
        sessdata: str,
        bili_jct: str = "",
        dedeuserid: str = "",
        dedeuserid_ckmd5: str = "",
        refresh_token: str = "",
        mid: int = 0,
        uname: str = "",
        face: str = "",
        vip_status: int = 0,
        vip_type: int = 0,
        vip_label: str = "",
        activate: bool = True,
    ) -> dict:
        """新增或更新一个 B站账号，并默认设为当前活跃账号。"""
        sessdata = (sessdata or "").strip()
        uid = str(mid) if mid > 0 else ((dedeuserid or "").strip() or _fallback_uid(sessdata))
        with self._lock:
            data = self._read_raw()
            accounts, active_uid = self._ensure_migrated(data)
            existing = next(
                (
                    a for a in accounts
                    if str(a.get("uid")) == uid
                    or (mid > 0 and int(a.get("mid") or 0) == mid)
                    or (sessdata and a.get("sessdata") == sessdata)
                ),
                None,
            )
            record = {
                "uid": uid,
                "mid": int(mid) if mid > 0 else (int(existing.get("mid") or 0) if existing else 0),
                "uname": uname or (existing.get("uname", "") if existing else ""),
                "face": face or (existing.get("face", "") if existing else ""),
                "vip_status": vip_status if uname else (existing.get("vip_status", 0) if existing else 0),
                "vip_type": vip_type if uname else (existing.get("vip_type", 0) if existing else 0),
                "vip_label": vip_label if uname else (existing.get("vip_label", "") if existing else ""),
                "sessdata": sessdata,
                "bili_jct": (bili_jct or "").strip() or (existing.get("bili_jct", "") if existing else ""),
                "dedeuserid": (dedeuserid or "").strip() or (existing.get("dedeuserid", "") if existing else ""),
                "dedeuserid_ckmd5": (dedeuserid_ckmd5 or "").strip() or (existing.get("dedeuserid_ckmd5", "") if existing else ""),
                "refresh_token": (refresh_token or "").strip() or (existing.get("refresh_token", "") if existing else ""),
            }
            if existing is not None:
                idx = accounts.index(existing)
                accounts[idx] = record
            else:
                accounts.append(record)
            if activate or not active_uid:
                active_uid = uid
            self._sync_legacy_fields(data, accounts, active_uid)
            self._write_raw(data)
            return dict(record)

    def update_active_profile(
        self,
        *,
        mid: int,
        uname: str,
        face: str,
        vip_status: int,
        vip_type: int,
        vip_label: str,
    ) -> None:
        """校验 /nav 成功后回写当前账号的昵称/头像/大会员信息与真实 mid。"""
        with self._lock:
            data = self._read_raw()
            accounts, active_uid = self._ensure_migrated(data)
            target = next((a for a in accounts if str(a.get("uid")) == active_uid), None)
            if not target:
                return
            new_uid = str(mid) if mid > 0 else str(target.get("uid") or "")
            # 若同一 mid 已存在其他条目，合并去重
            if new_uid != active_uid:
                accounts = [a for a in accounts if a is target or str(a.get("uid")) != new_uid]
                target["uid"] = new_uid
                active_uid = new_uid
            target["mid"] = int(mid)
            target["uname"] = uname
            target["face"] = face
            target["vip_status"] = int(vip_status)
            target["vip_type"] = int(vip_type)
            target["vip_label"] = vip_label
            self._sync_legacy_fields(data, accounts, active_uid)
            self._write_raw(data)

    def switch_account(self, uid: str) -> bool:
        uid = (uid or "").strip()
        with self._lock:
            data = self._read_raw()
            accounts, _ = self._ensure_migrated(data)
            if not any(str(a.get("uid")) == uid for a in accounts):
                return False
            self._sync_legacy_fields(data, accounts, uid)
            self._write_raw(data)
            return True

    def remove_account(self, uid: str | None = None) -> bool:
        """移除指定账号（未传 uid 时移除当前活跃账号），自动回退到下一个已保存账号。"""
        with self._lock:
            data = self._read_raw()
            accounts, active_uid = self._ensure_migrated(data)
            target_uid = (uid or "").strip() or active_uid
            before = len(accounts)
            accounts = [a for a in accounts if str(a.get("uid")) != target_uid]
            if len(accounts) == before:
                return False
            next_uid = active_uid if any(str(a.get("uid")) == active_uid for a in accounts) else (
                str(accounts[0].get("uid")) if accounts else ""
            )
            self._sync_legacy_fields(data, accounts, next_uid)
            self._write_raw(data)
            return True

    # ---------- 兼容单账号读取接口 ----------

    def get_sessdata(self) -> str:
        acc = self.get_active_account()
        return str(acc.get("sessdata", "") or "") if acc else ""

    def get_cookies(self) -> dict[str, str]:
        acc = self.get_active_account()
        if not acc:
            return {}
        cookies: dict[str, str] = {}
        mapping = {
            "SESSDATA": acc.get("sessdata"),
            "bili_jct": acc.get("bili_jct"),
            "DedeUserID": acc.get("dedeuserid"),
            "DedeUserID__ckMd5": acc.get("dedeuserid_ckmd5"),
        }
        for k, v in mapping.items():
            s = str(v or "").strip()
            if s:
                cookies[k] = s
        return cookies

    def get_auth_data(self) -> dict:
        acc = self.get_active_account() or {}
        return {
            "uid": str(acc.get("uid", "") or ""),
            "sessdata": str(acc.get("sessdata", "") or ""),
            "bili_jct": str(acc.get("bili_jct", "") or ""),
            "dedeuserid": str(acc.get("dedeuserid", "") or ""),
            "dedeuserid_ckmd5": str(acc.get("dedeuserid_ckmd5", "") or ""),
            "refresh_token": str(acc.get("refresh_token", "") or ""),
        }

    def set_sessdata(self, value: str) -> None:
        value = (value or "").strip()
        if not value:
            self.remove_account(None)
        else:
            self.upsert_account(sessdata=value, activate=True)

    def set_auth_data(
        self,
        *,
        sessdata: str,
        bili_jct: str = "",
        dedeuserid: str = "",
        dedeuserid_ckmd5: str = "",
        refresh_token: str = "",
    ) -> None:
        self.upsert_account(
            sessdata=sessdata,
            bili_jct=bili_jct,
            dedeuserid=dedeuserid,
            dedeuserid_ckmd5=dedeuserid_ckmd5,
            refresh_token=refresh_token,
            activate=True,
        )

    def clear_auth(self) -> None:
        """退出当前活跃账号（若有其他已保存账号会自动切换至下一个）。"""
        self.remove_account(None)

    # ---------- 通用设置 ----------

    def get_proxy(self) -> str:
        with self._lock:
            return str(self._read_raw().get("proxy", "") or "")

    def set_proxy(self, value: str) -> None:
        value = (value or "").strip()
        with self._lock:
            data = self._read_raw()
            if value:
                data["proxy"] = value
            else:
                data.pop("proxy", None)
            self._write_raw(data)

    def get_disclaimer_dismissed(self) -> bool:
        with self._lock:
            return bool(self._read_raw().get("disclaimer_dismissed", False))

    def set_disclaimer_dismissed(self, value: bool) -> None:
        with self._lock:
            data = self._read_raw()
            data["disclaimer_dismissed"] = bool(value)
            self._write_raw(data)


bili_config = BiliConfigManager()
