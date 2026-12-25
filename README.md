# VideoFetcher

[English](README.en.md) | 简体中文

一个简洁的多平台视频下载工具（桌面端支持哔哩哔哩 / YouTube，Android 端支持哔哩哔哩），采用统一极简前端，支持浅色/深色主题。

> **免责声明**：本项目仅供个人学习、研究与合法授权内容下载使用，严禁用于任何商业用途、盗版传播或侵犯第三方版权及其他合法权益的行为。使用本工具时，请严格遵守哔哩哔哩、YouTube 及相关平台的服务条款与所在地法律法规。账号登录凭据仅保存在用户本地设备中，绝不上传至任何第三方服务器。因不当使用本项目产生的一切法律后果由使用者自行承担，项目作者不承担任何责任。

## 功能特性

- **视频与音频下载**：支持 DASH 流下载，视频 + 音频自动合并为 MP4，支持一键提取并转码 MP3
- **B站多分P支持**：自动解析多P视频列表，支持单选、多选、全选与批量分P下载
- **B站扫码登录**：内置官方 Web 端二维码扫码登录（支持 2026 `crossDomain` 换票流程）、登录态过期/刷新提醒，并保留手动 `SESSDATA` 入口
- **智能链接识别**：支持直接粘贴分享文案、`b23.tv` 短链、裸 BV 号及 `?p=N` 链接
- **多清晰度选择**：360P / 480P / 720P / 1080P / 1080P+ / 4K（按所登录账号权限自动解锁）
- **批量队列与重试**：支持多链接并发下载、实时速率与剩余时间推送、失败原因展示与一键重试
- **本地文件管理**：支持界面直接保存/删除本地文件、防同名覆盖，桌面端可一键打开下载目录
- **统一前端架构**：桌面端与 Android 端共用根目录 `frontend/` 单一数据源，构建 Android 时自动同步

## 下载安装

### Windows

从 [Releases](../../releases) 下载 `VideoFetcher.exe`，双击运行即可。

- 无需安装 Python 环境，单文件可执行
- 首次运行可能被 SmartScreen 拦截，点击「仍要运行」
- 下载文件保存在 exe 同级的 `downloads/` 目录

### Android

从 [Releases](../../releases) 下载对应架构的 APK：

| 文件 | 适用设备 |
|------|---------|
| `VideoFetcher-arm64-v8a.apk` | 64 位机型（推荐，绝大多数现代手机） |
| `VideoFetcher-armeabi-v7a.apk` | 32 位机型（老旧设备兼容） |

> Android 端专注哔哩哔哩下载；YouTube 下载在桌面端提供。

安装时需开启「允许未知来源应用」。下载文件保存在：

```
/storage/emulated/0/Download/VideoFetcher/
```

若系统未授予公共目录写入权限，会自动回退到应用私有目录 `Android/data/com.bilidown.app/files/Movies/BiliDownloads/`。

## 登录 B站账号（解锁高清与权益画质）

点击右上角「登录」，使用哔哩哔哩手机 App 扫描二维码即可登录（也支持折叠展开手动粘贴 `SESSDATA`）：

| 账号状态 | 可用权限 |
|---------|---------|
| 未登录 | 360P / 480P |
| 普通账号 | 720P / 1080P |
| 大会员 / 已充电 | 1080P+ / 1080P 60帧 / 4K 及当前账号已获授权的充电专属 UGC 视频 |

> 凭据仅保存在本地（桌面端 `bili_config.json`，Android 端 `SharedPreferences`），有效期通常约 180 天，临近过期时界面会自动提示重新扫码。

## 从源码构建

### 环境要求

- **后端**：Python 3.10+
- **前端**：无需构建，纯静态 HTML / CSS / JS
- **Windows 打包**：PyInstaller + 完整版 ffmpeg（含 `libmp3lame`）
- **Android 打包**：JDK 17+、Android SDK、Gradle 8.5

### 桌面端开发运行

```bash
# 安装依赖
pip install -r backend/requirements.txt

# 准备完整版 ffmpeg（含 libmp3lame 编码器）
# 放到 ffmpeg/ffmpeg.exe，加入 PATH，或设置环境变量 FFMPEG_PATH

# 启动服务
python run.py
# 浏览器访问 http://127.0.0.1:8000
```

### Windows 打包

```bash
# 确保 ffmpeg/ffmpeg.exe 已就位
build_exe.bat
# 产物：dist/VideoFetcher.exe
```

### Android 打包

```bash
cd android
# 可选：若未设置 ANDROID_HOME，配置 local.properties 指向 Android SDK
./gradlew assembleRelease   # Linux / macOS
gradlew.bat assembleRelease # Windows
# 产物：app/build/outputs/apk/release/app-{abi}-release.apk
```

构建说明：
- Gradle `preBuild` 会自动执行 `syncFrontend`，将根目录 `frontend/` 同步至 `android/app/src/main/assets/frontend/`
- 按 ABI 拆分生成 `arm64-v8a` 与 `armeabi-v7a` 包，开启 R8 压缩混淆
- `ffmpeg-kit` 必须使用 `full-gpl` 变体以包含 `libmp3lame`

## 项目结构

```
.
├── backend/                # Python FastAPI 后端（桌面端）
│   ├── config.py           # 路径与 ffmpeg 查找配置
│   ├── main.py             # 应用入口与 lifespan
│   ├── api/                # REST & SSE API 路由与模型
│   └── services/           # 解析、下载、B站扫码认证、合并、历史与任务队列
├── frontend/               # 桌面端与 Android 端共用的唯一前端源码
│   ├── index.html
│   ├── css/style.css
│   └── js/
│       ├── qrcode.js       # 离线零依赖 QR SVG 生成器
│       ├── api.js          # API 封装 + SSE 订阅
│       ├── ui.js           # 极简 UI 渲染
│       └── app.js          # 主逻辑与状态编排
├── android/                # Android 原生容器（WebView + Ktor + OkHttp + ffmpeg-kit）
├── build_exe.spec          # PyInstaller 打包配置
├── build_exe.bat           # Windows 打包脚本
└── run.py                  # Python 启动入口
```

## 许可证

[MIT License](LICENSE)

## 免责声明

1. **合法用途**：本项目及编译产物（包括 Windows 可执行程序与 Android APK）仅限用于个人学习、技术研究及下载您拥有合法访问与下载权限的内容。
2. **遵守条款**：使用本工具前，请确保您的行为符合哔哩哔哩、YouTube 等内容平台的服务条款以及您所在国家/地区的著作权与网络法律法规，严禁将下载内容用于商业用途、二次分发或任何侵权行为。
3. **本地隐私**：B站登录 Cookie（如 `SESSDATA`）与代理设置仅保存在用户本机，项目不收集、不上传任何用户隐私或账号信息。
4. **责任自负**：项目作者不对因使用或滥用本工具所导致的账号风控、封禁、版权纠纷或任何直接/间接损失承担责任；使用本软件即视为您已阅读并同意本免责声明。
