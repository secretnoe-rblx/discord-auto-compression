/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { spawn, type ChildProcess } from "child_process";
import { existsSync, readFileSync, statSync } from "fs";
import { appendFile, mkdir, open, readdir, rm, stat } from "fs/promises";
import { basename, delimiter, dirname, extname, join } from "path";

import { DATA_DIR } from "@main/utils/constants";
import type { IpcMainInvokeEvent } from "electron";

const LOG_PREFIX = "[AutoCompress]";
const JOB_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MAX_CHUNK_BYTES = 32 * 1024 * 1024;
const MAX_TARGET_BYTES = 1024 * 1024 * 1024;
const MIN_TARGET_BYTES = 100 * 1024;
const MAX_ENCODE_MS = 45 * 60_000;
const TEMP_ROOT = join(DATA_DIR, "autoCompression");

export interface CompressionOptions {
    /** File size the result must fit into */
    targetBytes: number;
    /** Longest side of the output (0 = only limited by the bitrate ladder) */
    maxLongSide: number;
    /** Frame rate cap (0 = keep the source frame rate) */
    maxFps: number;
    /** Audio bitrate in kbps */
    audioKbps: number;
}

export interface JobProgress {
    percent: number;
    stage: "preparing" | "probing" | "encoding" | "verifying" | "done" | "error";
    message?: string;
    attempt: number;
    attempts: number;
}

export interface StartResult {
    ok: boolean;
    error?: string;
    outputSize?: number;
    durationSec?: number;
    width?: number;
    height?: number;
}

interface VideoInfo {
    durationSec: number;
    width: number;
    height: number;
    fps: number;
    hasAudio: boolean;
}

interface InputJob {
    id: string;
    dir: string;
    inputPath: string;
    outputPath: string;
    fileName: string;
    inputBytes: number;
    stage: JobProgress["stage"];
    percent: number;
    message?: string;
    error?: string;
    child?: ChildProcess;
    cancelled: boolean;
    done: boolean;
    attempt: number;
    attempts: number;
    outputSize?: number;
    durationSec?: number;
}

const jobs = new Map<string, InputJob>();
let tempRootReady: Promise<void> | null = null;

function log(...args: unknown[]) {
    console.info(LOG_PREFIX, ...args);
}

function exeName(name: string) {
    return process.platform === "win32" ? `${name}.exe` : name;
}

function isFile(path: string) {
    try {
        return statSync(path).isFile();
    } catch {
        return false;
    }
}

/** Directories that may contain ffmpeg.exe, in priority order */
function binaryDirs() {
    const dirs = [
        process.env.AUTOCOMPRESS_FFMPEG_DIR,
        process.env.VENCORD_FFMPEG_DIR,
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Vencord", "bin") : null,
        join(DATA_DIR, "bin"),
        process.env.APPDATA ? join(process.env.APPDATA, "Vencord", "bin") : null,
        process.env.ProgramFiles ? join(process.env.ProgramFiles, "ffmpeg", "bin") : null,
        process.env.ProgramFiles ? join(process.env.ProgramFiles, "ffmpeg") : null
    ];

    return dirs.filter((dir): dir is string => !!dir);
}

/** The installer writes the absolute ffmpeg path into this file */
function configuredBinaryPath() {
    const configFiles = [
        join(DATA_DIR, "ffmpeg-path.txt"),
        process.env.APPDATA ? join(process.env.APPDATA, "Vencord", "ffmpeg-path.txt") : null,
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Vencord", "ffmpeg-path.txt") : null
    ].filter((file): file is string => !!file);

    for (const file of configFiles) {
        try {
            const firstLine = readFileSync(file, "utf8")
                .replace(/^\uFEFF/, "")
                .split(/\r?\n/)[0]
                ?.trim();
            if (firstLine && isFile(firstLine)) return firstLine;
        } catch { }
    }

    return null;
}

function findBinary(name: "ffmpeg" | "ffprobe"): string | null {
    const fileName = exeName(name);
    const configured = configuredBinaryPath();
    if (configured) {
        // ffmpeg-path.txt points at ffmpeg.exe; ffprobe lives next to it
        const sibling = join(dirname(configured), fileName);
        if (isFile(sibling)) return sibling;
        if (name === "ffmpeg") return configured;
    }

    for (const dir of binaryDirs()) {
        const candidate = join(dir, fileName);
        if (isFile(candidate)) return candidate;
    }

    const pathEntries = (process.env.PATH ?? "").split(delimiter);
    for (const dir of pathEntries) {
        if (!dir) continue;
        const candidate = join(dir, fileName);
        if (isFile(candidate)) return candidate;
    }

    return null;
}

async function ensureTempRoot() {
    if (!tempRootReady) {
        tempRootReady = (async () => {
            await mkdir(TEMP_ROOT, { recursive: true });
            // Remove leftovers from crashes / forced Discord exits
            const entries = await readdir(TEMP_ROOT, { withFileTypes: true }).catch(() => []);
            const cutoff = Date.now() - 24 * 60 * 60_000;

            for (const entry of entries) {
                if (!entry.isDirectory()) continue;
                const path = join(TEMP_ROOT, entry.name);
                const info = await stat(path).catch(() => null);
                if (info && info.mtimeMs < cutoff) await rm(path, { recursive: true, force: true }).catch(() => { });
            }
        })().catch(error => {
            tempRootReady = null;
            throw error;
        });
    }

    return tempRootReady;
}

function safeExtension(fileName: string) {
    const ext = extname(basename(fileName)).toLowerCase();
    return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : ".video";
}

function updateProgress(job: InputJob, percent: number, stage?: JobProgress["stage"], message?: string) {
    job.percent = Math.max(0, Math.min(100, percent));
    if (stage) job.stage = stage;
    if (message !== undefined) job.message = message;
}

function killJobProcess(job: InputJob) {
    try {
        job.child?.kill();
    } catch { }
    job.child = undefined;
}

async function removeJob(job: InputJob) {
    killJobProcess(job);
    jobs.delete(job.id);
    await rm(job.dir, { recursive: true, force: true }).catch(() => { });
}

/**
 * Create a temp input file. The renderer streams the selected file into it in
 * chunks, so multi-gigabyte videos never have to be copied through one huge
 * IPC message.
 */
export async function beginJob(_: IpcMainInvokeEvent, jobId: string, fileName: string) {
    if (typeof jobId !== "string" || !JOB_ID_RE.test(jobId)) {
        return { ok: false, error: "Invalid job id." };
    }

    try {
        await ensureTempRoot();
    } catch (error) {
        return { ok: false, error: `Could not create the temp folder: ${error}` };
    }

    const old = jobs.get(jobId);
    if (old) await removeJob(old);

    const dir = join(TEMP_ROOT, jobId);
    const inputPath = join(dir, `input${safeExtension(fileName)}`);
    const outputPath = join(dir, "output.mp4");

    try {
        await rm(dir, { recursive: true, force: true });
        await mkdir(dir, { recursive: true });
    } catch (error) {
        return { ok: false, error: `Could not create the temp folder: ${error}` };
    }

    jobs.set(jobId, {
        id: jobId,
        dir,
        inputPath,
        outputPath,
        fileName: basename(fileName),
        inputBytes: 0,
        stage: "preparing",
        percent: 0.5,
        cancelled: false,
        done: false,
        attempt: 0,
        attempts: 3
    });

    return { ok: true };
}

/** Append one chunk of the original file to the temp input file. */
export async function writeChunk(_: IpcMainInvokeEvent, jobId: string, chunk: Uint8Array) {
    const job = jobs.get(jobId);
    if (!job || job.cancelled || job.done) return false;
    if (!(chunk instanceof Uint8Array) || chunk.byteLength === 0 || chunk.byteLength > MAX_CHUNK_BYTES) return false;

    try {
        await appendFile(job.inputPath, Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        job.inputBytes += chunk.byteLength;
        return true;
    } catch (error) {
        job.error = `Could not save the selected file: ${error}`;
        updateProgress(job, 0, "error", job.error);
        return false;
    }
}

function runCapture(exe: string, args: string[], timeoutMs: number) {
    return new Promise<{ code: number; stdout: string; stderr: string; }>(resolve => {
        let stdout = "";
        let stderr = "";
        let settled = false;

        const child = spawn(exe, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        const finish = (code: number) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ code, stdout, stderr });
        };

        const timer = setTimeout(() => {
            try { child.kill(); } catch { }
            stderr += "\nTimed out.";
            finish(-1);
        }, timeoutMs);

        child.stdout?.on("data", data => { stdout += data.toString(); });
        child.stderr?.on("data", data => { stderr += data.toString(); });
        child.once("error", error => {
            stderr += `\n${error.message}`;
            finish(-1);
        });
        child.once("close", code => finish(code ?? -1));
    });
}

function parseFps(value?: string) {
    if (!value) return 0;
    const [num, den] = value.split("/").map(Number);
    if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return 0;
    return num / den;
}

function parseProbeJson(json: string): VideoInfo {
    const data = JSON.parse(json) as {
        format?: { duration?: string; };
        streams?: Array<{
            codec_type?: string;
            width?: number;
            height?: number;
            avg_frame_rate?: string;
            r_frame_rate?: string;
            duration?: string;
            tags?: { rotate?: string; };
            side_data_list?: Array<{ rotation?: number; }>;
            disposition?: { attached_pic?: number; };
        }>;
    };

    const streams = data.streams ?? [];
    const video = streams.find(stream => stream.codec_type === "video" && !stream.disposition?.attached_pic);
    if (!video) throw new Error("No video stream found.");

    const audio = streams.find(stream => stream.codec_type === "audio");
    const duration = Number(data.format?.duration ?? video.duration ?? 0);
    const fps = parseFps(video.avg_frame_rate) || parseFps(video.r_frame_rate);

    let width = Number(video.width) || 0;
    let height = Number(video.height) || 0;

    const rotation = video.side_data_list?.find(entry => typeof entry.rotation === "number")?.rotation
        ?? Number(video.tags?.rotate ?? 0);

    if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];

    return { durationSec: duration, width, height, fps, hasAudio: !!audio };
}

function parseProbeText(text: string): VideoInfo {
    const durationMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
    if (!durationMatch) throw new Error("Could not read the video duration.");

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

async function probeVideo(ffmpeg: string, ffprobe: string | null, inputPath: string): Promise<VideoInfo> {
    if (ffprobe) {
        const result = await runCapture(ffprobe, [
            "-v", "error",
            "-print_format", "json",
            "-show_format",
            "-show_streams",
            inputPath
        ], 30_000);

        if (result.code === 0 && result.stdout.trim()) {
            try {
                return parseProbeJson(result.stdout);
            } catch { }
        }
    }

    const result = await runCapture(ffmpeg, ["-hide_banner", "-i", inputPath], 30_000);
    return parseProbeText(result.stderr);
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
    job: InputJob,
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
        "-nostats",
        "-progress", "pipe:1",
        "-i", job.inputPath,
        "-map", "0:v:0",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-profile:v", "high",
        "-pix_fmt", "yuv420p",
        "-b:v", `${videoKbps}k`,
        "-maxrate", `${Math.round(videoKbps * 1.35)}k`,
        "-bufsize", `${Math.round(videoKbps * 2)}k`,
        "-max_muxing_queue_size", "2048",
        "-tag:v", "avc1"
    ];

    if (scale) args.push("-vf", `scale=${scale.width}:${scale.height}:flags=lanczos`);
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
        job.outputPath
    );

    return args;
}

async function encodeAttempt(job: InputJob, args: string[], durationSec: number, startPercent: number, endPercent: number) {
    const ffmpeg = findBinary("ffmpeg");
    if (!ffmpeg) return { ok: false, error: "FFmpeg was not found. Run Install.bat again." };

    updateProgress(job, startPercent, "encoding");
    await rm(job.outputPath, { force: true }).catch(() => { });

    return new Promise<{ ok: boolean; error?: string; }>(resolve => {
        let stderr = "";
        let lineBuffer = "";
        let settled = false;
        let timedOut = false;

        const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        job.child = child;

        const finish = (ok: boolean, error?: string) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            job.child = undefined;

            if (job.cancelled) {
                resolve({ ok: false, error: "Cancelled" });
                return;
            }

            if (timedOut) {
                resolve({ ok: false, error: "Compression took too long and was stopped." });
                return;
            }

            if (ok) {
                updateProgress(job, endPercent, "verifying", "Checking size...");
                resolve({ ok: true });
                return;
            }

            const lastLines = stderr.trim().split(/\r?\n/).slice(-4).join("\n");
            resolve({ ok: false, error: lastLines || error || "FFmpeg failed." });
        };

        const timer = setTimeout(() => {
            timedOut = true;
            try { child.kill(); } catch { }
        }, MAX_ENCODE_MS);

        child.stdout?.on("data", data => {
            lineBuffer += data.toString();
            let newline: number;

            while ((newline = lineBuffer.indexOf("\n")) >= 0) {
                const line = lineBuffer.slice(0, newline).trim();
                lineBuffer = lineBuffer.slice(newline + 1);

                const match = /^(?:out_time_us|out_time_ms)=(\d+)$/.exec(line);
                if (!match) continue;

                const seconds = Number(match[1]) / 1_000_000;
                if (!Number.isFinite(seconds) || durationSec <= 0) continue;

                const ratio = Math.max(0, Math.min(1, seconds / durationSec));
                updateProgress(
                    job,
                    startPercent + (endPercent - startPercent) * ratio,
                    "encoding"
                );
            }
        });

        child.stderr?.on("data", data => {
            stderr = (stderr + data.toString()).slice(-16_000);
        });

        child.once("error", error => finish(false, error.message));
        child.once("close", code => finish(code === 0));
    });
}

export async function startCompression(
    _: IpcMainInvokeEvent,
    jobId: string,
    options: CompressionOptions
): Promise<StartResult> {
    const job = jobs.get(jobId);
    if (!job) return { ok: false, error: "The compression job was not found." };
    if (job.done) return { ok: false, error: "This job has already finished." };
    if (job.inputBytes <= 0) return { ok: false, error: "The selected file is empty." };

    if (!options || typeof options !== "object") return { ok: false, error: "Invalid compression options." };

    const targetBytes = Math.floor(Number(options.targetBytes));
    if (!Number.isFinite(targetBytes) || targetBytes < MIN_TARGET_BYTES || targetBytes > MAX_TARGET_BYTES) {
        return { ok: false, error: "Invalid target file size." };
    }

    const ffmpeg = findBinary("ffmpeg");
    if (!ffmpeg) {
        return {
            ok: false,
            error: "FFmpeg was not found. Run Install.bat again so it can be downloaded."
        };
    }

    const ffprobe = findBinary("ffprobe");

    updateProgress(job, 2, "probing", "Analyzing video...");

    let info: VideoInfo;
    try {
        info = await probeVideo(ffmpeg, ffprobe, job.inputPath);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        updateProgress(job, 0, "error", message);
        return { ok: false, error: `Could not read the video. ${message}` };
    }

    if (!Number.isFinite(info.durationSec) || info.durationSec <= 0.1) {
        const message = "Could not determine the video duration.";
        updateProgress(job, 0, "error", message);
        return { ok: false, error: message };
    }

    if (job.cancelled) return { ok: false, error: "Cancelled" };

    const targetKbps = (targetBytes * 8) / info.durationSec / 1000 * 0.97;
    let audioKbps = info.hasAudio ? Math.max(32, Math.min(192, Math.round(Number(options.audioKbps) || 96))) : 0;

    if (audioKbps) {
        if (targetKbps < 220) audioKbps = 48;
        else if (targetKbps < 400) audioKbps = Math.min(audioKbps, 64);
    }

    let videoKbps = Math.floor(targetKbps - audioKbps - 8);
    if (videoKbps < 60) videoKbps = 60;

    const maxLongSide = Number(options.maxLongSide) || 0;
    const maxFps = Number(options.maxFps) || 0;
    const ranges: Array<[number, number]> = [[6, 96], [6, 96], [6, 96]];

    job.attempts = ranges.length;

    for (let attempt = 0; attempt < ranges.length; attempt++) {
        if (job.cancelled) return { ok: false, error: "Cancelled" };

        job.attempt = attempt + 1;
        job.message = attempt === 0 ? "Compressing..." : `Compressing (attempt ${attempt + 1}/${ranges.length})...`;
        const [start, end] = ranges[attempt];
        const args = buildArgs(job, info, videoKbps, audioKbps, maxLongSide, maxFps);
        const encoded = await encodeAttempt(job, args, info.durationSec, start, end);

        if (!encoded.ok) {
            if (job.cancelled || encoded.error === "Cancelled") return { ok: false, error: "Cancelled" };

            updateProgress(job, 0, "error", encoded.error);
            return { ok: false, error: encoded.error ?? "FFmpeg failed." };
        }

        const output = await stat(job.outputPath).catch(() => null);
        if (!output || output.size <= 0) {
            const message = "FFmpeg produced an empty file.";
            updateProgress(job, 0, "error", message);
            return { ok: false, error: message };
        }

        if (output.size <= targetBytes) {
            job.outputSize = output.size;
            job.durationSec = info.durationSec;
            job.done = true;
            updateProgress(job, 100, "done", "Done");
            log(`compressed ${job.fileName}: ${job.inputBytes} -> ${output.size} bytes (attempt ${attempt + 1})`);

            return {
                ok: true,
                outputSize: output.size,
                durationSec: info.durationSec,
                width: info.width,
                height: info.height
            };
        }

        if (attempt === ranges.length - 1) {
            const message = `The result is still larger than the limit (${output.size} > ${targetBytes} bytes).`;
            updateProgress(job, 0, "error", message);
            return { ok: false, error: message };
        }

        const ratio = targetBytes / output.size;
        videoKbps = Math.max(60, Math.floor(videoKbps * ratio * 0.9));
        log(`attempt ${attempt + 1} was too large (${output.size} > ${targetBytes}), retrying at ${videoKbps} kbps`);
    }

    return { ok: false, error: "Could not compress the video to the requested size." };
}

/** Read the finished MP4 back to the renderer in chunks. */
export async function readOutputChunk(_: IpcMainInvokeEvent, jobId: string, offset: number) {
    const job = jobs.get(jobId);
    if (!job || !job.done || !job.outputSize) return null;
    if (!Number.isFinite(offset) || offset < 0 || offset >= job.outputSize) return null;

    const length = Math.min(8 * 1024 * 1024, job.outputSize - offset);
    const handle = await open(job.outputPath, "r").catch(() => null);
    if (!handle) return null;

    try {
        const buffer = Buffer.alloc(length);
        let total = 0;

        while (total < length) {
            const { bytesRead } = await handle.read(buffer, total, length - total, offset + total);
            if (bytesRead <= 0) break;
            total += bytesRead;
        }

        return new Uint8Array(buffer.subarray(0, total));
    } finally {
        await handle.close().catch(() => { });
    }
}

export async function getProgress(_: IpcMainInvokeEvent, jobId: string): Promise<JobProgress | null> {
    const job = jobs.get(jobId);
    if (!job) return null;

    return {
        percent: Math.round(job.percent * 10) / 10,
        stage: job.stage,
        message: job.error ?? job.message,
        attempt: job.attempt,
        attempts: job.attempts
    };
}

export async function cancelJob(_: IpcMainInvokeEvent, jobId: string) {
    const job = jobs.get(jobId);
    if (!job) return;

    job.cancelled = true;
    updateProgress(job, 0, "error", "Cancelled");
    await removeJob(job);
}

export async function cleanupJob(_: IpcMainInvokeEvent, jobId: string) {
    const job = jobs.get(jobId);
    if (!job) return;

    await removeJob(job);
}

export async function getStatus(_: IpcMainInvokeEvent) {
    const ffmpeg = findBinary("ffmpeg");
    const ffprobe = findBinary("ffprobe");
    let version: string | undefined;

    if (ffmpeg) {
        const result = await runCapture(ffmpeg, ["-version"], 10_000);
        version = result.stdout.split(/\r?\n/)[0]?.trim();
    }

    return { ffmpeg, ffprobe, version };
}

/** Small diagnostic log for attach failures. */
export async function debugLog(_: IpcMainInvokeEvent, message: string) {
    try {
        const line = `${new Date().toISOString()} ${String(message).slice(0, 4000)}\n`;
        await appendFile(join(DATA_DIR, "autoCompression-debug.log"), line);
    } catch { }
}
