# 100% VIBECODED!!!

# AutoCompress for Discord (Vencord)

A Discord plugin that compresses a video right before attaching it if the file
does not fit Discord's upload limit. While compression runs, a progress window
shows how much is left, e.g. "37% left". At **100%**, the finished MP4 is
attached to the message automatically — just press Enter.

Built with the same architecture as DiscordBigPicker: `Install.bat` →
`install.ps1` → Vencord build → plugin in `src/userplugins` → Discord patch.

---

## Requirements

- Windows 10 or 11
- The regular **Discord desktop app** (not the browser)
- Internet connection
- About 5 minutes and ~200 MB for the FFmpeg download

The installer will install Node.js and Git automatically if they are missing.

---

## Installation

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
| `limitOverrideMB` | 20 | Upload limit in MB (0 = detect automatically; use 0 with Nitro/boosts) |
| `maxResolution` | 1080p | Maximum resolution of the result |
| `maxFps` | 60 | Maximum FPS of the result |
| `audioBitrate` | 96 kbps | Audio bitrate |
| `maxInputMB` | 1024 | Do not try to compress files larger than this |
| `addSuffix` | off | Add `-compressed` to the file name |
| `showSuccessToast` | on | Show a notification after compression |

Discord's new free upload limit is 20 MB. The plugin uses 20 MB by default.
Set `limitOverrideMB` to 0 to detect the limit automatically (useful with
Nitro or boosted servers, where the limit is higher), or set it to a specific
number if needed. The user, channel and server (boost) limits are taken into
account when auto-detection is enabled.

---

## How it works

- The plugin intercepts file selection, drag & drop, and clipboard paste.
- If a video is over the limit, the event is held and the file is sent to
  Vencord's native helper.
- The native part (Electron main process) runs **FFmpeg**:
  - analyzes duration, resolution, FPS and audio presence;
  - calculates the bitrate for the target size (limit minus a 4% margin);
  - encodes H.264 + AAC into MP4 with `+faststart`;
  - if the result is still too large, it lowers the bitrate and resolution and
    tries again (up to 3 attempts).
- The file is streamed to and from the native part in 8 MB chunks, so large
  videos do not require one huge IPC message.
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
  Install.bat                 — starts the installation
  install.ps1                 — installs Vencord, FFmpeg and the plugin
  README.md
  LICENSE
  plugins/
    autoCompression.ts        — renderer: file interception, progress window
    autoCompression.native.ts — main: FFmpeg, temp files, progress
```

After installation, the files are located here:

```
%LOCALAPPDATA%\Vencord\src\userplugins\autoCompression.desktop\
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
→ Check `limitOverrideMB` in the AutoCompress settings. It is 20 MB by default;
set it to 0 to use auto-detection.

**"Could not read the video" error**
→ The format is not supported by FFmpeg or the file is corrupted. Try an MP4
(H.264) or transcode the file manually.

**Red text and "Press Enter to close"**
→ Check your internet connection and run `Install.bat` again. If that does not
help, send the error text.

---

## Important

- Do not delete or move the folder `C:\Users\YOUR_NAME\AppData\Local\Vencord` —
  Discord loads the mod from it.
- Keep the `plugins` folder next to `Install.bat`: the installer takes the plugin
  sources from it.
- This is an unofficial mod. Discord usually does not ban for Vencord, but use it
  at your own risk.
- Desktop-only: compression is done by FFmpeg through Vencord's native part. It
  does not work in the browser (Vencord Web).

---

## Uninstall

1. Discord → Settings → **Vencord** → **Uninstall** (or run `VencordInstaller.exe`
   and click Uninstall).
2. You can delete the folder `C:\Users\YOUR_NAME\AppData\Local\Vencord`.
