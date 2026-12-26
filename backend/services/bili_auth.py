"""B站账号认证服务：Web 端扫码登录、登录态校验与过期检测。

扫码登录流程（兼容 B站 2025/2026 新旧两种返回格式）：
1. GET /x/passport-login/web/qrcode/generate 获取 url 与 qrcode_key
2. 前端渲染二维码，轮询 GET /x/passport-login/web/qrcode/poll?qrcode_key=...
3. 确认登录后（data.code == 0）：
   - 路径 A：直接从 poll 响应的 Set-Cookie 中提取 SESSDATA / bili_jct / DedeUserID
   - 路径 B：从 data.url 的 query 参数中提取（旧版流程）
   - 路径 C：若 data.url 返回带 ticket 的跨域地址（2026 新版流程），
     自动跟随访问 crossDomain / sso 地址完成换票并收集 Set-Cookie
4. 校验登录状态：调用 /x/web-interface/nav 获取昵称、头像、大会员状态，
   并可选调用 /x/passport-login/web/cookie/info 检查是否即将需要刷新。
"""
from __future__ import annotations

import re
from urllib.parse import parse_qs, quote, urlparse

import requests

from .bili_config import bili_config

_QR_GENERATE_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate"
_QR_POLL_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll"
_NAV_URL = "https://api.bilibili.com/x/web-interface/nav"
_COOKIE_INFO_URL = "https://passport.bilibili.com/x/passport-login/web/cookie/info"

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/126.0.0.0 Safari/537.36"
    ),
    "Referer": "https://passport.bilibili.com/",
    "Origin": "https://passport.bilibili.com",
}


class BiliAuthError(Exception):
    """B站认证接口异常。"""


def _collect_set_cookies(resp: requests.Response) -> dict[str, str]:
    """从响应及其重定向链的 Set-Cookie 头与 cookies 中提取所有键值对。"""
    found: dict[str, str] = {}
    for r in list(resp.history) + [resp]:
        # 1. requests 解析后的 cookies
        for k, v in r.cookies.items():
            if k and v:
                found[k] = v
        # 2. 原始 raw headers（支持多条 Set-Cookie）
        raw_headers = getattr(r.raw, "headers", None)
        set_cookies: list[str] = []
        if raw_headers is not None and hasattr(raw_headers, "getlist"):
            set_cookies = raw_headers.getlist("Set-Cookie")
        elif "Set-Cookie" in r.headers:
            set_cookies = [r.headers["Set-Cookie"]]
        for header_val in set_cookies:
            pair = header_val.split(";", 1)[0]
            if "=" in pair:
                name, val = pair.split("=", 1)
                name, val = name.strip(), val.strip()
                if name and val:
                    found[name] = val
    return found


def _exchange_cross_domain_ticket(
    sess: requests.Session, ticket: str, gourl: str, raw_url: str = ""
) -> dict[str, str]:
    """使用扫码返回的跨域 ticket 换取真实登录 Cookie（SESSDATA 等）。"""
    cookies: dict[str, str] = {}
    candidate_urls: list[str] = []
    if raw_url:
        candidate_urls.append(raw_url)
    encoded_gourl = quote(gourl or "https://www.bilibili.com", safe="")
    candidate_urls.extend([
        f"https://passport.biligame.com/x/passport-login/web/crossDomain?ticket={ticket}&gourl={encoded_gourl}",
        f"https://passport.bilibili.com/x/passport-login/web/crossDomain?ticket={ticket}&gourl={encoded_gourl}",
        f"https://passport.biligame.com/crossDomain?ticket={ticket}&gourl={encoded_gourl}",
    ])

    seen: set[str] = set()
    for url in candidate_urls:
        if url in seen:
            continue
        seen.add(url)
        try:
            r = sess.get(url, timeout=15, allow_redirects=True)
        except requests.RequestException:
            continue
        cookies.update(_collect_set_cookies(r))
        # 同时检查响应体内是否包含 sso 跳转链接
        if "SESSDATA" not in cookies and r.text:
            for link in re.findall(r"https?://[^\"'\s<>]+", r.text):
                link = link.replace("\\u0026", "&").replace("&amp;", "&")
                low = link.lower()
                if "sso" in low and ("bilibili.com" in low or "biligame.com" in low):
                    try:
                        sub = sess.get(link, timeout=15, allow_redirects=True)
                        cookies.update(_collect_set_cookies(sub))
                    except requests.RequestException:
                        pass
        if "SESSDATA" in cookies:
            break
    return cookies


def generate_qrcode() -> dict:
    """申请新的 B站 Web 登录二维码，返回 {url, qrcode_key}。"""
    try:
        r = requests.get(
            _QR_GENERATE_URL,
            params={"source": "main-fe-header"},
            headers=_HEADERS,
            timeout=15,
        )
        r.raise_for_status()
        payload = r.json()
    except (requests.RequestException, ValueError) as e:
        raise BiliAuthError(f"获取登录二维码失败：{e}") from e

    if payload.get("code") != 0:
        raise BiliAuthError(payload.get("message") or "获取登录二维码失败")

    data = payload.get("data") or {}
    qr_url = data.get("url") or ""
    qr_key = data.get("qrcode_key") or ""
    if not qr_url or not qr_key:
        raise BiliAuthError("二维码接口返回数据不完整")
    return {"url": qr_url, "qrcode_key": qr_key}


def poll_qrcode(qrcode_key: str) -> dict:
    """轮询扫码状态；扫码确认后自动提取并保存 Cookie。

    返回统一状态：
    - status: "waiting" | "scanned" | "expired" | "confirmed" | "error"
    - message: 简短中文状态文本
    - user: 仅在 confirmed 时返回用户信息（可选）
    """
    if not qrcode_key:
        raise BiliAuthError("缺少 qrcode_key")

    sess = requests.Session()
    sess.headers.update(_HEADERS)
    try:
        r = sess.get(
            _QR_POLL_URL,
            params={"qrcode_key": qrcode_key, "source": "main-fe-header"},
            timeout=15,
        )
        r.raise_for_status()
        payload = r.json()
    except (requests.RequestException, ValueError) as e:
        raise BiliAuthError(f"查询扫码状态失败：{e}") from e

    if payload.get("code") != 0:
        raise BiliAuthError(payload.get("message") or "查询扫码状态失败")

    data = payload.get("data") or {}
    code = data.get("code")

    if code == 86101:
        return {"status": "waiting", "message": "等待扫码"}
    if code == 86090:
        return {"status": "scanned", "message": "已扫码，请在手机确认"}
    if code == 86038:
        return {"status": "expired", "message": "二维码已过期"}
    if code != 0:
        return {"status": "error", "message": data.get("message") or f"扫码失败 ({code})"}

    # code == 0：已确认登录，依次尝试从 Set-Cookie / URL query / crossDomain ticket 获取凭据
    cookies = _collect_set_cookies(r)
    success_url = str(data.get("url") or "")
    refresh_token = str(data.get("refresh_token") or "")

    if success_url:
        qs = parse_qs(urlparse(success_url).query)
        for key in ("SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5"):
            if key not in cookies and key in qs and qs[key]:
                cookies[key] = qs[key][0]

        if "SESSDATA" not in cookies and "ticket" in qs and qs["ticket"]:
            gourl = qs.get("gourl", ["https://www.bilibili.com"])[0]
            exchanged = _exchange_cross_domain_ticket(
                sess, qs["ticket"][0], gourl, raw_url=success_url
            )
            cookies.update(exchanged)
        elif "SESSDATA" not in cookies:
            # 兜底：直接访问 success_url 收集 Set-Cookie
            try:
                r2 = sess.get(success_url, timeout=15, allow_redirects=True)
                cookies.update(_collect_set_cookies(r2))
            except requests.RequestException:
                pass

    sessdata = cookies.get("SESSDATA", "").strip()
    if not sessdata:
        return {
            "status": "error",
            "message": "扫码已确认，但未能提取到 SESSDATA，请重试或手动填入",
        }

    bili_config.set_auth_data(
        sessdata=sessdata,
        bili_jct=cookies.get("bili_jct", ""),
        dedeuserid=cookies.get("DedeUserID", ""),
        dedeuserid_ckmd5=cookies.get("DedeUserID__ckMd5", ""),
        refresh_token=refresh_token,
    )

    user_status = get_login_status()
    return {
        "status": "confirmed",
        "message": "登录成功",
        "user": user_status,
    }


def get_login_status() -> dict:
    """校验当前活跃账号登录状态，同步昵称/头像并返回全部已保存账号列表。"""
    active = bili_config.get_active_account()
    cookies = bili_config.get_cookies()
    active_uid = str(active.get("uid", "")) if active else ""
    if not cookies.get("SESSDATA"):
        return {
            "logged_in": False,
            "has_sessdata": False,
            "expired": False,
            "need_refresh": False,
            "uid": "",
            "uname": "",
            "face": "",
            "mid": 0,
            "vip_status": 0,
            "vip_type": 0,
            "vip_label": "",
            "accounts": bili_config.list_accounts_public(),
        }

    sess = requests.Session()
    sess.headers.update({
        "User-Agent": _HEADERS["User-Agent"],
        "Referer": "https://www.bilibili.com/",
    })
    for k, v in cookies.items():
        sess.cookies.set(k, v, domain=".bilibili.com")

    try:
        r = sess.get(_NAV_URL, timeout=10)
        r.raise_for_status()
        payload = r.json()
    except (requests.RequestException, ValueError):
        return {
            "logged_in": False,
            "has_sessdata": True,
            "expired": False,
            "need_refresh": False,
            "network_error": True,
            "uid": active_uid,
            "uname": str((active or {}).get("uname") or ""),
            "face": str((active or {}).get("face") or ""),
            "mid": int((active or {}).get("mid") or 0),
            "vip_status": int((active or {}).get("vip_status") or 0),
            "vip_type": int((active or {}).get("vip_type") or 0),
            "vip_label": str((active or {}).get("vip_label") or ""),
            "accounts": bili_config.list_accounts_public(),
        }

    data = payload.get("data") or {}
    is_login = bool(payload.get("code") == 0 and data.get("isLogin"))
    if not is_login:
        return {
            "logged_in": False,
            "has_sessdata": True,
            "expired": True,
            "need_refresh": False,
            "uid": active_uid,
            "uname": str((active or {}).get("uname") or ""),
            "face": str((active or {}).get("face") or ""),
            "mid": int((active or {}).get("mid") or 0),
            "vip_status": 0,
            "vip_type": 0,
            "vip_label": "",
            "accounts": bili_config.list_accounts_public(),
        }

    vip_status = int(data.get("vipStatus") or 0)
    vip_type = int(data.get("vipType") or 0)
    vip_label = ""
    if vip_status == 1:
        vip_label = "年度大会员" if vip_type >= 2 else "大会员"

    face = str(data.get("face") or "")
    if face.startswith("http://"):
        face = "https://" + face[7:]
    uname = str(data.get("uname") or "")
    mid = int(data.get("mid") or 0)

    # 回写昵称、头像、大会员与真实 mid，便于多账号列表即时展示
    bili_config.update_active_profile(
        mid=mid,
        uname=uname,
        face=face,
        vip_status=vip_status,
        vip_type=vip_type,
        vip_label=vip_label,
    )

    need_refresh = False
    bili_jct = cookies.get("bili_jct", "")
    if bili_jct:
        try:
            rc = sess.get(_COOKIE_INFO_URL, params={"csrf": bili_jct}, timeout=6)
            if rc.ok:
                cdata = rc.json().get("data") or {}
                need_refresh = bool(cdata.get("refresh"))
        except Exception:
            pass

    return {
        "logged_in": True,
        "has_sessdata": True,
        "expired": False,
        "need_refresh": need_refresh,
        "uid": str(mid) if mid > 0 else active_uid,
        "uname": uname,
        "face": face,
        "mid": mid,
        "vip_status": vip_status,
        "vip_type": vip_type,
        "vip_label": vip_label,
        "accounts": bili_config.list_accounts_public(),
    }


def switch_account(uid: str) -> dict | None:
    if not bili_config.switch_account(uid):
        return None
    return get_login_status()


def remove_account(uid: str) -> dict | None:
    if not bili_config.remove_account(uid):
        return None
    return get_login_status()


def logout() -> dict:
    """退出当前活跃账号并返回切换后的状态。"""
    bili_config.clear_auth()
    return get_login_status()
