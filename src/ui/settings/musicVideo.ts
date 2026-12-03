import { useSyncExternalStore } from "react";
import {
  hydrateLocalBooleanSetting,
  hydrateLocalJsonSetting,
  readLocalBooleanSetting,
  readLocalJsonSetting,
  writeLocalBooleanSetting,
  writeLocalJsonSetting,
} from "../../internal/durableLocalSetting";

/**
 * The song's music video, muted, in the header of every page and behind the lyrics (#217).
 * On in this build, and sharp (unblurred) unless you turn blur on.
 */
const ENABLED_KEY = "music-video-background";
const BLUR_KEY = "music-video-blur";
const OFFSET_KEY = "music-video-offset-ms";
/** Per-video nudges from the fullscreen Sync buttons: intros make each video differ. */
const PER_VIDEO_KEY = "music-video-offsets-by-id";
export const MAX_PER_VIDEO_OFFSET_MS = 60_000;
/** Save a small copy of each video to disk, so it plays in sync (and offline). */
const SAVE_KEY = "music-video-save";
const SAVE_HEIGHT_KEY = "music-video-save-height";
const SAVE_MAX_KEY = "music-video-save-max-bytes";
export const VIDEO_SAVE_HEIGHTS = [240, 360, 480, 720, 1080] as const;
export const VIDEO_SAVE_LIMITS = [2, 5, 10, 20, 50, 100].map((gigabytes) => gigabytes * 1024 ** 3);
/*
 * Saved once and played from disk from then on, so a sharp copy costs data only the first time.
 * 720p is sharp in the header and fullscreen alike; 1080p is there for those who want it.
 */
const DEFAULT_SAVE_HEIGHT = 720;
const DEFAULT_SAVE_MAX = 20 * 1024 ** 3;
const CHANGE_EVENT = "music-video-change";
export const MAX_VIDEO_OFFSET_MS = 2000;

const isOffset = (value: unknown): value is number =>
  typeof value === "number" && Math.abs(value) <= MAX_VIDEO_OFFSET_MS;
const isOffsetMap = (value: unknown): value is Record<string, number> =>
  typeof value === "object" && value !== null
  && Object.values(value).every((entry) => typeof entry === "number" && Number.isFinite(entry));
const isHeight = (value: unknown): value is number =>
  typeof value === "number" && (VIDEO_SAVE_HEIGHTS as readonly number[]).includes(value);
const isLimit = (value: unknown): value is number =>
  typeof value === "number" && VIDEO_SAVE_LIMITS.includes(value);
export const usesMusicVideoSaving = () => readLocalBooleanSetting(SAVE_KEY, true);
export const getMusicVideoSaveHeight = () => readLocalJsonSetting(SAVE_HEIGHT_KEY, isHeight) ?? DEFAULT_SAVE_HEIGHT;
export const getMusicVideoSaveMaxBytes = () => readLocalJsonSetting(SAVE_MAX_KEY, isLimit) ?? DEFAULT_SAVE_MAX;
const readEnabled = () => readLocalBooleanSetting(ENABLED_KEY, true);
const readBlur = () => readLocalBooleanSetting(BLUR_KEY, false);
/** Positive shows the video later than the audio. */
export const getMusicVideoOffsetMs = () => readLocalJsonSetting(OFFSET_KEY, isOffset) ?? 0;
/** This video's own nudge, on top of the global offset. */
export const getVideoOffsetMs = (videoId: string) =>
  readLocalJsonSetting(PER_VIDEO_KEY, isOffsetMap)?.[videoId] ?? 0;
/** Everything to apply for one video. */
export const getTotalVideoOffsetMs = (videoId: string) => getMusicVideoOffsetMs() + getVideoOffsetMs(videoId);

export function setVideoOffsetMs(videoId: string, offsetMs: number): number {
  const all = readLocalJsonSetting(PER_VIDEO_KEY, isOffsetMap) ?? {};
  const next = Math.max(-MAX_PER_VIDEO_OFFSET_MS, Math.min(MAX_PER_VIDEO_OFFSET_MS, Math.round(offsetMs)));
  const { [videoId]: _previous, ...rest } = all;
  writeLocalJsonSetting(PER_VIDEO_KEY, next === 0 ? rest : { ...rest, [videoId]: next });
  window.dispatchEvent(new Event(CHANGE_EVENT));
  return next;
}

export const nudgeVideoOffsetMs = (videoId: string, deltaMs: number) =>
  setVideoOffsetMs(videoId, getVideoOffsetMs(videoId) + deltaMs);

export const setMusicVideoSaving = (enabled: boolean) => writeLocalBooleanSetting(SAVE_KEY, enabled, CHANGE_EVENT);
export function setMusicVideoSaveHeight(height: number): void {
  writeLocalJsonSetting(SAVE_HEIGHT_KEY, height);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}
export function setMusicVideoSaveMaxBytes(bytes: number): void {
  writeLocalJsonSetting(SAVE_MAX_KEY, bytes);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(callback: () => void) {
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export const setMusicVideoEnabled = (enabled: boolean) =>
  writeLocalBooleanSetting(ENABLED_KEY, enabled, CHANGE_EVENT);
export const setMusicVideoBlur = (blur: boolean) => writeLocalBooleanSetting(BLUR_KEY, blur, CHANGE_EVENT);

export function setMusicVideoOffsetMs(offsetMs: number): void {
  writeLocalJsonSetting(OFFSET_KEY, Math.max(-MAX_VIDEO_OFFSET_MS, Math.min(MAX_VIDEO_OFFSET_MS, offsetMs)));
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export async function hydrateMusicVideoSettings(): Promise<void> {
  await Promise.all([
    hydrateLocalBooleanSetting(ENABLED_KEY, true, CHANGE_EVENT),
    hydrateLocalBooleanSetting(BLUR_KEY, false, CHANGE_EVENT),
    hydrateLocalJsonSetting(OFFSET_KEY, isOffset),
    hydrateLocalJsonSetting(PER_VIDEO_KEY, isOffsetMap),
    hydrateLocalBooleanSetting(SAVE_KEY, true, CHANGE_EVENT),
    hydrateLocalJsonSetting(SAVE_HEIGHT_KEY, isHeight),
    hydrateLocalJsonSetting(SAVE_MAX_KEY, isLimit),
  ]);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export const useMusicVideoEnabled = () => useSyncExternalStore(subscribe, readEnabled, () => true);
export const useMusicVideoBlur = () => useSyncExternalStore(subscribe, readBlur, () => false);
export const useVideoOffsetMs = (videoId: string) =>
  useSyncExternalStore(subscribe, () => getVideoOffsetMs(videoId), () => 0);
export const useMusicVideoOffsetMs = () => useSyncExternalStore(subscribe, getMusicVideoOffsetMs, () => 0);
export const useMusicVideoSaving = () => useSyncExternalStore(subscribe, usesMusicVideoSaving, () => true);
export const useMusicVideoSaveHeight = () =>
  useSyncExternalStore(subscribe, getMusicVideoSaveHeight, () => DEFAULT_SAVE_HEIGHT);
export const useMusicVideoSaveMaxBytes = () =>
  useSyncExternalStore(subscribe, getMusicVideoSaveMaxBytes, () => DEFAULT_SAVE_MAX);
