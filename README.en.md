# VideoFetcher

English | [简体中文](README.md)

A clean, lightweight multi-platform video downloader (Desktop supports Bilibili & YouTube; Android supports Bilibili) powered by a unified minimalist web UI with light and dark themes.

> **Disclaimer**: This project is strictly intended for personal study, technical research, and downloading lawfully authorized content. Commercial use, piracy, unauthorized redistribution, or any infringement of third-party copyrights or platform terms of service is strictly prohibited. Account credentials are stored locally on the user's device only and are never uploaded to any third-party server. Users assume full legal responsibility for any misuse.

## Features

- **Video & Audio Download**: DASH stream download with automatic MP4 muxing and one-click MP3 extraction
- **Bilibili Multi-Part (分P) Support**: Automatically lists all video parts with single, multi-select, and select-all batch download
- **Bilibili QR Code Login**: Official Web QR code login (compatible with the 2026 `crossDomain` ticket exchange flow), expiration/refresh detection, plus optional manual `SESSDATA` fallback
- **Smart Link Extraction**: Supports pasted share text, `b23.tv` short links, bare BV IDs, and `?p=N` links
- **Multi-Resolution**: 360P / 480P / 720P / 1080P / 1080P+ / 4K (unlocked according to your logged-in account permissions)
- **Batch Queue & Retry**: Concurrent downloads, real-time speed/ETA via SSE, error display, and one-click task retry
- **Local File Management**: Direct browser save/delete, automatic non-overwriting filenames, and desktop open-folder shortcut
- **Unified Frontend**: Single `frontend/` source shared by Desktop and Android (automatically synced by Gradle on build)

## Download & Install

### Windows

Download `VideoFetcher.exe` from [Releases](../../releases) and double-click to run.

- No Python installation required (single-file executable)
- Click "Run anyway" if prompted by Windows SmartScreen on first launch
- Files are saved in `downloads/` next to the executable

### Android

Download the APK matching your device architecture from [Releases](../../releases):

| File | Target Devices |
|------|---------|
| `VideoFetcher-arm64-v8a.apk` | 64-bit devices (recommended for most modern phones) |
| `VideoFetcher-armeabi-v7a.apk` | 32-bit devices (legacy compatibility) |

> Android focuses on Bilibili downloads; YouTube downloads are available on Desktop.

Enable "Install unknown apps" if prompted. Downloads are saved to:

```
/storage/emulated/0/Download/VideoFetcher/
```

If public storage permission is unavailable, downloads fall back to `Android/data/com.bilidown.app/files/Movies/BiliDownloads/`.

## Bilibili Account Login (Optional)

Click **Login** in the top-right corner and scan the QR code using the official Bilibili mobile app (manual `SESSDATA` input is also available under the collapsed fallback):

| Account Status | Available Quality / Access |
|---------|-----------|
| Not logged in | 360P / 480P |
| Regular account | 720P / 1080P |
| VIP / Charged | 1080P+ / 1080P 60fps / 4K and UGC charging-exclusive videos authorized for your account |

> Credentials are stored locally only (`bili_config.json` on Desktop, `SharedPreferences` on Android).

## Build from Source

### Requirements

- **Backend**: Python 3.10+
- **Frontend**: Zero build step (vanilla HTML / CSS / JS)
- **Windows packaging**: PyInstaller + full ffmpeg build (with `libmp3lame`)
- **Android packaging**: JDK 17+, Android SDK, Gradle 8.5

### Desktop Dev Run

```bash
pip install -r backend/requirements.txt
python run.py
# Open http://127.0.0.1:8000
```

### Android Build

```bash
cd android
./gradlew assembleRelease   # Linux / macOS
gradlew.bat assembleRelease # Windows
# Output: app/build/outputs/apk/release/app-{abi}-release.apk
```

Build notes:
- Gradle `preBuild` runs `syncFrontend` automatically to mirror root `frontend/` into `android/app/src/main/assets/frontend/`
- Split by ABI (`arm64-v8a` & `armeabi-v7a`) with R8 minification enabled
- Uses `ffmpeg-kit-full-gpl` for `libmp3lame` MP3 transcoding support

## License

[MIT License](LICENSE)

## Disclaimer

1. **Lawful Use Only**: This software and its compiled binaries (Windows executable and Android APKs) are provided solely for personal study, technical research, and downloading content you have legal permission to access and save.
2. **Compliance**: You must comply with the Terms of Service of Bilibili, YouTube, and all applicable copyright and local laws. Commercial use, redistribution, or copyright infringement is strictly prohibited.
3. **Local Privacy**: Login cookies (`SESSDATA`, etc.) and proxy preferences are stored exclusively on your local device. This project does not collect or transmit any personal data or credentials to third-party servers.
4. **No Liability**: The author assumes no responsibility for account restrictions, bans, copyright disputes, or any direct or indirect damages resulting from the use or misuse of this tool. By using this software, you acknowledge and agree to this disclaimer.
