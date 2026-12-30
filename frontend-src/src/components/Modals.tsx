import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, Plus, RefreshCw, Trash2, X } from "lucide-react";
import {
  API,
  type AppSettings,
  type BiliLoginStatus,
  type CrashLogData,
} from "../lib/api";
import { cleanError } from "../lib/format";
import { BEZIER, SPRING } from "../lib/motion";
import { renderQrSvg } from "../lib/qr";
import {
  ConfirmDangerButton,
  CopyButton,
  LoadingButton,
  SegmentedControl,
} from "./Primitives";

export function AccountSettingsModal({
  open,
  initialTab,
  biliUser,
  settings,
  crashLog,
  onClose,
  onBiliUserChange,
  onSettingsChange,
  onRefreshCrashLog,
  onClearCrashLog,
  onToast,
}: {
  open: boolean;
  initialTab: "account" | "network";
  biliUser: BiliLoginStatus | null;
  settings: AppSettings;
  crashLog: CrashLogData;
  onClose: () => void;
  onBiliUserChange: (u: BiliLoginStatus) => void;
  onSettingsChange: (s: AppSettings) => void;
  onRefreshCrashLog: () => void;
  onClearCrashLog: () => Promise<void>;
  onToast: (msg: string, type?: "info" | "success" | "error") => void;
}) {
  const [tab, setTab] = useState<"account" | "network">(initialTab);
  const [addingAccount, setAddingAccount] = useState(false);

  // QR 状态
  const [qrSvg, setQrSvg] = useState("");
  const [qrStatus, setQrStatus] = useState("哔哩哔哩 App 扫码");
  const [qrTone, setQrTone] = useState<"" | "is-scanned" | "is-expired">("");
  const [qrLoading, setQrLoading] = useState(false);
  const qrTimerRef = useRef<number | null>(null);
  const qrKeyRef = useRef<string | null>(null);

  // 手动 SESSDATA
  const [sessdataInput, setSessdataInput] = useState("");
  const [savingSess, setSavingSess] = useState(false);
  const [switchingUid, setSwitchingUid] = useState<string | null>(null);

  // 代理
  const [proxyInput, setProxyInput] = useState(settings.proxy || "");
  const [savingProxy, setSavingProxy] = useState(false);

  const hasYouTube =
    Array.isArray(settings.platforms) && settings.platforms.includes("youtube");
  const showSettingsTab = hasYouTube || crashLog.available;
  const accounts = Array.isArray(biliUser?.accounts) ? biliUser!.accounts! : [];
  const hasAccounts = accounts.length > 0 || !!biliUser?.logged_in;
  const showOverview = hasAccounts && !addingAccount;

  const stopQrPolling = () => {
    if (qrTimerRef.current) {
      window.clearInterval(qrTimerRef.current);
      qrTimerRef.current = null;
    }
    qrKeyRef.current = null;
  };

  const startQrLogin = async (asAdd = false) => {
    stopQrPolling();
    setAddingAccount(asAdd && hasAccounts);
    setQrLoading(true);
    setQrSvg("");
    setQrTone("");
    setQrStatus("正在生成二维码…");

    try {
      const { url, qrcode_key } = await API.generateBiliQr();
      qrKeyRef.current = qrcode_key;
      setQrSvg(renderQrSvg(url));
      setQrStatus("哔哩哔哩 App 扫码");
      setQrLoading(false);

      qrTimerRef.current = window.setInterval(async () => {
        if (!qrKeyRef.current) {
          stopQrPolling();
          return;
        }
        try {
          const res = await API.pollBiliQr(qrKeyRef.current);
          if (res.status === "waiting") {
            setQrTone("");
            setQrStatus("哔哩哔哩 App 扫码");
          } else if (res.status === "scanned") {
            setQrTone("is-scanned");
            setQrStatus("已扫码，请在手机确认");
          } else if (res.status === "expired") {
            stopQrPolling();
            setQrTone("is-expired");
            setQrStatus("二维码已过期");
          } else if (res.status === "confirmed") {
            stopQrPolling();
            setAddingAccount(false);
            onToast("登录成功", "success");
            if (res.user) onBiliUserChange(res.user);
            else {
              const st = await API.getBiliStatus();
              onBiliUserChange(st);
            }
          } else if (res.status === "error") {
            stopQrPolling();
            setQrTone("is-expired");
            setQrStatus(res.message || "登录失败");
          }
        } catch {
          // ignore transient poll errors
        }
      }, 2000);
    } catch (e) {
      setQrLoading(false);
      setQrTone("is-expired");
      setQrStatus(cleanError(e instanceof Error ? e.message : "生成失败"));
    }
  };

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setAddingAccount(false);
      setProxyInput(settings.proxy || "");
      onRefreshCrashLog();
    } else {
      stopQrPolling();
      setAddingAccount(false);
    }
    return () => stopQrPolling();
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    if (tab === "account") {
      if (!hasAccounts) startQrLogin(false);
    } else {
      stopQrPolling();
    }
  }, [open, tab, hasAccounts]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const handleSwitchAccount = async (uid: string) => {
    if (biliUser?.uid === uid && biliUser?.logged_in) return;
    setSwitchingUid(uid);
    try {
      const st = await API.switchBiliAccount(uid);
      setAddingAccount(false);
      onBiliUserChange(st);
      onToast(st.uname ? `已切换至 ${st.uname}` : "已切换账号", "success");
    } catch (e) {
      onToast(cleanError(e instanceof Error ? e.message : ""), "error");
    } finally {
      setSwitchingUid(null);
    }
  };

  const handleRemoveAccount = async (uid: string) => {
    try {
      const st = await API.removeBiliAccount(uid);
      setAddingAccount(false);
      onBiliUserChange(st);
      onToast("已移除账号", "success");
      if (!st.accounts?.length) startQrLogin(false);
    } catch (e) {
      onToast(cleanError(e instanceof Error ? e.message : ""), "error");
    }
  };

  const handleLogout = async () => {
    try {
      const st = await API.logoutBili();
      setAddingAccount(false);
      onBiliUserChange(st);
      onToast("已退出当前账号", "success");
      if (!st.accounts?.length) startQrLogin(false);
    } catch (e) {
      onToast(cleanError(e instanceof Error ? e.message : ""), "error");
    }
  };

  const handleSaveSessdata = async () => {
    const val = sessdataInput.trim();
    setSavingSess(true);
    try {
      await API.saveBiliConfig(val);
      setSessdataInput("");
      setAddingAccount(false);
      onToast(val ? "已保存" : "已清除", "success");
      const st = await API.getBiliStatus();
      onBiliUserChange(st);
    } catch (e) {
      onToast(cleanError(e instanceof Error ? e.message : ""), "error");
    } finally {
      setSavingSess(false);
    }
  };

  const handleSaveProxy = async (val: string) => {
    setSavingProxy(true);
    try {
      const res = await API.saveSettings(val);
      onSettingsChange({ ...settings, ...res });
      setProxyInput(res.proxy || "");
      onToast(val ? "已保存" : "已恢复自动检测", "success");
    } catch (e) {
      onToast(cleanError(e instanceof Error ? e.message : ""), "error");
    } finally {
      setSavingProxy(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="settings-modal"
          className="modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.16, ease: BEZIER.crispExit } }}
          transition={{ duration: 0.18, ease: BEZIER.smooth }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-title"
            initial={{ opacity: 0, scale: 0.94, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{
              opacity: 0,
              scale: 0.95,
              y: 6,
              transition: { duration: 0.16, ease: BEZIER.crispExit },
            }}
            transition={SPRING.modal}
          >
            <div className="modal-head">
              <SegmentedControl
                layoutId="modal-seg-pill"
                value={tab}
                onChange={setTab}
                options={[
                  { value: "account", label: "B站账号" },
                  {
                    value: "network",
                    label: hasYouTube ? "设置" : "诊断",
                    hidden: !showSettingsTab,
                  },
                ]}
              />
              <h2 id="modal-title" className="sr-only">
                账号与设置
              </h2>
              <motion.button
                type="button"
                className="icon-btn icon-btn-sm"
                aria-label="关闭"
                whileTap={{ scale: 0.88 }}
                onClick={onClose}
              >
                <X size={16} />
              </motion.button>
            </div>

            {tab === "account" ? (
              <div className="modal-body">
                {showOverview ? (
                  <div className="account-profile">
                    <div className="profile-row">
                      {biliUser?.face && (
                        <img
                          className="profile-avatar"
                          src={biliUser.face}
                          alt=""
                          referrerPolicy="no-referrer"
                        />
                      )}
                      <div className="profile-meta">
                        <div className="profile-name-row">
                          <span className="profile-name">
                            {biliUser?.uname ||
                              (biliUser?.mid ? `UID ${biliUser.mid}` : "B站用户")}
                          </span>
                          {biliUser?.vip_label && (
                            <span className="pill pill-vip">{biliUser.vip_label}</span>
                          )}
                        </div>
                        <span className="profile-sub">
                          {biliUser?.logged_in
                            ? biliUser.need_refresh
                              ? "登录态即将过期"
                              : "登录有效"
                            : biliUser?.expired
                              ? "登录已过期"
                              : "离线状态"}
                        </span>
                      </div>
                    </div>

                    <div className="profile-actions">
                      {(biliUser?.need_refresh || biliUser?.expired) && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => startQrLogin(true)}
                        >
                          刷新登录
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-danger-ghost btn-sm"
                        onClick={handleLogout}
                      >
                        退出当前
                      </button>
                    </div>

                    <div className="accounts-section">
                      <div className="accounts-head">
                        <span className="block-label">账号列表</span>
                        <motion.button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          whileTap={{ scale: 0.94 }}
                          onClick={() => startQrLogin(true)}
                        >
                          <Plus size={13} />
                          <span>添加账号</span>
                        </motion.button>
                      </div>
                      <div className="accounts-list">
                        <AnimatePresence initial={false}>
                          {accounts.map((acc) => (
                            <motion.div
                              key={acc.uid}
                              layout
                              initial={{ opacity: 0, y: 4 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, scale: 0.96 }}
                              transition={SPRING.layout}
                              className={`account-row${acc.active ? " is-active" : ""}`}
                            >
                              <button
                                type="button"
                                className="account-row-main"
                                disabled={switchingUid === acc.uid}
                                onClick={() => handleSwitchAccount(acc.uid)}
                              >
                                {acc.face ? (
                                  <img
                                    className="account-row-avatar"
                                    src={acc.face}
                                    alt=""
                                    referrerPolicy="no-referrer"
                                  />
                                ) : (
                                  <span className="account-row-fallback">
                                    {((acc.uname || "B").trim().charAt(0) || "B").toUpperCase()}
                                  </span>
                                )}
                                <div className="account-row-info">
                                  <span className="account-row-name">
                                    {acc.uname || (acc.mid ? `UID ${acc.mid}` : "B站账号")}
                                  </span>
                                  {acc.vip_label && (
                                    <span className="pill pill-vip">{acc.vip_label}</span>
                                  )}
                                  {acc.active && (
                                    <span className="account-row-active-tag">当前</span>
                                  )}
                                </div>
                              </button>
                              <ConfirmDangerButton
                                label="移除"
                                confirmLabel="确认移除"
                                onConfirm={() => handleRemoveAccount(acc.uid)}
                                className="account-row-remove"
                              />
                            </motion.div>
                          ))}
                        </AnimatePresence>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="qr-panel">
                    {hasAccounts && (
                      <div className="qr-back-row">
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => {
                            stopQrPolling();
                            setAddingAccount(false);
                          }}
                        >
                          <ArrowLeft size={13} />
                          <span>返回账号列表</span>
                        </button>
                      </div>
                    )}

                    <div className="qr-box">
                      {qrSvg ? (
                        <div
                          className="qr-svg-wrap"
                          dangerouslySetInnerHTML={{ __html: qrSvg }}
                        />
                      ) : (
                        <div className="qr-placeholder">
                          {qrLoading ? "加载中…" : "生成失败"}
                        </div>
                      )}
                    </div>

                    <div className="qr-status-row">
                      <span className={`qr-status-text ${qrTone}`}>{qrStatus}</span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => startQrLogin(addingAccount)}
                      >
                        <RefreshCw size={13} />
                        <span>刷新</span>
                      </button>
                    </div>

                    <details className="manual-cookie">
                      <summary>手动 SESSDATA</summary>
                      <div className="manual-cookie-row">
                        <input
                          type="password"
                          className="input"
                          placeholder="SESSDATA"
                          autoComplete="off"
                          value={sessdataInput}
                          onChange={(e) => setSessdataInput(e.target.value)}
                        />
                        <LoadingButton
                          loading={savingSess}
                          variant="secondary"
                          size="sm"
                          onClick={handleSaveSessdata}
                        >
                          保存
                        </LoadingButton>
                      </div>
                    </details>
                  </div>
                )}
              </div>
            ) : (
              <div className="modal-body settings-stack">
                {hasYouTube && (
                  <div className="field-group">
                    <label className="field-label" htmlFor="proxy-input">
                      代理地址
                    </label>
                    <div className="inline-row">
                      <input
                        id="proxy-input"
                        type="text"
                        className="input"
                        placeholder="http://127.0.0.1:7890"
                        autoComplete="off"
                        spellCheck={false}
                        value={proxyInput}
                        onChange={(e) => setProxyInput(e.target.value)}
                      />
                      <LoadingButton
                        loading={savingProxy}
                        variant="primary"
                        size="sm"
                        onClick={() => handleSaveProxy(proxyInput.trim())}
                      >
                        保存
                      </LoadingButton>
                    </div>
                    <div className="proxy-status-row">
                      <span className="muted-meta">
                        {settings.effective_proxy
                          ? `当前生效：${settings.effective_proxy}`
                          : "当前：直连"}
                      </span>
                      {settings.proxy && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => handleSaveProxy("")}
                        >
                          恢复自动
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {crashLog.available && (
                  <div className="field-group crash-log-group">
                    <div className="crash-log-head">
                      <span className="field-label">崩溃日志</span>
                      <div className="crash-log-actions">
                        {crashLog.log && (
                          <>
                            <CopyButton
                              text={crashLog.log}
                              label="复制日志"
                              onCopied={() => onToast("已复制崩溃日志", "success")}
                            />
                            <motion.button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              whileTap={{ scale: 0.94 }}
                              onClick={async () => {
                                await onClearCrashLog();
                                onToast("已清空日志", "info");
                              }}
                            >
                              <Trash2 size={13} />
                              <span>清空</span>
                            </motion.button>
                          </>
                        )}
                      </div>
                    </div>
                    {crashLog.log ? (
                      <pre className="crash-log-box">{crashLog.log}</pre>
                    ) : (
                      <span className="muted-meta">暂无异常记录</span>
                    )}
                  </div>
                )}
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function DisclaimerModal({
  open,
  onCloseSession,
  onClosePermanent,
}: {
  open: boolean;
  onCloseSession: () => void;
  onClosePermanent: () => void;
}) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="disclaimer-modal"
          className="modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.16, ease: BEZIER.crispExit } }}
          transition={{ duration: 0.18, ease: BEZIER.smooth }}
        >
          <motion.div
            className="modal-card disclaimer-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="disclaimer-title"
            initial={{ opacity: 0, scale: 0.94, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{
              opacity: 0,
              scale: 0.95,
              y: 6,
              transition: { duration: 0.16, ease: BEZIER.crispExit },
            }}
            transition={SPRING.modal}
          >
            <div className="modal-head">
              <h2 id="disclaimer-title" className="modal-heading">
                免责声明
              </h2>
            </div>
            <div className="modal-body disclaimer-body">
              <ul className="disclaimer-list">
                <li>
                  本工具仅供个人学习、研究与合法授权内容下载使用，请勿用于商业用途或侵犯他人版权。
                </li>
                <li>
                  使用过程中请严格遵守哔哩哔哩、YouTube 及相关平台的服务条款与法律法规。
                </li>
                <li>
                  登录凭据仅存储于本地设备，不上传至任何第三方服务器；因不当使用产生的一切责任由使用者自行承担。
                </li>
              </ul>
              <div className="disclaimer-actions">
                <motion.button
                  type="button"
                  className="btn btn-secondary"
                  whileTap={{ scale: 0.96 }}
                  onClick={onCloseSession}
                >
                  本次关闭
                </motion.button>
                <motion.button
                  type="button"
                  className="btn btn-primary"
                  whileTap={{ scale: 0.96 }}
                  onClick={onClosePermanent}
                >
                  永久关闭
                </motion.button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
