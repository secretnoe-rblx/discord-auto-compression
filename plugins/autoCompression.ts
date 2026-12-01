/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { findByProps, findByPropsLazy } from "@webpack";
import {
    ChannelStore,
    FluxDispatcher,
    GuildStore,
    SelectedChannelStore,
    UploadAttachmentStore,
    UserStore,
    showToast
} from "@webpack/common";

import { compressInBrowser, type WebCompressionLabels } from "./autoCompression.web";

const logger = new Logger("AutoCompress");
const STYLE_ID = "autocompress-style";
const MB = 1024 * 1024;
const CHUNK_BYTES = 8 * MB;

/** Discord's DraftType.ChannelMessage. Hard-coded so it never depends on a lazy webpack proxy. */
const CHANNEL_MESSAGE_DRAFT = 0;

const settings = definePluginSettings({
    fallbackLimitMB: {
        type: OptionType.NUMBER,
        description: "Upload limit to use (MB) if Discord's limit cannot be detected",
        default: 20,
        min: 1,
        max: 1024
    },
    limitOverrideMB: {
        type: OptionType.NUMBER,
        description: "Force a specific upload limit in MB (0 = detect automatically; Discord's base limit is 20 MB)",
        default: 0,
        min: 0,
        max: 1024
    },
    maxResolution: {
        type: OptionType.SELECT,
        description: "Maximum resolution of the compressed video",
        options: IS_WEB ? [
            { label: "720p", value: 1280 },
            { label: "1080p", value: 1920, default: true }
        ] : [
            { label: "720p", value: 1280 },
            { label: "1080p", value: 1920, default: true },
            { label: "1440p", value: 2560 },
            { label: "Original (bitrate still limits it)", value: 0 }
        ]
    },
    maxFps: {
        type: OptionType.SELECT,
        description: "Maximum frame rate of the compressed video",
        options: [
            { label: "30 fps", value: 30 },
            { label: "60 fps", value: 60, default: true },
            { label: "Keep original", value: 0 }
        ]
    },
    audioBitrate: {
        type: OptionType.SELECT,
        description: "Audio bitrate of the compressed video",
        options: [
            { label: "64 kbps", value: 64 },
            { label: "96 kbps", value: 96, default: true },
            { label: "128 kbps", value: 128 }
        ]
    },
    maxInputMB: {
        type: OptionType.NUMBER,
        description: IS_WEB
            ? "Do not try to compress videos larger than this (MB; browser max 500)"
            : "Do not try to compress videos larger than this (MB)",
        default: IS_WEB ? 500 : 1024,
        min: 10,
        max: IS_WEB ? 500 : 4096
    },
    addSuffix: {
        type: OptionType.BOOLEAN,
        description: "Add -compressed to the compressed file name",
        default: false
    },
    showSuccessToast: {
        type: OptionType.BOOLEAN,
        description: "Show a toast when a video has been compressed",
        default: true
    }
});

const NATIVE_UNAVAILABLE = "The native AutoCompress helper is not available. Restart Discord or run Install.bat again.";const RU = (navigator.language || "").toLowerCase().startsWith("ru");

interface Strings {
    title: string;
    loading: string;
    preparing: string;
    reading: string;
    analyzing: string;
    compressing: string;
    checking: string;
    attaching: string;
    ready: string;
    left(n: number): string;
    of(i: number, n: number): string;
    retrying(attempt: number, total: number): string;
    cancel: string;
    cancelling: string;
    errorTitle: string;
    close: string;
    attachOriginal: string;
    limit: string;
    success(from: string, to: string, saved: number): string;
    tooLarge(mb: number): string;
    channelChanged: string;
    failed: string;
    writeFailed: string;
    busy: string;
    attachFailed: string;
}

const T: Strings = RU ? {
    title: "Сжатие видео",
    loading: "Загрузка FFmpeg (первый раз ~31 МБ)…",
    preparing: "Подготовка…",
    reading: "Чтение файла…",
    analyzing: "Анализ видео…",
    compressing: "Сжатие…",
    checking: "Проверка размера…",
    attaching: "Прикрепление файла…",
    ready: "готово",
    left: n => `осталось ${n}%`,
    of: (i, n) => `Видео ${i} из ${n}`,
    retrying: (attempt, total) => `Повторное сжатие (${attempt}/${total})…`,
    cancel: "Отмена",
    cancelling: "Отмена…",
    errorTitle: "Не удалось сжать видео",
    close: "Закрыть",
    attachOriginal: "Прикрепить оригинал",
    limit: "лимит Discord",
    success: (from, to, saved) => `Видео сжато: ${from} → ${to} (−${saved}%)`,
    tooLarge: mb => `Видео больше ${mb} МБ — слишком большое для сжатия.`,
    channelChanged: "Канал изменился во время сжатия. Прикрепление отменено.",
    failed: "Не удалось сжать видео.",
    writeFailed: "Не удалось сохранить выбранный файл во временную папку.",
    busy: "Дождитесь завершения текущего сжатия.",
    attachFailed: "Не удалось прикрепить сжатый файл. Попробуй прикрепить видео ещё раз."
} : {
    title: "Compressing video",
    loading: "Loading FFmpeg (first time, ~31 MB)…",
    preparing: "Preparing…",
    reading: "Reading file…",
    analyzing: "Analyzing video…",
    compressing: "Compressing…",
    checking: "Checking size…",
    attaching: "Attaching file…",
    ready: "ready",
    left: n => `${n}% left`,
    of: (i, n) => `Video ${i} of ${n}`,
    retrying: (attempt, total) => `Re-encoding (${attempt}/${total})…`,
    cancel: "Cancel",
    cancelling: "Cancelling…",
    errorTitle: "Could not compress the video",
    close: "Close",
    attachOriginal: "Attach original",
    limit: "Discord limit",
    success: (from, to, saved) => `Video compressed: ${from} → ${to} (−${saved}%)`,
    tooLarge: mb => `The video is larger than ${mb} MB — too large to compress.`,
    channelChanged: "The channel changed during compression. Attaching was cancelled.",
    failed: "Could not compress the video.",
    writeFailed: "Could not save the selected file to the temp folder.",
    busy: "Wait for the current compression to finish.",
    attachFailed: "Could not attach the compressed file. Try attaching the video again."
};

interface CompressionOptions {
    targetBytes: number;
    maxLongSide: number;
    maxFps: number;
    audioKbps: number;
}

interface StartResult {
    ok: boolean;
    error?: string;
    outputSize?: number;
    durationSec?: number;
}

/** Discord's CloudUploadPlatform.WEB */
const UPLOAD_PLATFORM_WEB = 1;

interface UploadItem {
    platform: number;
    file: File;
}

function toUploadItems(files: File[]): UploadItem[] {
    return files.map(file => ({ platform: UPLOAD_PLATFORM_WEB, file }));
}

interface JobProgress {
    percent: number;
    stage: "preparing" | "probing" | "encoding" | "verifying" | "done" | "error";
    message?: string;
    attempt?: number;
    attempts?: number;
}

interface NativeHelpers {
    beginJob(jobId: string, fileName: string): Promise<{ ok: boolean; error?: string; }>;
    writeChunk(jobId: string, chunk: Uint8Array): Promise<boolean>;
    startCompression(jobId: string, options: CompressionOptions): Promise<StartResult>;
    readOutputChunk(jobId: string, offset: number): Promise<Uint8Array | null>;
    getProgress(jobId: string): Promise<JobProgress | null>;
    cancelJob(jobId: string): Promise<void>;
    cleanupJob(jobId: string): Promise<void>;
    getStatus(): Promise<{ ffmpeg: string | null; ffprobe: string | null; version?: string; }>;
    debugLog(message: string): Promise<void>;
}

let nativeHelpers: NativeHelpers | null | undefined;

function getNative(): NativeHelpers | null {
    if (IS_WEB) return null;

    if (nativeHelpers === undefined) {
        try {
            nativeHelpers = (VencordNative.pluginHelpers?.AutoCompress as unknown as NativeHelpers) ?? null;
        } catch {
            nativeHelpers = null;
        }
    }

    return nativeHelpers;
}

function debug(message: string) {
    const native = getNative();
    if (!native?.debugLog) return;

    try {
        native.debugLog(message).catch(() => { });
    } catch { }
}

const VIDEO_EXTENSIONS = new Set([
    ".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".wmv", ".flv",
    ".mpeg", ".mpg", ".ts", ".mts", ".m2ts", ".3gp", ".3g2", ".ogv", ".asf"
]);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
}

function delay(ms: number) {
    return new Promise<void>(resolve => setTimeout(resolve, ms));
}

function formatBytes(bytes: number) {
    const units = RU ? ["Б", "КБ", "МБ", "ГБ"] : ["B", "KB", "MB", "GB"];
    let value = Math.max(0, bytes);
    let index = 0;

    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index++;
    }

    return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

function isVideoFile(file: File) {
    if (file.type.startsWith("video/")) return true;

    const dot = file.name.lastIndexOf(".");
    return dot >= 0 && VIDEO_EXTENSIONS.has(file.name.slice(dot).toLowerCase());
}

function outputNameFor(fileName: string) {
    const base = fileName.replace(/\.[^./\\]+$/, "").trim().replace(/[\\/:*?"<>|]/g, "_") || "video";
    return `${base}${settings.store.addSuffix ? "-compressed" : ""}.mp4`;
}

function createUuid() {
    try {
        return crypto.randomUUID();
    } catch { }

    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/* ------------------------------------------------------------------ */
/*  Discord upload limit                                               */
/* ------------------------------------------------------------------ */

let fileLimits: any = null;
let fileLimitsTried = false;
let limitCache: { channelId: string | undefined; at: number; value: number; signature: string; } | null = null;

function getFileLimits() {
    if (!fileLimitsTried) {
        fileLimitsTried = true;
        try {
            fileLimits = findByPropsLazy("getUserMaxFileSize");
        } catch (error) {
            logger.warn("Could not find Discord's file size limit module", error);
        }
    }

    return fileLimits;
}

function detectLimit(channelId?: string) {
    const override = Math.max(0, Number(settings.store.limitOverrideMB) || 0);
    if (override > 0) return override * MB;

    const fallback = Math.max(1, settings.store.fallbackLimitMB) * MB;

    try {
        const limits = getFileLimits();
        if (!limits) return fallback;

        const values: number[] = [];
        const add = (value: unknown) => {
            const number = Number(value);
            if (Number.isFinite(number) && number > 0) values.push(number);
        };

        add(limits.getUserMaxFileSize?.(UserStore.getCurrentUser()));

        if (channelId) {
            const channel = ChannelStore.getChannel(channelId);
            if (channel) {
                add(limits.getChannelMaxFileSize?.(channel));

                if (channel.guild_id) {
                    const guild = GuildStore.getGuild(channel.guild_id);
                    if (guild) add(limits.getGuildMaxFileSize?.(guild));
                }
            }
        }

        return Math.max(20 * MB, values.length ? Math.max(...values) : fallback);
    } catch (error) {
        logger.warn("Could not detect the upload limit", error);
        return fallback;
    }
}

function getLimitBytes(channelId?: string) {
    const signature = `${settings.store.fallbackLimitMB}:${settings.store.limitOverrideMB}`;
    if (limitCache && limitCache.channelId === channelId && limitCache.signature === signature && Date.now() - limitCache.at < 30_000) {
        return limitCache.value;
    }

    const value = detectLimit(channelId);
    limitCache = { channelId, at: Date.now(), value, signature };
    return value;
}

function getUploadCount(channelId?: string) {
    if (!channelId) return -1;

    try {
        return UploadAttachmentStore.getUploadCount(channelId, CHANNEL_MESSAGE_DRAFT);
    } catch {
        return -1;
    }
}

function debugUploads(channelId?: string) {
    if (!channelId) return;

    try {
        const uploads = UploadAttachmentStore.getUploads(channelId, CHANNEL_MESSAGE_DRAFT);
        debug(`uploads(${channelId}): ${uploads.map(upload => `${upload.filename}:${upload.status}:${upload.currentSize}`).join("|")}`);
    } catch (error) {
        debug(`uploads(${channelId}) error: ${error}`);
    }
}

function debugUploadsLater(channelId?: string) {
    if (!channelId) return;

    setTimeout(() => debugUploads(channelId), 1000);
    setTimeout(() => debugUploads(channelId), 5000);
}

let uploadActions: any = null;

function getUploadActions() {
    if (uploadActions) return uploadActions;

    try {
        uploadActions = findByProps("addFiles", "popFirstFile");
        debug(`uploadActions found: ${!!uploadActions}, keys=${uploadActions ? Object.keys(uploadActions).join(",") : "-"}`);
    } catch (error) {
        debug(`uploadActions lookup failed: ${error}`);
        logger.warn("Could not find Discord's upload action creators, using the DOM fallback", error);
    }

    return uploadActions;
}

/**
 * Adds files to Discord's message draft directly through its own action
 * creator. Unlike synthetic DOM events, this does not depend on the file
 * input still being mounted when compression finishes.
 */
function addFilesToDraft(files: UploadItem[], channelId?: string) {
    debug(`addFilesToDraft: channel=${channelId}, draft=${CHANNEL_MESSAGE_DRAFT}, files=${files.map(item => `${item.file.name}:${item.file.size}:${item.file.type}`).join("|")}`);
    if (!channelId) return false;

    try {
        const actions = getUploadActions();
        if (!actions?.addFiles) {
            debug("addFilesToDraft: action creator missing");
            return false;
        }

        actions.addFiles({
            files,
            channelId,
            draftType: CHANNEL_MESSAGE_DRAFT
        });

        debug(`addFilesToDraft: dispatched, count=${getUploadCount(channelId)}`);
        return true;
    } catch (error) {
        debug(`addFilesToDraft error: ${error}`);
        logger.error("Could not add the compressed file to the message draft", error);
        return false;
    }
}

/* ------------------------------------------------------------------ */
/*  Progress window                                                    */
/* ------------------------------------------------------------------ */

const CSS = `
#ac-overlay {
    position: fixed;
    inset: 0;
    z-index: 2147483000;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    box-sizing: border-box;
    background: rgba(0, 0, 0, .62);
    backdrop-filter: blur(3px);
    -webkit-backdrop-filter: blur(3px);
    color: var(--text-normal, #dbdee1);
    font-family: var(--font-primary, "gg sans", "Noto Sans", sans-serif);
    opacity: 1;
    transition: opacity .18s ease;
}
#ac-overlay.ac-hide { opacity: 0; pointer-events: none; }
#ac-overlay *, #ac-overlay *::before, #ac-overlay *::after { box-sizing: border-box; }
#ac-overlay .ac-card {
    width: min(440px, 100%);
    padding: 20px;
    border: 1px solid var(--background-modifier-accent, rgba(255, 255, 255, .09));
    border-radius: 12px;
    background: var(--background-floating, #111214);
    box-shadow: 0 18px 60px rgba(0, 0, 0, .6);
    animation: ac-pop .16s ease-out;
}
@keyframes ac-pop {
    from { transform: scale(.97); opacity: 0; }
    to { transform: scale(1); opacity: 1; }
}
#ac-overlay .ac-head {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 14px;
}
#ac-overlay .ac-icon {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 9px;
    background: rgba(88, 101, 242, .16);
    color: var(--brand-experiment, #5865f2);
}
#ac-overlay .ac-icon svg { width: 20px; height: 20px; }
#ac-overlay .ac-title {
    flex: 1;
    min-width: 0;
    font-size: 17px;
    font-weight: 600;
    color: var(--text-strong, var(--header-primary, #f2f3f5));
}
#ac-overlay .ac-card.ac-error .ac-title { color: var(--status-danger, #f23f43); }
#ac-overlay .ac-badge {
    flex: 0 0 auto;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--background-mod-subtle, rgba(255, 255, 255, .06));
    color: var(--text-muted, #b5bac1);
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
}
#ac-overlay .ac-file {
    margin-bottom: 4px;
    overflow: hidden;
    color: var(--text-default, #f2f3f5);
    font-size: 14px;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
}
#ac-overlay .ac-sizes {
    margin-bottom: 16px;
    color: var(--text-muted, #b5bac1);
    font-size: 12px;
}
#ac-overlay .ac-track {
    width: 100%;
    height: 8px;
    overflow: hidden;
    border-radius: 999px;
    background: var(--background-modifier-accent, rgba(255, 255, 255, .08));
}
#ac-overlay .ac-fill {
    width: 0;
    height: 100%;
    border-radius: inherit;
    background: linear-gradient(90deg, var(--brand-experiment, #5865f2), #8ea1ff);
    transition: width .2s linear, background-color .2s ease;
}
#ac-overlay .ac-fill.ac-done { background: var(--status-success, #23a55a); }
#ac-overlay .ac-meta {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin-top: 10px;
}
#ac-overlay .ac-percent {
    color: var(--text-strong, var(--header-primary, #f2f3f5));
    font-size: 22px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    line-height: 1;
}
#ac-overlay .ac-left {
    color: var(--text-muted, #b5bac1);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
}
#ac-overlay .ac-status {
    margin-left: auto;
    overflow: hidden;
    color: var(--text-muted, #b5bac1);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
}
#ac-overlay .ac-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 16px;
}
#ac-overlay .ac-btn {
    padding: 8px 14px;
    border: none;
    border-radius: 5px;
    background: var(--background-mod-subtle, rgba(255, 255, 255, .08));
    color: var(--text-normal, #dbdee1);
    font-family: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color .12s ease, filter .12s ease;
}
#ac-overlay .ac-btn:hover { background: var(--background-mod-normal, rgba(255, 255, 255, .12)); }
#ac-overlay .ac-btn:disabled { opacity: .5; cursor: default; }
#ac-overlay .ac-btn-primary {
    background: var(--brand-experiment, #5865f2);
    color: #fff;
}
#ac-overlay .ac-btn-primary:hover { filter: brightness(1.1); background: var(--brand-experiment, #5865f2); }
#ac-overlay .ac-error {
    display: none;
    flex-direction: column;
    gap: 6px;
    margin-top: 4px;
}
#ac-overlay .ac-error-text {
    color: var(--text-default, #dbdee1);
    font-size: 13px;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
}
`;

interface OverlayRefs {
    root: HTMLDivElement;
    card: HTMLDivElement;
    title: HTMLDivElement;
    badge: HTMLSpanElement;
    file: HTMLDivElement;
    sizes: HTMLDivElement;
    track: HTMLDivElement;
    fill: HTMLDivElement;
    meta: HTMLDivElement;
    percent: HTMLSpanElement;
    left: HTMLSpanElement;
    status: HTMLSpanElement;
    actions: HTMLDivElement;
    cancel: HTMLButtonElement;
    error: HTMLDivElement;
    errorText: HTMLDivElement;
    attach: HTMLButtonElement;
    close: HTMLButtonElement;
}

let overlay: OverlayRefs | null = null;
let overlayBlocking = false;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let errorResolver: ((action: "attach" | "close") => void) | null = null;
let busy = false;
let injecting = false;
let cancelRequested = false;
let activeJobId: string | null = null;
let activeAbortController: AbortController | null = null;

function ensureOverlay(): OverlayRefs {
    if (overlay) return overlay;

    const root = el("div");
    root.id = "ac-overlay";

    const card = el("div", "ac-card");
    root.appendChild(card);

    const head = el("div", "ac-head");
    const icon = el("div", "ac-icon");
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm0 2v12h16V6H4zm2 10 3.5-4.5 2.5 3 3.5-4.5L20 16H6z"/></svg>';
    const title = el("div", "ac-title", T.title);
    const badge = el("span", "ac-badge");
    badge.style.display = "none";
    head.append(icon, title, badge);

    const file = el("div", "ac-file");
    const sizes = el("div", "ac-sizes");
    const track = el("div", "ac-track");
    const fill = el("div", "ac-fill");
    track.appendChild(fill);

    const meta = el("div", "ac-meta");
    const percent = el("span", "ac-percent", "0%");
    const left = el("span", "ac-left", "");
    const status = el("span", "ac-status", T.preparing);
    meta.append(percent, left, status);

    const actions = el("div", "ac-actions");
    const cancel = el("button", "ac-btn") as HTMLButtonElement;
    cancel.type = "button";
    cancel.textContent = T.cancel;
    actions.appendChild(cancel);

    const error = el("div", "ac-error");
    const errorText = el("div", "ac-error-text");
    const errorActions = el("div", "ac-actions");
    const attach = el("button", "ac-btn") as HTMLButtonElement;
    attach.type = "button";
    const close = el("button", "ac-btn ac-btn-primary") as HTMLButtonElement;
    close.type = "button";
    errorActions.append(attach, close);
    error.append(errorText, errorActions);

    card.append(head, file, sizes, track, meta, actions, error);

    document.body.appendChild(root);

    const refs: OverlayRefs = {
        root, card, title, badge, file, sizes, track, fill, meta,
        percent, left, status, actions, cancel, error, errorText, attach, close
    };

    cancel.addEventListener("click", requestCancel);
    attach.addEventListener("click", () => finishError("attach"));
    close.addEventListener("click", () => finishError("close"));

    overlay = refs;
    return refs;
}

function clearCloseTimer() {
    if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
    }
}

function showProgressOverlay(file: File, limit: number, index: number, total: number) {
    clearCloseTimer();
    const ui = ensureOverlay();
    errorResolver = null;
    overlayBlocking = true;

    ui.root.style.display = "flex";
    ui.root.classList.remove("ac-hide");
    ui.root.style.pointerEvents = "";
    ui.card.classList.remove("ac-error");
    ui.title.textContent = T.title;
    ui.badge.textContent = total > 1 ? T.of(index, total) : "";
    ui.badge.style.display = total > 1 ? "" : "none";
    ui.file.textContent = file.name;
    ui.file.title = file.name;
    ui.sizes.textContent = `${formatBytes(file.size)} → ${formatBytes(limit)} (${T.limit})`;
    ui.fill.classList.remove("ac-done");
    ui.fill.style.width = "0%";
    ui.percent.textContent = "0%";
    ui.left.textContent = T.left(100);
    ui.status.textContent = T.preparing;
    ui.track.style.display = "";
    ui.meta.style.display = "";
    ui.actions.style.display = "";
    ui.cancel.style.display = "";
    ui.cancel.disabled = false;
    ui.error.style.display = "none";
    ui.attach.style.display = "";
    ui.close.style.display = "";
}

function setOverlayProgress(percent: number, status?: string) {
    const ui = overlay;
    if (!ui) return;

    const value = Math.max(0, Math.min(100, percent));
    ui.fill.style.width = `${value}%`;
    ui.percent.textContent = `${Math.floor(value)}%`;
    ui.left.textContent = value >= 99.95 ? T.ready : T.left(Math.max(0, Math.ceil(100 - value)));
    ui.fill.classList.toggle("ac-done", value >= 100);

    if (status) ui.status.textContent = status;
}

function hideOverlayBeforeAttach() {
    const ui = overlay;
    if (!ui) return;

    ui.root.classList.add("ac-hide");
    ui.root.style.pointerEvents = "none";
    overlayBlocking = false;
}

function closeOverlay() {
    clearCloseTimer();
    overlayBlocking = false;
    overlay?.root.remove();
    overlay = null;
}

function closeOverlaySoon(ms: number) {
    clearCloseTimer();
    closeTimer = setTimeout(() => {
        closeTimer = null;
        closeOverlay();
    }, ms);
}

function requestCancel() {
    if (errorResolver) {
        finishError("close");
        return;
    }

    if (!busy || cancelRequested) return;

    cancelRequested = true;
    if (overlay) {
        overlay.cancel.disabled = true;
        overlay.status.textContent = T.cancelling;
    }

    activeAbortController?.abort();

    const native = getNative();
    if (native && activeJobId) {
        try {
            native.cancelJob(activeJobId).catch(() => { });
        } catch { }
    }
}

function finishError(action: "attach" | "close") {
    const resolve = errorResolver;
    errorResolver = null;
    closeOverlay();
    resolve?.(action);
}

async function showErrorOverlay(error: unknown) {
    clearCloseTimer();
    const ui = ensureOverlay();
    const message = error instanceof Error ? error.message : String(error);
    overlayBlocking = true;

    ui.root.style.display = "flex";
    ui.root.classList.remove("ac-hide");
    ui.root.style.pointerEvents = "";
    ui.card.classList.add("ac-error");
    ui.title.textContent = T.errorTitle;
    ui.badge.style.display = "none";
    ui.file.textContent = "";
    ui.sizes.textContent = "";
    ui.track.style.display = "none";
    ui.meta.style.display = "none";
    ui.actions.style.display = "none";
    ui.cancel.style.display = "none";
    ui.error.style.display = "flex";
    ui.errorText.textContent = message;
    ui.attach.textContent = T.attachOriginal;
    ui.close.textContent = T.close;

    return new Promise<"attach" | "close">(resolve => {
        errorResolver = action => {
            errorResolver = null;
            resolve(action);
        };
    });
}

/* ------------------------------------------------------------------ */
/*  Compression                                                        */
/* ------------------------------------------------------------------ */

async function streamToNative(native: NativeHelpers, jobId: string, file: File) {
    let written = 0;

    for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
        if (cancelRequested) throw new Error("Cancelled");

        const buffer = new Uint8Array(await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
        const ok = await native.writeChunk(jobId, buffer);
        if (!ok) throw new Error(T.writeFailed);

        written += buffer.byteLength;
        setOverlayProgress(1 + (written / file.size) * 4, T.reading);
    }
}

function startProgressPolling(native: NativeHelpers, jobId: string) {
    let stopped = false;
    let inFlight = false;

    const timer = setInterval(async () => {
        if (stopped || inFlight) return;
        inFlight = true;

        try {
            const progress = await native.getProgress(jobId);
            if (!progress || stopped) return;

            const overall = Math.min(99, 5 + Math.max(0, Math.min(100, progress.percent)) * 0.94);
            const retrying = (progress.attempt ?? 0) > 1 && (progress.attempts ?? 0) > 1;
            const status = progress.stage === "error"
                ? (progress.message ?? T.failed)
                : progress.stage === "done" || progress.stage === "verifying"
                    ? T.checking
                    : progress.stage === "probing"
                        ? T.analyzing
                        : retrying
                            ? T.retrying(progress.attempt!, progress.attempts!)
                            : T.compressing;

            setOverlayProgress(overall, status);
        } catch { } finally {
            inFlight = false;
        }
    }, 300);

    return () => {
        stopped = true;
        clearInterval(timer);
    };
}

async function compressWithNative(native: NativeHelpers, file: File, targetBytes: number, outputName: string) {
    const jobId = createUuid();
    activeJobId = jobId;

    try {
        const began = await native.beginJob(jobId, file.name);
        if (!began.ok) throw new Error(began.error ?? T.failed);

        await streamToNative(native, jobId, file);
        if (cancelRequested) throw new Error("Cancelled");

        setOverlayProgress(5, T.analyzing);
        const stopPolling = startProgressPolling(native, jobId);
        let result: StartResult;

        try {
            result = await native.startCompression(jobId, {
                targetBytes,
                maxLongSide: settings.store.maxResolution,
                maxFps: settings.store.maxFps,
                audioKbps: settings.store.audioBitrate
            });
        } finally {
            stopPolling();
        }

        if (cancelRequested) throw new Error("Cancelled");
        if (!result.ok) throw new Error(result.error ?? T.failed);

        const outputSize = result.outputSize ?? 0;
        if (outputSize <= 0) throw new Error(T.failed);

        setOverlayProgress(99, T.checking);

        const chunks: Uint8Array[] = [];
        for (let offset = 0; offset < outputSize; offset += CHUNK_BYTES) {
            if (cancelRequested) throw new Error("Cancelled");

            const chunk = await native.readOutputChunk(jobId, offset);
            if (!chunk?.length) throw new Error(T.failed);

            chunks.push(chunk);
            setOverlayProgress(99 + ((offset + chunk.length) / outputSize) * 0.9, T.checking);
        }

        const blob = new Blob(chunks as BlobPart[], { type: "video/mp4" });
        return new File([blob], outputName, {
            type: "video/mp4",
            lastModified: Date.now()
        });
    } finally {
        if (activeJobId === jobId) activeJobId = null;
        try {
            await native.cleanupJob(jobId);
        } catch { }
    }
}

async function compressOne(file: File, limit: number, index: number, total: number) {
    const native = getNative();
    if (!IS_WEB && !native) throw new Error(NATIVE_UNAVAILABLE);

    const maxInputMB = Math.min(settings.store.maxInputMB, IS_WEB ? 500 : settings.store.maxInputMB);
    if (file.size > maxInputMB * MB) {
        throw new Error(T.tooLarge(Math.round(maxInputMB)));
    }

    showProgressOverlay(file, limit, index, total);

    const targetBytes = Math.max(100 * 1024, Math.floor(limit * 0.96));
    const outputName = outputNameFor(file.name);
    const controller = new AbortController();
    activeAbortController = controller;

    try {
        if (IS_WEB) {
            const labels: WebCompressionLabels = {
                loading: T.loading,
                reading: T.reading,
                analyzing: T.analyzing,
                compressing: T.compressing,
                checking: T.checking,
                retrying: T.retrying
            };

            return await compressInBrowser(file, {
                targetBytes,
                maxLongSide: settings.store.maxResolution,
                maxFps: settings.store.maxFps,
                audioKbps: settings.store.audioBitrate,
                outputName
            }, labels, (percent, status) => {
                setOverlayProgress(Math.min(99, percent), status);
            }, controller.signal);
        }

        return await compressWithNative(native!, file, targetBytes, outputName);
    } finally {
        if (activeAbortController === controller) activeAbortController = null;
        if (activeJobId) activeJobId = null;
    }
}

function fallbackDispatch(files: UploadItem[], channelId?: string) {
    if (!channelId) return;

    try {
        FluxDispatcher.dispatch({
            type: "UPLOAD_ATTACHMENT_ADD_FILES",
            channelId,
            files,
            draftType: CHANNEL_MESSAGE_DRAFT
        });
    } catch (error) {
        logger.error("Fallback upload dispatch failed", error);
    }
}

function verifyInjection(channelId: string | undefined, before: number, items: UploadItem[]) {
    if (!channelId || before < 0) return;

    setTimeout(() => {
        try {
            const after = getUploadCount(channelId);
            debug(`attach verify: channel=${channelId}, before=${before}, after=${after}`);
            if (after < 0 || after > before) return;

            logger.warn("The synthetic attach event did not add an upload, using the Flux fallback");
            fallbackDispatch(items, channelId);

            setTimeout(() => {
                const finalCount = getUploadCount(channelId);
                debug(`attach fallback verify: channel=${channelId}, before=${before}, after=${finalCount}`);
                if (finalCount <= before) {
                    showToast({ text: T.attachFailed, variant: "critical" });
                }
            }, 400);
        } catch (error) {
            logger.warn("Could not verify the attach event", error);
        }
    }, 600);
}

/**
 * Prefer Discord's own upload action. If it is unavailable (or did not add
 * anything), fall back to re-dispatching the original DOM event.
 */
function attachFilesToMessage(
    files: File[],
    channelId: string | undefined,
    before: number,
    inject: (files: File[]) => void
) {
    const items = toUploadItems(files);
    const addedDirectly = addFilesToDraft(items, channelId);
    let after = getUploadCount(channelId);
    debug(`attach: channel=${channelId}, before=${before}, after=${after}, direct=${addedDirectly}`);
    debugUploads(channelId);
    debugUploadsLater(channelId);

    if (addedDirectly && (before < 0 || after > before)) return;

    // The action creator lookup can fail or return an unexpected module.
    // Dispatching the store event directly is the next independent path.
    fallbackDispatch(items, channelId);
    after = getUploadCount(channelId);
    debug(`attach: after raw dispatch, after=${after}`);
    debugUploads(channelId);
    if (before < 0 || after > before) return;

    debug("attach: falling back to the DOM event");
    inject(files);
    verifyInjection(channelId, before, items);
}

async function runCompression(
    files: File[],
    limit: number,
    channelId: string | undefined,
    inject: (files: File[]) => void,
    resetInput?: () => void
) {
    if (busy) {
        showToast({ text: T.busy, variant: "critical" });
        return;
    }

    busy = true;
    cancelRequested = false;
    const before = getUploadCount(channelId);
    const targets = files.filter(file => isVideoFile(file) && file.size > limit);
    debug(`runCompression: channel=${channelId}, limit=${limit}, files=${files.map(file => `${file.name}:${file.size}`).join("|")}, before=${before}`);
    let savedFrom = 0;
    let savedTo = 0;

    try {
        const output: File[] = [];
        let done = 0;

        for (const file of files) {
            if (!isVideoFile(file) || file.size <= limit) {
                output.push(file);
                continue;
            }

            done++;
            const compressed = await compressOne(file, limit, done, targets.length);
            output.push(compressed);
            savedFrom += file.size;
            savedTo += compressed.size;
        }

        if (channelId && SelectedChannelStore.getChannelId() !== channelId) {
            throw new Error(T.channelChanged);
        }

        setOverlayProgress(100, T.attaching);
        await delay(350);

        if (cancelRequested) throw new Error("Cancelled");

        hideOverlayBeforeAttach();

        const targetChannelId = SelectedChannelStore.getChannelId() ?? channelId;
        attachFilesToMessage(output, targetChannelId, before, inject);
        resetInput?.();

        if (settings.store.showSuccessToast && savedFrom > 0) {
            const saved = Math.round((1 - savedTo / savedFrom) * 100);
            showToast({
                text: T.success(formatBytes(savedFrom), formatBytes(savedTo), saved),
                variant: "success"
            });
        }

        closeOverlaySoon(750);
    } catch (error) {
        if (cancelRequested) {
            resetInput?.();
            closeOverlay();
            return;
        }

        logger.error("Compression failed", error);
        const action = await showErrorOverlay(error);

        if (action === "attach") {
            const targetChannelId = SelectedChannelStore.getChannelId() ?? channelId;
            attachFilesToMessage(files, targetChannelId, before, inject);
        }

        resetInput?.();
    } finally {
        busy = false;
        activeJobId = null;
        cancelRequested = false;
    }
}

/* ------------------------------------------------------------------ */
/*  Re-injecting the compressed file into Discord                      */
/* ------------------------------------------------------------------ */

function makeInputInjector(input: HTMLInputElement, channelId?: string) {
    return (files: File[]) => {
        const target = input.isConnected
            ? input
            : document.querySelector<HTMLInputElement>('input[type="file"][multiple]');

        if (!target) {
            fallbackDispatch(toUploadItems(files), channelId);
            return;
        }

        try {
            const data = new DataTransfer();
            for (const file of files) data.items.add(file);

            injecting = true;
            target.files = data.files;
            target.dispatchEvent(new Event("change", { bubbles: true }));
        } catch (error) {
            logger.error("Could not put the compressed file into the file input", error);
            fallbackDispatch(toUploadItems(files), channelId);
        } finally {
            setTimeout(() => { injecting = false; }, 0);
        }
    };
}

function makeDropInjector(target: Element | null, x: number, y: number, channelId?: string) {
    return (files: File[]) => {
        const node = target?.isConnected
            ? target
            : document.elementFromPoint(x, y) ?? document.body;

        try {
            const data = new DataTransfer();
            for (const file of files) data.items.add(file);

            injecting = true;
            node.dispatchEvent(new DragEvent("drop", {
                bubbles: true,
                cancelable: true,
                composed: true,
                dataTransfer: data,
                clientX: x,
                clientY: y
            }));
        } catch (error) {
            logger.error("Could not dispatch the drop event", error);
            fallbackDispatch(toUploadItems(files), channelId);
        } finally {
            setTimeout(() => { injecting = false; }, 0);
        }
    };
}

function makePasteInjector(target: Element | null, text: string, channelId?: string) {
    return (files: File[]) => {
        let node = target?.isConnected && !target.closest("#ac-overlay") ? target : null;

        if (!node) {
            const active = document.activeElement;
            if (active instanceof Element && active.isConnected && !active.closest("#ac-overlay")) {
                node = active;
            }
        }

        node ??= document.querySelector<Element>('[role="textbox"][contenteditable="true"]')
            ?? document.body;

        try {
            const data = new DataTransfer();
            for (const file of files) data.items.add(file);
            if (text) data.setData("text/plain", text);

            injecting = true;
            node.dispatchEvent(new ClipboardEvent("paste", {
                bubbles: true,
                cancelable: true,
                composed: true,
                clipboardData: data
            }));
        } catch (error) {
            logger.error("Could not dispatch the paste event", error);
            fallbackDispatch(toUploadItems(files), channelId);
        } finally {
            setTimeout(() => { injecting = false; }, 0);
        }
    };
}

/* ------------------------------------------------------------------ */
/*  File selection interception                                        */
/* ------------------------------------------------------------------ */

function onFileChange(event: Event) {
    if (injecting) return;

    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
    if (input.accept && !/video|\*|\.(mp4|m4v|mov|webm|mkv|avi|wmv|flv|mpe?g|ts|mts|m2ts|3gp|ogv)/i.test(input.accept)) return;

    const files = input.files ? Array.from(input.files) : [];
    if (!files.length) return;

    const channelId = SelectedChannelStore.getChannelId();
    const limit = getLimitBytes(channelId);

    if (!files.some(file => isVideoFile(file) && file.size > limit)) return;

    debug(`fileChange: channel=${channelId}, limit=${limit}, files=${files.map(file => `${file.name}:${file.size}`).join("|")}`);

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const reset = () => {
        try { input.value = ""; } catch { }
    };

    void runCompression(files, limit, channelId, makeInputInjector(input, channelId), reset);
}

function onDrop(event: DragEvent) {
    if (injecting || !event.dataTransfer) return;

    const files = Array.from(event.dataTransfer.files);
    if (!files.length) return;

    const channelId = SelectedChannelStore.getChannelId();
    const limit = getLimitBytes(channelId);

    if (!files.some(file => isVideoFile(file) && file.size > limit)) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const target = event.target instanceof Element ? event.target : null;
    void runCompression(
        files,
        limit,
        channelId,
        makeDropInjector(target, event.clientX, event.clientY, channelId)
    );
}

function onPaste(event: ClipboardEvent) {
    if (injecting || !event.clipboardData) return;

    const files = Array.from(event.clipboardData.files);
    if (!files.length) return;

    const channelId = SelectedChannelStore.getChannelId();
    const limit = getLimitBytes(channelId);

    if (!files.some(file => isVideoFile(file) && file.size > limit)) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const target = event.target instanceof Element ? event.target : null;
    const text = event.clipboardData.getData("text/plain");
    void runCompression(files, limit, channelId, makePasteInjector(target, text, channelId));
}

function onOverlayKeyDown(event: KeyboardEvent) {
    if (!overlay || !overlayBlocking) return;

    if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        requestCancel();
        return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();
}

function onOverlayKeyUp(event: KeyboardEvent) {
    if (!overlay || !overlayBlocking) return;

    event.preventDefault();
    event.stopImmediatePropagation();
}

/* ------------------------------------------------------------------ */
/*  Plugin                                                             */
/* ------------------------------------------------------------------ */

export default definePlugin({
    name: "AutoCompress",
    description: "Compresses videos that are too large for Discord's upload limit before attaching them",
    authors: [{ name: "local", id: 0n }],
    tags: ["Media", "Utility"],
    enabledByDefault: true,
    settings,

    start() {
        const style = document.createElement("style");
        style.id = STYLE_ID;
        style.textContent = CSS;
        document.head.appendChild(style);

        document.addEventListener("change", onFileChange, true);
        document.addEventListener("drop", onDrop, true);
        document.addEventListener("paste", onPaste, true);
        document.addEventListener("keydown", onOverlayKeyDown, true);
        document.addEventListener("keyup", onOverlayKeyUp, true);

        if (IS_WEB) {
            logger.info("Using the ffmpeg.wasm browser backend");
            return;
        }

        const native = getNative();
        if (!native) {
            logger.error(NATIVE_UNAVAILABLE);
            return;
        }

        native.getStatus()
            .then(status => {
                if (status.ffmpeg) logger.info(`FFmpeg: ${status.version ?? status.ffmpeg}`);
                else logger.warn("FFmpeg was not found. Run Install.bat again.");
            })
            .catch(error => logger.warn("Could not check FFmpeg", error));
    },

    stop() {
        document.removeEventListener("change", onFileChange, true);
        document.removeEventListener("drop", onDrop, true);
        document.removeEventListener("paste", onPaste, true);
        document.removeEventListener("keydown", onOverlayKeyDown, true);
        document.removeEventListener("keyup", onOverlayKeyUp, true);

        cancelRequested = true;
        activeAbortController?.abort();
        activeAbortController = null;

        const native = getNative();
        if (native && activeJobId) {
            try {
                native.cancelJob(activeJobId).catch(() => { });
            } catch { }
        }

        activeJobId = null;
        busy = false;
        injecting = false;

        const resolve = errorResolver;
        errorResolver = null;
        closeOverlay();
        resolve?.("close");

        document.getElementById(STYLE_ID)?.remove();
    }
});
