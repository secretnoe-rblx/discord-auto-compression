/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The FFmpeg web worker bootstrap is adapted from Equicord's ClipUpload /
 * FileUpload plugins (GPL-3.0-or-later).
 */

const CORE_BASE = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm";
const WORKER_SOURCE = "/// <reference no-default-lib=\"true\" />\n/// <reference lib=\"esnext\" />\n/// <reference lib=\"webworker\" />\nconst MIME_TYPE_JAVASCRIPT = \"text/javascript\";\nconst MIME_TYPE_WASM = \"application/wasm\";\nconst CORE_VERSION = \"0.12.6\";\nconst CORE_URL = `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${CORE_VERSION}/dist/umd/ffmpeg-core.js`;\nvar FFMessageType;\n(function(FFMessageType) {\n  FFMessageType[\"LOAD\"] = \"LOAD\";\n  FFMessageType[\"EXEC\"] = \"EXEC\";\n  FFMessageType[\"WRITE_FILE\"] = \"WRITE_FILE\";\n  FFMessageType[\"READ_FILE\"] = \"READ_FILE\";\n  FFMessageType[\"DELETE_FILE\"] = \"DELETE_FILE\";\n  FFMessageType[\"RENAME\"] = \"RENAME\";\n  FFMessageType[\"CREATE_DIR\"] = \"CREATE_DIR\";\n  FFMessageType[\"LIST_DIR\"] = \"LIST_DIR\";\n  FFMessageType[\"DELETE_DIR\"] = \"DELETE_DIR\";\n  FFMessageType[\"ERROR\"] = \"ERROR\";\n  FFMessageType[\"DOWNLOAD\"] = \"DOWNLOAD\";\n  FFMessageType[\"PROGRESS\"] = \"PROGRESS\";\n  FFMessageType[\"LOG\"] = \"LOG\";\n  FFMessageType[\"MOUNT\"] = \"MOUNT\";\n  FFMessageType[\"UNMOUNT\"] = \"UNMOUNT\";\n})(FFMessageType || (FFMessageType = {}));\n\n\nconst ERROR_UNKNOWN_MESSAGE_TYPE = new Error(\"unknown message type\");\nconst ERROR_NOT_LOADED = new Error(\"ffmpeg is not loaded, call `await ffmpeg.load()` first\");\nconst ERROR_TERMINATED = new Error(\"called FFmpeg.terminate()\");\nconst ERROR_IMPORT_FAILURE = new Error(\"failed to import ffmpeg-core.js\");\n\nlet ffmpeg;\nconst load = async ({ coreURL: _coreURL, wasmURL: _wasmURL, workerURL: _workerURL, }) => {\n  const first = !ffmpeg;\n  try {\n    if (!_coreURL)\n      _coreURL = CORE_URL;\n    importScripts(_coreURL);\n  }\n  catch {\n    if (!_coreURL)\n      _coreURL = CORE_URL.replace('/umd/', '/esm/');\n    self.createFFmpegCore = (await import(\n        /* webpackIgnore: true */ /* @vite-ignore */ _coreURL)).default;\n    if (!self.createFFmpegCore) {\n      throw ERROR_IMPORT_FAILURE;\n    }\n  }\n  const coreURL = _coreURL;\n  const wasmURL = _wasmURL ? _wasmURL : _coreURL.replace(/.js$/g, \".wasm\");\n  const workerURL = _workerURL\n    ? _workerURL\n    : _coreURL.replace(/.js$/g, \".worker.js\");\n  ffmpeg = await self.createFFmpegCore({\n    mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL, workerURL }))}`,\n  });\n  ffmpeg.setLogger((data) => self.postMessage({ type: FFMessageType.LOG, data }));\n  ffmpeg.setProgress((data) => self.postMessage({\n    type: FFMessageType.PROGRESS,\n    data,\n  }));\n  return first;\n};\nconst exec = ({ args, timeout = -1 }) => {\n  ffmpeg.setTimeout(timeout);\n  ffmpeg.exec(...args);\n  const ret = ffmpeg.ret;\n  ffmpeg.reset();\n  return ret;\n};\nconst writeFile = ({ path, data }) => {\n  ffmpeg.FS.writeFile(path, data);\n  return true;\n};\nconst readFile = ({ path, encoding }) => ffmpeg.FS.readFile(path, { encoding });\nconst deleteFile = ({ path }) => {\n  ffmpeg.FS.unlink(path);\n  return true;\n};\nconst rename = ({ oldPath, newPath }) => {\n  ffmpeg.FS.rename(oldPath, newPath);\n  return true;\n};\nconst createDir = ({ path }) => {\n  ffmpeg.FS.mkdir(path);\n  return true;\n};\nconst listDir = ({ path }) => {\n  const names = ffmpeg.FS.readdir(path);\n  const nodes = [];\n  for (const name of names) {\n    const stat = ffmpeg.FS.stat(`${path}/${name}`);\n    const isDir = ffmpeg.FS.isDir(stat.mode);\n    nodes.push({ name, isDir });\n  }\n  return nodes;\n};\nconst deleteDir = ({ path }) => {\n  ffmpeg.FS.rmdir(path);\n  return true;\n};\nconst mount = ({ fsType, options, mountPoint }) => {\n  const str = fsType;\n  const fs = ffmpeg.FS.filesystems[str];\n  if (!fs)\n    return false;\n  ffmpeg.FS.mount(fs, options, mountPoint);\n  return true;\n};\nconst unmount = ({ mountPoint }) => {\n  ffmpeg.FS.unmount(mountPoint);\n  return true;\n};\nself.onmessage = async ({ data: { id, type, data: _data }, }) => {\n  const trans = [];\n  let data;\n  try {\n    if (type !== FFMessageType.LOAD && !ffmpeg)\n      throw ERROR_NOT_LOADED;\n    switch (type) {\n      case FFMessageType.LOAD:\n        data = await load(_data);\n        break;\n      case FFMessageType.EXEC:\n        data = exec(_data);\n        break;\n      case FFMessageType.WRITE_FILE:\n        data = writeFile(_data);\n        break;\n      case FFMessageType.READ_FILE:\n        data = readFile(_data);\n        break;\n      case FFMessageType.DELETE_FILE:\n        data = deleteFile(_data);\n        break;\n      case FFMessageType.RENAME:\n        data = rename(_data);\n        break;\n      case FFMessageType.CREATE_DIR:\n        data = createDir(_data);\n        break;\n      case FFMessageType.LIST_DIR:\n        data = listDir(_data);\n        break;\n      case FFMessageType.DELETE_DIR:\n        data = deleteDir(_data);\n        break;\n      case FFMessageType.MOUNT:\n        data = mount(_data);\n        break;\n      case FFMessageType.UNMOUNT:\n        data = unmount(_data);\n        break;\n      default:\n        throw ERROR_UNKNOWN_MESSAGE_TYPE;\n    }\n  }\n  catch (e) {\n    self.postMessage({\n      id,\n      type: FFMessageType.ERROR,\n      data: e.toString(),\n    });\n    return;\n  }\n  if (data instanceof Uint8Array) {\n    trans.push(data.buffer);\n  }\n  self.postMessage({ id, type, data }, trans);\n};\n\n";
const MB = 1024 * 1024;
const WEB_MAX_INPUT_BYTES = 500 * MB;

export interface WebCompressionOptions {
    targetBytes: number;
    maxLongSide: number;
    maxFps: number;
    audioKbps: number;
    outputName: string;
}

export interface WebCompressionLabels {
    loading: string;
    reading: string;
    analyzing: string;
    compressing: string;
    checking: string;
    retrying(attempt: number, total: number): string;
}

export type WebProgress = (percent: number, status: string) => void;

interface PendingRequest {
    resolve(value: any): void;
    reject(error: any): void;
}

interface VideoInfo {
    durationSec: number;
    width: number;
    height: number;
    fps: number;
    hasAudio: boolean;
}

class FFmpegClient {
    private worker: Worker | null = null;
    private workerUrl: string | null = null;
    private nextId = 1;
    private pending = new Map<number, PendingRequest>();
    private logListeners = new Set<(line: string) => void>();
    private progressListeners = new Set<(progress: number) => void>();
    loaded = false;

    async load(labels: WebCompressionLabels, onProgress: WebProgress) {
        if (this.worker) return;

        onProgress(2, labels.loading);

        const workerUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
        this.workerUrl = workerUrl;

        const worker = new Worker(workerUrl, { type: "module" });
        this.worker = worker;
        worker.onmessage = event => this.handleMessage(event.data);
        worker.onerror = event => {
            this.rejectAll(new Error(event.message || "FFmpeg worker failed"));
            this.terminate();
        };

        await this.send("LOAD", {
            coreURL: `${CORE_BASE}/ffmpeg-core.js`,
            wasmURL: `${CORE_BASE}/ffmpeg-core.wasm`
        });

        this.loaded = true;
    }

    private handleMessage(data: any) {
        const { id, type } = data;
        if (!type) return;

        if (type === "LOG") {
            const line = typeof data.data === "string" ? data.data : data.data?.message;
            if (line) this.logListeners.forEach(listener => listener(line));
            return;
        }

        if (type === "PROGRESS") {
            const progress = Number(data.data?.progress ?? 0);
            this.progressListeners.forEach(listener => listener(progress));
            return;
        }

        const request = this.pending.get(id);
        if (!request) return;
        this.pending.delete(id);

        if (type === "ERROR") request.reject(new Error(typeof data.data === "string" ? data.data : String(data.data)));
        else request.resolve(data.data);
    }

    private send(type: string, data: any, transfer: Transferable[] = []) {
        if (!this.worker) return Promise.reject(new Error("FFmpeg is not loaded"));

        const id = this.nextId++;
        return new Promise<any>((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            try {
                this.worker!.postMessage({ id, type, data }, transfer);
            } catch (error) {
                this.pending.delete(id);
                reject(error);
            }
        });
    }

    exec(args: string[]) {
        return this.send("EXEC", { args, timeout: -1 }) as Promise<number>;
    }

    writeFile(path: string, data: Uint8Array) {
        return this.send("WRITE_FILE", { path, data }, [data.buffer as ArrayBuffer]) as Promise<boolean>;
    }

    readFile(path: string) {
        return this.send("READ_FILE", { path }) as Promise<Uint8Array>;
    }

    deleteFile(path: string) {
        return this.send("DELETE_FILE", { path }) as Promise<boolean>;
    }

    onLog(listener: (line: string) => void) {
        this.logListeners.add(listener);
    }

    offLog(listener: (line: string) => void) {
        this.logListeners.delete(listener);
    }

    onProgress(listener: (progress: number) => void) {
        this.progressListeners.add(listener);
    }

    offProgress(listener: (progress: number) => void) {
        this.progressListeners.delete(listener);
    }

    private rejectAll(error: Error) {
        for (const request of this.pending.values()) request.reject(error);
        this.pending.clear();
    }

    terminate() {
        this.rejectAll(new Error("FFmpeg terminated"));
        this.worker?.terminate();
        this.worker = null;
        this.loaded = false;
        if (this.workerUrl) URL.revokeObjectURL(this.workerUrl);
        this.workerUrl = null;
    }
}

let sharedClient: FFmpegClient | null = null;
let loadingPromise: Promise<FFmpegClient> | null = null;

async function getClient(labels: WebCompressionLabels, onProgress: WebProgress, signal: AbortSignal) {
    if (sharedClient?.loaded) return sharedClient;

    if (!loadingPromise) {
        onProgress(2, labels.loading);
        const client = new FFmpegClient();
        loadingPromise = client
            .load(labels, onProgress)
            .then(() => {
                sharedClient = client;
                return client;
            })
            .catch(error => {
                client.terminate();
                throw error;
            })
            .finally(() => {
                loadingPromise = null;
            });
    }

    const client = await loadingPromise;

    if (signal.aborted) {
        client.terminate();
        if (sharedClient === client) sharedClient = null;
        throw new DOMException("Cancelled", "AbortError");
    }

    return client;
}

function parseFps(value?: string) {
    if (!value) return 0;
    const [num, den] = value.split("/").map(Number);
    if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return 0;
    return num / den;
}

function parseProbe(text: string): VideoInfo | null {
    const durationMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
    if (!durationMatch) return null;

    const durationSec = Number(durationMatch[1]) * 3600
        + Number(durationMatch[2]) * 60
        + Number(durationMatch[3]);

    const sizeMatch = /Video:.*?(\d{2,5})x(\d{2,5})/.exec(text);
    let width = sizeMatch ? Number(sizeMatch[1]) : 0;
    let height = sizeMatch ? Number(sizeMatch[2]) : 0;

    const fpsMatch = /([\d.]+)\s+fps/.exec(text);
    const fps = fpsMatch ? Number(fpsMatch[1]) : 0;

    const rotationMatch = /rotate\s*:\s*(-?\d+)/.exec(text)
        ?? /rotation of (-?\d+(?:\.\d+)?) degrees/.exec(text);
    const rotation = rotationMatch ? Number(rotationMatch[1]) : 0;
    if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];

    return {
        durationSec,
        width,
        height,
        fps,
        hasAudio: /Stream #\S+.*Audio:/.test(text)
    };
}

const BITRATE_LADDER: Array<[number, number]> = [
    [12_000_000, 3840],
    [7_000_000, 2560],
    [3_500_000, 1920],
    [1_600_000, 1280],
    [800_000, 854],
    [0, 640]
];

function ladderLongSide(bitrateBps: number) {
    for (const [minBitrate, side] of BITRATE_LADDER) {
        if (bitrateBps >= minBitrate) return side;
    }
    return 640;
}

function chooseOutputSize(info: VideoInfo, videoKbps: number, maxLongSide: number) {
    if (!info.width || !info.height) return null;

    const sourceLong = Math.max(info.width, info.height);
    const ladder = ladderLongSide(videoKbps * 1000);
    const cap = maxLongSide > 0 ? Math.min(maxLongSide, ladder) : ladder;
    const targetLong = Math.min(sourceLong, cap);

    if (targetLong >= sourceLong) return null;

    const ratio = targetLong / sourceLong;
    return {
        width: Math.max(2, Math.round(info.width * ratio / 2) * 2),
        height: Math.max(2, Math.round(info.height * ratio / 2) * 2)
    };
}

function chooseFps(info: VideoInfo, videoKbps: number, maxFps: number) {
    if (!info.fps) return 0;

    let cap = info.fps;
    if (maxFps > 0) cap = Math.min(cap, maxFps);
    if (videoKbps < 1_500) cap = Math.min(cap, 30);

    if (cap >= info.fps - 0.01) return 0;
    return Math.max(15, Math.round(cap));
}

function buildArgs(
    inputName: string,
    outputName: string,
    info: VideoInfo,
    videoKbps: number,
    audioKbps: number,
    maxLongSide: number,
    maxFps: number
) {
    const scale = chooseOutputSize(info, videoKbps, maxLongSide);
    const fps = chooseFps(info, videoKbps, maxFps);

    const args = [
        "-y",
        "-hide_banner",
        "-loglevel", "error",
        "-i", inputName,
        "-map", "0:v:0",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-pix_fmt", "yuv420p",
        "-b:v", `${videoKbps}k`,
        "-maxrate", `${Math.round(videoKbps * 1.35)}k`,
        "-bufsize", `${Math.round(videoKbps * 2)}k`,
        "-max_muxing_queue_size", "2048"
    ];

    if (scale) args.push("-vf", `scale=${scale.width}:${scale.height}:flags=fast_bilinear`);
    if (fps) args.push("-r", String(fps));

    if (info.hasAudio) {
        args.push(
            "-map", "0:a:0?",
            "-c:a", "aac",
            "-b:a", `${audioKbps}k`,
            "-ac", "2"
        );
    } else {
        args.push("-an");
    }

    args.push(
        "-sn",
        "-dn",
        "-map_metadata", "-1",
        "-movflags", "+faststart",
        outputName
    );

    return args;
}

function extensionOf(name: string) {
    const match = /\.[a-z0-9]{1,8}$/i.exec(name);
    return match ? match[0].toLowerCase() : ".mp4";
}

export async function compressInBrowser(
    file: File,
    options: WebCompressionOptions,
    labels: WebCompressionLabels,
    onProgress: WebProgress,
    signal: AbortSignal
): Promise<File> {
    if (file.size > WEB_MAX_INPUT_BYTES) {
        throw new Error(`The web version is limited to ${WEB_MAX_INPUT_BYTES / MB} MB input files.`);
    }

    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    onProgress(1, labels.loading);

    const client = await getClient(labels, onProgress, signal);
    const inputName = `input${extensionOf(file.name)}`;
    const outputName = "output.mp4";
    const cancel = () => {
        client.terminate();
        if (sharedClient === client) sharedClient = null;
    };

    signal.addEventListener("abort", cancel, { once: true });

    try {
        onProgress(8, labels.reading);
        const source = new Uint8Array(await file.arrayBuffer());
        if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
        await client.writeFile(inputName, source);

        onProgress(11, labels.analyzing);

        const logs: string[] = [];
        const logListener = (line: string) => logs.push(line);
        client.onLog(logListener);
        try {
            await client.exec(["-hide_banner", "-i", inputName]);
        } catch { }
        client.offLog(logListener);

        const info = parseProbe(logs.join("\n"));
        if (!info || !Number.isFinite(info.durationSec) || info.durationSec <= 0.1) {
            throw new Error("Could not read the video duration.");
        }

        const targetKbps = (options.targetBytes * 8) / info.durationSec / 1000 * 0.97;
        let audioKbps = info.hasAudio ? Math.max(32, Math.min(192, Math.round(options.audioKbps) || 96)) : 0;

        if (audioKbps) {
            if (targetKbps < 220) audioKbps = 48;
            else if (targetKbps < 400) audioKbps = Math.min(audioKbps, 64);
        }

        let videoKbps = Math.floor(targetKbps - audioKbps - 8);
        if (videoKbps < 60) videoKbps = 60;

        // Browsers are much slower at 4K; keep the web version at 1080p max.
        const maxLongSide = Math.min(options.maxLongSide > 0 ? options.maxLongSide : 1920, 1920);
        const maxFps = Number(options.maxFps) || 0;
        const attempts = 3;

        for (let attempt = 0; attempt < attempts; attempt++) {
            if (signal.aborted) throw new DOMException("Cancelled", "AbortError");

            const args = buildArgs(inputName, outputName, info, videoKbps, audioKbps, maxLongSide, maxFps);
            const status = attempt === 0 ? labels.compressing : labels.retrying(attempt + 1, attempts);
            const progressListener = (progress: number) => {
                onProgress(15 + Math.max(0, Math.min(1, progress)) * 84, status);
            };

            client.onProgress(progressListener);
            onProgress(15, status);

            try {
                const code = await client.exec(args);
                if (code !== 0) throw new Error(`FFmpeg exited with code ${code}.`);
            } finally {
                client.offProgress(progressListener);
            }

            const output = await client.readFile(outputName);
            if (!output?.length) throw new Error("FFmpeg produced an empty file.");

            if (output.length <= options.targetBytes) {
                onProgress(99, labels.checking);
                return new File([output as BlobPart], options.outputName, {
                    type: "video/mp4",
                    lastModified: Date.now()
                });
            }

            await client.deleteFile(outputName).catch(() => { });

            if (attempt === attempts - 1) {
                throw new Error("The result is still larger than the Discord upload limit.");
            }

            const ratio = options.targetBytes / output.length;
            videoKbps = Math.max(60, Math.floor(videoKbps * ratio * 0.9));
        }

        throw new Error("Could not compress the video to the requested size.");
    } finally {
        signal.removeEventListener("abort", cancel);
        try { await client.deleteFile(inputName); } catch { }
        try { await client.deleteFile(outputName); } catch { }

        if (signal.aborted) {
            client.terminate();
            if (sharedClient === client) sharedClient = null;
        }
    }
}
