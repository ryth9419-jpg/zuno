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
const CHANGE_EVENT = "music-video-change";
export const MAX_VIDEO_OFFSET_MS = 2000;

const isOffset = (value: unknown): value is number =>
  typeof value === "number" && Math.abs(value) <= MAX_VIDEO_OFFSET_MS;
const isOffsetMap = (value: unknown): value is Record<string, number> =>
  typeof value === "object" && value !== null
  && Object.values(value).every((entry) => typeof entry === "number" && Number.isFinite(entry));
const readEnabled = () => readLocalBooleanSetting(ENABLED_KEY, true);
const readBlur = () => readLocalBooleanSetting(BLUR_KEY, false);
/** Positive shows the video later than the audio. */
export const getMusicVideoOffsetMs = () => readLocalJsonSetting(OFFSET_KEY, isOffset) ?? 0;
/** This video's own nudge, on top of the global offset. */
export const getVideoOffsetMs = (videoId: string) =>
  readLocalJsonSetting(PER_VIDEO_KEY, isOffsetMap)?.[videoId] ?? 0;
/** Everything to apply for one video. */
export const getTotalVideoOffsetMs = (videoId: string) => getMusicVideoOffsetMs() + getVideoOffsetMs(videoId);

export function nudgeVideoOffsetMs(videoId: string, deltaMs: number): number {
  const all = readLocalJsonSetting(PER_VIDEO_KEY, isOffsetMap) ?? {};
  const next = Math.max(-MAX_PER_VIDEO_OFFSET_MS, Math.min(MAX_PER_VIDEO_OFFSET_MS, (all[videoId] ?? 0) + deltaMs));
  const { [videoId]: _previous, ...rest } = all;
  writeLocalJsonSetting(PER_VIDEO_KEY, next === 0 ? rest : { ...rest, [videoId]: next });
  window.dispatchEvent(new Event(CHANGE_EVENT));
  return next;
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
  ]);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export const useMusicVideoEnabled = () => useSyncExternalStore(subscribe, readEnabled, () => true);
export const useMusicVideoBlur = () => useSyncExternalStore(subscribe, readBlur, () => false);
export const useVideoOffsetMs = (videoId: string) =>
  useSyncExternalStore(subscribe, () => getVideoOffsetMs(videoId), () => 0);
export const useMusicVideoOffsetMs = () => useSyncExternalStore(subscribe, getMusicVideoOffsetMs, () => 0);
