# 100% VIBECODED!!!

# AutoCompress for Discord (Vencord)

A Discord plugin that compresses a video right before attaching it if the file
does not fit Discord's upload limit. While compression runs, a progress window
shows how much is left, e.g. "37% left". At **100%**, the finished MP4 is
attached to the message automatically — just press Enter.

Works in the **Discord desktop app** (native FFmpeg) and in the **browser**
(Vencord Web + ffmpeg.wasm).

Built with the same architecture as DiscordBigPicker: `Install.bat` →
`install.ps1` → Vencord build → plugin in `src/userplugins` → Discord patch.

---

## Requirements

**Desktop version**

- Windows 10 or 11
- The regular **Discord desktop app** (not the browser)
- Internet connection
- About 5 minutes and ~200 MB for the FFmpeg download

The installer will install Node.js and Git automatically if they are missing.

**Browser version**

- Chrome, Edge, Opera or Firefox (the Vencord Web extension)
- Internet connection for the first ffmpeg.wasm download (~31 MB, cached afterwards)

See [`browser/README.md`](browser/README.md).

---

## Installation

### Desktop

**1.** Extract the `DiscordAutoCompression` folder anywhere (for example, to your Desktop).

**2.** Run **`Install.bat`**.

The installer will:

- check for and, if needed, install Node.js 22+ and Git;
- download and build Vencord;
- add the `AutoCompress` plugin to Vencord;
- download FFmpeg to `%LOCALAPPDATA%\Vencord\bin`;
- close Discord, patch it and start it again.

If Windows shows the blue "Windows protected your PC" window —
click **More info** → **Run anyway**.

After installation, open Discord → **Settings → Vencord → Plugins → AutoCompress**
and make sure the plugin is enabled (it is enabled by default).

### Browser

Prebuilt Vencord Web builds are in the `browser` folder:

- `browser/extension-chrome.zip` — Chrome / Edge / Opera
- `browser/extension-firefox.zip` — Firefox
- `browser/Vencord.user.js` — Tampermonkey / Violentmonkey

Installation steps and caveats are in [`browser/README.md`](browser/README.md).
The Chrome/Firefox extension is recommended because it removes Discord's CSP
for the ffmpeg.wasm core.

---

## Usage

1. Pick a video with the "+" button or simply drag and drop a file into the chat.
2. If the video is **larger than Discord's limit**, a window appears:

   ```
   Compressing video                    Video 1 of 1
   my_clip.mp4
   184.2 MB → 24.0 MB (Discord limit)
   [██████████░░░░░░░░░░]  52%
   48% left · Compressing…
   ```

3. Wait for **100%**. The window will show "Attaching file…", and the compressed
   `my_clip.mp4` appears in the message box as a regular attachment.
4. Press Enter to send.

If the video already fits the limit, nothing happens — it is attached as usual,
without compression.

If compression fails, the window shows the error and two buttons:
**Attach original** (in case you want to send the source file) and **Close**.

You can cancel compression with the **Cancel** button or the **Esc** key.

---

## Settings

**Discord → Settings → Vencord → Plugins → AutoCompress**

| Setting | Default | What it does |
|---|---|---|
| `fallbackLimitMB` | 20 | Limit to use if Discord does not report its own (MB) |
| `limitOverrideMB` | 0 | Force a specific limit (0 = auto; Discord's base is 20 MB) |
| `maxResolution` | 1080p | Maximum resolution of the result |
| `maxFps` | 60 | Maximum FPS of the result |
| `audioBitrate` | 96 kbps | Audio bitrate |
| `maxInputMB` | 1024 | Do not try to compress files larger than this |
| `addSuffix` | off | Add `-compressed` to the file name |
| `showSuccessToast` | on | Show a notification after compression |

Discord's new free upload limit is 20 MB. The plugin applies Discord's own
formula: the limit is at least 20 MB, and Nitro/boosted-server limits are used
when they are higher. `limitOverrideMB` is 0 by default (auto-detect); set it
only if you need to force a specific limit.

The browser version caps the input at **500 MB** and the output at **1080p**
(single-threaded WebAssembly is much slower at higher resolutions).

---

## How it works

- The plugin intercepts file selection, drag & drop, and clipboard paste.
- If a video is over the limit, the event is held and the file is sent to
  Vencord's native helper.
- The native part (Electron main process) runs **FFmpeg** on desktop.
- In the browser, the same FFmpeg command runs in a Web Worker through
  **ffmpeg.wasm**. The core is loaded from jsDelivr on first use and cached.
- FFmpeg:
  - analyzes duration, resolution, FPS and audio presence;
  - calculates the bitrate for the target size (limit minus a 4% margin);
  - encodes H.264 + AAC into MP4 with `+faststart`;
  - if the result is still too large, it lowers the bitrate and resolution and
    tries again (up to 3 attempts).
- The file is streamed to and from the native part in 8 MB chunks on desktop.
  In the browser it is written into ffmpeg.wasm's in-memory file system.
- The finished `File` is added to the message draft through Discord's own
  `addFiles` upload action, so it does not depend on the file input still being
  mounted. If that API is unavailable, the plugin falls back to the standard
  input/drop/paste event.
- Discord creates a regular attachment — with preview, spoiler and sending.
- Progress is read from `ffmpeg -progress` and shown in the window.

The source file is not modified or uploaded anywhere.

---

## Project structure

```
DiscordAutoCompression/
  Install.bat                 — starts the desktop installation
  install.ps1                 — installs Vencord, FFmpeg and the plugin
  README.md
  LICENSE
  plugins/
    autoCompression.ts        — renderer: file interception, progress window
    autoCompression.web.ts    — browser: ffmpeg.wasm backend
    autoCompression.native.ts — main: FFmpeg, temp files, progress
  browser/
    extension-chrome.zip      — prebuilt Vencord Web (Chrome/Edge/Opera)
    extension-firefox.zip     — prebuilt Vencord Web (Firefox)
    Vencord.user.js           — prebuilt userscript
    build-browser.ps1         — rebuilds the browser files
    README.md                 — browser installation
```

After installation, the files are located here:

```
%LOCALAPPDATA%\Vencord\src\userplugins\autoCompression\
%LOCALAPPDATA%\Vencord\bin\ffmpeg.exe
%LOCALAPPDATA%\Vencord\bin\ffprobe.exe
```

---

## Troubleshooting

**The window says "FFmpeg was not found"**
→ Run `Install.bat` again. FFmpeg should be at
`%LOCALAPPDATA%\Vencord\bin\ffmpeg.exe`.

**The plugin disappeared after a Discord update**
→ Run `Install.bat` again (it takes less than a minute).

**Compression takes too long**
→ This is normal for long or 4K videos: encoding runs on the CPU. You can lower
`maxResolution` to 720p and `maxFps` to 30 in the settings.

**The window does not appear, the file is attached immediately**
→ The video already fits Discord's limit. The plugin only compresses files that
do not fit.

**A video under 20 MB is still compressed**
→ Check `limitOverrideMB` in the AutoCompress settings. It is 0 (auto) by
default; Discord's base limit of 20 MB is applied automatically.

**"Could not read the video" error**
→ The format is not supported by FFmpeg or the file is corrupted. Try an MP4
(H.264) or transcode the file manually.

**Red text and "Press Enter to close"**
→ Check your internet connection and run `Install.bat` again. If that does not
help, send the error text.

**Browser: the first compression is stuck on "Loading FFmpeg"**
→ The browser is downloading the ~31 MB ffmpeg.wasm core from jsDelivr. Wait for
it to finish; it is cached for later compressions.

**Browser: CSP/network error when loading FFmpeg**
→ Discord's CSP can block jsDelivr in some userscript managers. Use the Chrome or
Firefox extension from `browser/` — the Vencord extension removes Discord's CSP.

**Browser: compression is slow**
→ This is expected: ffmpeg.wasm is single-threaded. Use the desktop version for
long or 4K videos; the web version is capped at 1080p and 500 MB input.

---

## Important

- Do not delete or move the folder `C:\Users\YOUR_NAME\AppData\Local\Vencord` —
  Discord loads the mod from it.
- Keep the `plugins` folder next to `Install.bat`: the installer takes the plugin
  sources from it.
- This is an unofficial mod. Discord usually does not ban for Vencord, but use it
  at your own risk.
- Desktop uses native FFmpeg. The browser version uses ffmpeg.wasm; it needs an
  internet connection on first use and is slower, but works without installing
  anything on the system.
- Browser builds include all Vencord plugins; AutoCompress is enabled by default.

---

## Uninstall

**Desktop**

1. Discord → Settings → **Vencord** → **Uninstall** (or run `VencordInstaller.exe`
   and click Uninstall).
2. You can delete the folder `C:\Users\YOUR_NAME\AppData\Local\Vencord`.

**Browser**

1. Open `chrome://extensions` (or `about:debugging` in Firefox).
2. Remove the Vencord/AutoCompress extension.
3. Reload Discord.
