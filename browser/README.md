# AutoCompress for Discord Web

Prebuilt Vencord Web builds with the **AutoCompress** plugin included:

- `extension-chrome.zip` — Chrome / Edge / Opera
- `extension-firefox.zip` — Firefox
- `Vencord.user.js` — Tampermonkey / Violentmonkey

The browser version uses **ffmpeg.wasm** (loaded from jsDelivr on first use).
The desktop version continues to use native FFmpeg and is much faster.

## Chrome / Edge

1. Unzip `extension-chrome.zip`.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the unzipped folder (the one with `manifest.json`).
5. Open https://discord.com/app and reload the tab.
6. Discord → **Settings → Vencord → Plugins → AutoCompress** — it is enabled by default.

## Firefox

1. Unzip `extension-firefox.zip`.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on** and select `manifest.json` from the unzipped folder.
   This is temporary and disappears after a browser restart. A permanent install requires a signed add-on.
4. Open https://discord.com/app and reload the tab.

## Userscript

Install Tampermonkey or Violentmonkey, add `Vencord.user.js`, then open https://discord.com/app.

Discord's CSP may block the ffmpeg.wasm core on some userscript managers. If the first
compression fails with a CSP/network error, use the Chrome or Firefox extension instead —
the Vencord extension removes Discord's CSP for discord.com.

## How the web version works

- The plugin intercepts file selection, drag & drop, and paste, just like the desktop version.
- If the video is over Discord's upload limit, the browser loads FFmpeg (about 31 MB on
  first use, cached afterwards) and compresses the video locally in a Web Worker.
- The progress window shows the percentage; at 100% the compressed MP4 is attached.
- The video never leaves your browser for compression. Only the final upload goes to Discord.

## Web limitations

- **First use downloads ~31 MB** (ffmpeg.wasm core) from jsDelivr. An internet connection is required.
- Single-threaded WebAssembly: slower than native FFmpeg. A 20-second 1080p clip takes
  around 10–15 seconds; long/4K videos can take minutes.
- Web input is capped at **500 MB** and output at **1080p**. For large/4K files use the
  desktop version.
- The browser tab must stay open while compression runs.

## Rebuilding

After changing the plugin:

1. Run `Install.bat` or copy the updated `plugins/*` into
   `%LOCALAPPDATA%\Vencord\src\userplugins\autoCompression\`.
2. Run `browser\build-browser.ps1`.
3. The updated `extension-chrome.zip`, `extension-firefox.zip` and `Vencord.user.js`
   appear in this folder.
