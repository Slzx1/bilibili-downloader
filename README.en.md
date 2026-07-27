# VideoFetcher

English | [简体中文](README.md)

A lightweight multi-platform video downloader (supports Bilibili / YouTube), available for both Windows desktop and Android.

## Features

- **Video Download**: DASH stream download with automatic video+audio merging to MP4
- **Audio Extraction**: One-click audio download and transcoding to MP3
- **Multiple Resolutions**: 360P / 480P / 720P / 1080P / 1080P+ / 4K
- **HD Unlock**: Configure SESSDATA cookie to unlock logged-in resolutions (720P+)
- **Batch Download**: Multi-link batch tasks with real-time progress push
- **Real-time Progress**: Download progress pushed via SSE (Server-Sent Events)
- **Lightweight**: Windows build 48MB, Android build 29MB

## Download & Install

### Windows

Download `VideoFetcher.exe` from [Releases](../../releases) and double-click to run.

- No Python environment needed, single-file executable
- On first launch SmartScreen may block it, click "Run anyway"
- Downloaded files are saved in `downloads/` next to the exe

### Android

Download the APK for your device architecture from [Releases](../../releases):

| File | Target Devices |
|------|---------|
| `VideoFetcher-arm64-v8a.apk` | 64-bit (recommended, most modern phones) |
| `VideoFetcher-armeabi-v7a.apk` | 32-bit (legacy device compatibility) |

> Android supports Bilibili only; YouTube download is available on Windows only.

Enable "Install unknown apps" in settings. Downloaded files are saved at:

```
/storage/emulated/0/Download/VideoFetcher/
```

If storage permission is denied, falls back to app private directory `Android/data/com.bilidown.app/files/Movies/BiliDownloads/`.

## HD Download Configuration (Optional)

Bilibili 720P and above require login state. Configuration steps:

1. Log in to [bilibili.com](https://www.bilibili.com) in your browser
2. Press F12 to open DevTools → Application → Cookies → `www.bilibili.com`
3. Find the `SESSDATA` field and copy its value
4. Paste and save it in the app's "Bilibili Login Settings"

| Account Type | Available Resolutions |
|---------|-----------|
| Not configured | 360P / 480P |
| Regular account | 720P / 1080P |
| Premium account | 1080P+ / 4K |

## Build from Source

### Requirements

- **Backend**: Python 3.10+
- **Frontend**: No build step, pure static HTML/CSS/JS
- **Windows packaging**: PyInstaller + full ffmpeg build (with libmp3lame)
- **Android packaging**: JDK 17+, Android SDK Build-Tools 36.1.0, Gradle 8.5

### Backend Dev Run

```bash
# Install dependencies
pip install -r backend/requirements.txt

# Prepare ffmpeg (with libmp3lame encoder)
# Download from: https://www.gyan.dev/ffmpeg/builds/  (release-essentials or release-full)
# Place at ffmpeg/ffmpeg.exe, or set FFMPEG_PATH env variable

# Start service
python run.py
# Visit http://127.0.0.1:8000 in browser
```

### Windows Packaging

```bash
# Ensure ffmpeg/ffmpeg.exe is in place
# Run packaging script
build_exe.bat
# Output: dist/VideoFetcher.exe
```

### Android Packaging

```bash
cd android
# Configure local.properties to point to your Android SDK path
echo "sdk.dir=C\:\\Users\\<you>\\AppData\\Local\\Android\\Sdk" > local.properties

# Windows
gradlew.bat assembleRelease
# Output: app/build/outputs/apk/release/app-{abi}-release.apk
```

Build notes:
- Uses debug signing (configure keystore yourself for release signing)
- Split by ABI, generates arm64-v8a and armeabi-v7a packages
- R8 code obfuscation and shrinking enabled
- ffmpeg-kit uses `full-gpl` variant (min-gpl/https-gpl maven packages lack libmp3lame)

## Tech Stack

### Windows

| Layer | Technology |
|----|------|
| Backend | Python + FastAPI + Uvicorn |
| Frontend | HTML + CSS + vanilla JavaScript |
| Download | httpx streaming download + resume |
| Transcoding | ffmpeg (subprocess) |
| Packaging | PyInstaller single-file |

### Android

| Layer | Technology |
|----|------|
| Container | WebView loading local frontend |
| Server | Ktor local HTTP service (127.0.0.1 dynamic port) |
| Download | OkHttp streaming download + Range resume |
| Transcoding | ffmpeg-kit full-gpl (with libmp3lame) |
| Concurrency | Kotlin Coroutines + Semaphore(4) |
| Push | SSE (Kotlin Channels + Flow) |
| Persistence | SharedPreferences |

## Project Structure

```
.
├── backend/                # Python FastAPI backend
│   ├── config.py           # Config (paths, ffmpeg lookup)
│   ├── main.py             # App entry
│   ├── api/                # API layer
│   │   ├── routes.py       # API routes
│   │   └── schemas.py      # Data models
│   └── services/           # Business services
│       ├── bilibili_provider.py  # Bilibili parse+download
│       ├── youtube_provider.py   # YouTube parse+download (yt-dlp)
│       ├── _filename_utils.py    # Filename sanitization util
│       ├── downloader.py         # Download dispatch (by platform)
│       ├── parser.py             # Parse dispatch (by platform)
│       ├── merger.py             # ffmpeg merge/transcode
│       ├── bili_config.py        # SESSDATA persistence
│       ├── history.py            # Download history
│       └── task_manager.py       # Task scheduling + SSE
├── frontend/               # Frontend static assets
│   ├── index.html
│   ├── css/style.css
│   └── js/
│       ├── api.js          # API wrapper + SSE subscription
│       ├── ui.js           # UI rendering
│       └── app.js          # Main logic
├── android/                # Android native app (Bilibili only)
│   └── app/src/main/
│       ├── java/com/bilidown/app/   # Kotlin source
│       ├── assets/frontend/         # Frontend assets (synced with frontend/)
│       └── res/                     # Icon resources
├── ffmpeg/                 # ffmpeg binary (self-provided, not in repo)
├── build_exe.spec          # PyInstaller spec
├── build_exe.bat           # Windows packaging script
├── install.bat             # Dependency install script
├── run.bat                 # Dev launch script
└── run.py                  # Python entry
```

## Development Notes

- **Frontend Sync**: After modifying `frontend/`, manually sync to `android/app/src/main/assets/frontend/` (required for Android packaging)
- **ffmpeg Requirement**: Must use a full build with `libmp3lame` encoder, otherwise MP3 transcoding will fail. Recommend [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) release-essentials
- **ffmpeg-kit Variant**: Android must use `full-gpl`, not `min-gpl` or `https-gpl` (maven packages lack libmp3lame)

## License

[MIT License](LICENSE)

## Disclaimer

This project is for personal learning and legal content downloading only. Please comply with Bilibili's terms of service. Users bear legal responsibility for any misuse.
