import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import { getAppSetting, setAppSetting } from "../internal/appSettings";
import { logInternalInfo, logInternalWarn } from "../internal/logging";
import { tauriFetch } from "../datasource/youtube/tauriFetch";
import {
  getMusicVideoSaveHeight,
  getMusicVideoSaveMaxBytes,
  getVideoOffsetMs,
  setVideoOffsetMs,
  usesMusicVideoSaving,
} from "../ui/settings/musicVideo";
import { dataSource } from "./playerStore";

/**
 * Saved music videos (#217).
 *
 * A streamed YouTube frame cannot be held in sync with the song: it buffers on its own, shows
 * its own play icon and blinks on every correction. So the first time a song with a video plays,
 * a small video-only copy (240p by default) is saved to disk, and from then on the backdrop plays
 * that file in a plain <video>, which follows the song closely. While the first copy downloads
 * the stream is shown, so there is still something to watch.
 *
 * Once a copy is saved, the song and the video's soundtrack are compared (their beat patterns)
 * to find how far apart they are: official videos often open with an intro or are a different
 * edit. That becomes the video's sync offset, unless one was already set by hand.
 */
const INDEX_KEY = "music-video-saved-index-v1";
const RETRY_FAILED_AFTER_MS = 60 * 60 * 1000;

interface SavedVideo {
  byteLength: number;
  mimeType: string;
  height?: number;
  /** The quality setting it was saved under; a higher setting later replaces it once. */
  wantedHeight?: number;
  savedAt: number;
  usedAt: number;
  /** Auto-sync has run for this video (whatever it found). */
  synced?: boolean;
}

type Index = Record<string, SavedVideo>;

let index: Index = {};
let loaded: Promise<void> | null = null;
const queue: Array<{ videoId: string; trackId: string }> = [];
let saving: string | null = null;
const failedAt = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function persist(): void {
  void setAppSetting(INDEX_KEY, index);
  changed();
}

/** Reads the index and reconciles it with the folder: files win. */
function load(): Promise<void> {
  loaded ??= (async () => {
    const stored = await getAppSetting<Index>(INDEX_KEY);
    const onDisk = await invoke<Array<{ videoId: string; byteLength: number }>>("music_video_list").catch(() => []);
    const next: Index = {};
    for (const { videoId, byteLength } of onDisk) {
      next[videoId] = stored?.[videoId] ?? {
        byteLength,
        mimeType: "video/webm",
        savedAt: Date.now(),
        usedAt: Date.now(),
      };
    }
    index = next;
    changed();
  })();
  return loaded;
}

export function getSavedVideo(videoId: string): SavedVideo | undefined {
  return index[videoId];
}

export function isSavingVideo(videoId: string): boolean {
  return saving === videoId || queue.some((item) => item.videoId === videoId);
}

export function videoSaveFailedRecently(videoId: string): boolean {
  const at = failedAt.get(videoId);
  return at !== undefined && Date.now() - at < RETRY_FAILED_AFTER_MS;
}

/** Queues a copy of `videoId` (the music video of `trackId`) unless it is saved already. */
export async function wantSavedVideo(videoId: string, trackId: string): Promise<void> {
  await load();
  if (!usesMusicVideoSaving() || isSavingVideo(videoId) || videoSaveFailedRecently(videoId)) return;
  // A copy saved under a lower quality setting is replaced once; it keeps playing meanwhile.
  const saved = index[videoId];
  if (saved && (saved.wantedHeight ?? saved.height ?? 0) >= getMusicVideoSaveHeight()) return;
  queue.push({ videoId, trackId });
  changed();
  void pump();
}

async function pump(): Promise<void> {
  if (saving || queue.length === 0) return;
  const { videoId, trackId } = queue.shift()!;
  saving = videoId;
  changed();
  const startedAt = Date.now();
  try {
    const wantedHeight = getMusicVideoSaveHeight();
    const file = await dataSource.resolveMusicVideoFile(videoId, wantedHeight);
    const byteLength = await invoke<number>("music_video_save", { url: file.url, videoId });
    const previous = index[videoId];
    index = {
      ...index,
      [videoId]: {
        byteLength,
        mimeType: file.mimeType,
        height: file.height,
        wantedHeight,
        savedAt: Date.now(),
        usedAt: Date.now(),
        // An upgrade keeps the sync already worked out for this video.
        synced: previous?.synced,
      },
    };
    persist();
    logInternalInfo("musicVideoCache.saved", {
      videoId,
      height: file.height ?? null,
      megabytes: Math.round(byteLength / 104857.6) / 10,
      seconds: Math.round((Date.now() - startedAt) / 1000),
    });
    void trim(videoId);
    if (videoId !== trackId) void autoSync(trackId, videoId);
  } catch (error) {
    failedAt.set(videoId, Date.now());
    logInternalWarn("musicVideoCache.save failed", { videoId, error: String(error).slice(0, 300) });
  } finally {
    saving = null;
    changed();
    setTimeout(() => void pump(), 1500);
  }
}

/** Least recently watched first, until the saved videos fit their limit. */
async function trim(keep: string): Promise<void> {
  const max = getMusicVideoSaveMaxBytes();
  let total = Object.values(index).reduce((sum, entry) => sum + entry.byteLength, 0);
  const oldestFirst = Object.entries(index).sort(([, left], [, right]) => left.usedAt - right.usedAt);
  for (const [videoId, entry] of oldestFirst) {
    if (total <= max) break;
    if (videoId === keep) continue;
    total -= entry.byteLength;
    await removeSavedVideo(videoId);
  }
}

export async function removeSavedVideo(videoId: string): Promise<void> {
  await invoke("music_video_remove", { videoId }).catch(() => {});
  const { [videoId]: _removed, ...rest } = index;
  index = rest;
  persist();
}

export async function removeAllSavedVideos(): Promise<void> {
  await load();
  for (const videoId of Object.keys(index)) await invoke("music_video_remove", { videoId }).catch(() => {});
  index = {};
  persist();
}

export async function savedVideoSource(videoId: string): Promise<string> {
  const entry = index[videoId];
  const source = await invoke<{ url: string }>("music_video_source", {
    videoId,
    mimeType: entry?.mimeType ?? "video/webm",
  });
  if (entry) {
    index = { ...index, [videoId]: { ...entry, usedAt: Date.now() } };
    void setAppSetting(INDEX_KEY, index);
  }
  return source.url;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Re-renders when anything about saved videos changes. */
export function useSavedVideosVersion(): number {
  useEffect(() => {
    void load();
  }, []);
  return useSyncExternalStore(subscribe, () => version, () => 0);
}

export function useSavedVideosTotal(): { count: number; bytes: number } {
  useSavedVideosVersion();
  const entries = Object.values(index);
  return { count: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.byteLength, 0) };
}

/**
 * How long to show the stream while the first copy saves; the copy is usually ready sooner,
 * and swapping to it then is seamless.
 */
export function useVideoSaveWaitOver(videoId: string, waitMs: number): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    setOver(false);
    const timer = setTimeout(() => setOver(true), waitMs);
    return () => clearTimeout(timer);
  }, [videoId, waitMs]);
  return over;
}

/* ------------------------------------------------------------------------------------------ */
/* Automatic sync                                                                             */
/* ------------------------------------------------------------------------------------------ */

/** Seconds per onset-envelope step. */
const HOP = 0.02;
/** Only this much of each track is compared; plenty to lock onto the beat. */
const COMPARE_SEC = 150;
const MAX_LAG_SEC = 40;
/** How far the best match must stand out from the rest before it is trusted. */
const MIN_CONFIDENCE = 3;
const aligning = new Set<string>();
let audioContext: AudioContext | null = null;

async function fetchSmallestAudio(id: string): Promise<AudioBuffer> {
  const file = await dataSource.resolveSmallestAudio(id);
  // An explicit range keeps googlevideo from cutting an unranged request off at ~1 MiB.
  const url = file.byteLength
    ? `${file.url}${file.url.includes("?") ? "&" : "?"}range=0-${file.byteLength - 1}`
    : file.url;
  const response = await tauriFetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  audioContext ??= new AudioContext();
  return audioContext.decodeAudioData(bytes);
}

/** How sharply loudness rises, every HOP seconds, normalised. Beats and hits stand out. */
function onsetEnvelope(buffer: AudioBuffer): Float32Array {
  const hop = Math.round(buffer.sampleRate * HOP);
  const length = Math.min(buffer.length, Math.round(buffer.sampleRate * COMPARE_SEC));
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
  const frames = Math.floor(length / hop);
  const envelope = new Float32Array(frames);
  let previous = 0;
  for (let frame = 0; frame < frames; frame++) {
    let sum = 0;
    const offset = frame * hop;
    for (let sample = 0; sample < hop; sample += 2) {
      let value = 0;
      for (const data of channels) value += data[offset + sample];
      sum += value * value;
    }
    const energy = Math.log(1e-6 + sum / (hop / 2));
    envelope[frame] = Math.max(0, energy - previous);
    previous = energy;
  }
  let mean = 0;
  for (const value of envelope) mean += value;
  mean /= frames || 1;
  let deviation = 0;
  for (let frame = 0; frame < frames; frame++) {
    envelope[frame] -= mean;
    deviation += envelope[frame] * envelope[frame];
  }
  deviation = Math.sqrt(deviation / (frames || 1)) || 1;
  for (let frame = 0; frame < frames; frame++) envelope[frame] /= deviation;
  return envelope;
}

/** Positive: the video's soundtrack runs that many seconds later than the song. */
function bestLag(song: Float32Array, video: Float32Array): { seconds: number; confidence: number } {
  const maxLag = Math.round(MAX_LAG_SEC / HOP);
  let best = 0;
  let bestScore = -Infinity;
  const scores: number[] = [];
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let sum = 0;
    let count = 0;
    const start = Math.max(0, -lag);
    const end = Math.min(song.length, video.length - lag);
    for (let frame = start; frame < end; frame++) {
      sum += song[frame] * video[frame + lag];
      count++;
    }
    if (count <= 500) continue;
    const score = sum / count;
    scores.push(score);
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  scores.sort((left, right) => left - right);
  const median = scores[Math.floor(scores.length / 2)] ?? 0;
  const spread = (scores[Math.floor(scores.length * 0.9)] ?? median) - median || 1e-6;
  return { seconds: best * HOP, confidence: (bestScore - median) / spread };
}

async function autoSync(trackId: string, videoId: string): Promise<void> {
  if (aligning.has(videoId) || index[videoId]?.synced) return;
  aligning.add(videoId);
  const startedAt = Date.now();
  try {
    const [song, video] = await Promise.all([fetchSmallestAudio(trackId), fetchSmallestAudio(videoId)]);
    const result = bestLag(onsetEnvelope(song), onsetEnvelope(video));
    const manual = getVideoOffsetMs(videoId) !== 0;
    const applied = !manual && result.confidence >= MIN_CONFIDENCE;
    // A video whose soundtrack is later must play ahead: its offset is the opposite sign.
    if (applied) setVideoOffsetMs(videoId, -Math.round(result.seconds * 1000));
    const entry = index[videoId];
    if (entry) {
      index = { ...index, [videoId]: { ...entry, synced: true } };
      persist();
    }
    logInternalInfo("musicVideoCache.autoSync", {
      trackId,
      videoId,
      offsetSec: Math.round(result.seconds * 100) / 100,
      confidence: Math.round(result.confidence * 10) / 10,
      applied: manual ? "kept the manual offset" : applied,
      seconds: Math.round((Date.now() - startedAt) / 1000),
    });
  } catch (error) {
    logInternalWarn("musicVideoCache.autoSync failed", { trackId, videoId, error: String(error).slice(0, 300) });
  } finally {
    aligning.delete(videoId);
  }
}
