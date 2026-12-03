import { useSyncExternalStore } from "react";
import { logInternalWarn } from "../internal/logging";
import { getAppSetting, setAppSetting } from "../internal/appSettings";

/**
 * How often, and when last, each song was played. For the Downloads page's "Most played" /
 * "Recently played" sorts and for auto-download.
 *
 * Separate from playHistory on purpose: that log is capped at 500 entries, so a song played
 * every day for a year would show only its last few hundred plays there.
 */
const STORAGE_KEY = "zuno.play-stats.v1";

export interface PlayStat {
  /** Plays counted. */
  plays: number;
  /** Last played, epoch ms. */
  lastPlayedAt: number;
}

type Stats = Record<string, PlayStat>;

/** A replay this soon after the last counted play is the same listen (seek to 0, restart). */
const SAME_LISTEN_MS = 60_000;
const listeners = new Set<() => void>();
let stats: Stats = {};
let loaded = false;

function isStats(value: unknown): value is Stats {
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).every((entry) =>
    typeof entry === "object" && entry !== null
    && Number.isFinite((entry as PlayStat).plays)
    && Number.isFinite((entry as PlayStat).lastPlayedAt));
}

function load(): Stats {
  if (loaded || typeof window === "undefined") return stats;
  loaded = true;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (isStats(parsed)) stats = parsed;
  } catch (error) {
    logInternalWarn("playStats.load failed", { error: String(error) });
  }
  return stats;
}

function save(next: Stats): void {
  stats = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch (error) {
    logInternalWarn("playStats.save failed", { error: String(error) });
  }
  void setAppSetting(STORAGE_KEY, next);
  for (const listener of listeners) listener();
}

/** Restores the counts from durable storage, which survives a cleared webview profile. */
export async function hydratePlayStats(): Promise<void> {
  const stored = await getAppSetting<unknown>(STORAGE_KEY);
  const local = load();
  if (isStats(stored) && Object.keys(stored).length >= Object.keys(local).length) {
    save(stored);
  } else if (Object.keys(local).length > 0) {
    void setAppSetting(STORAGE_KEY, local);
  }
}

export function recordPlayStat(trackId: string): PlayStat {
  const now = Date.now();
  const previous = load()[trackId];
  const repeat = previous && now - previous.lastPlayedAt < SAME_LISTEN_MS;
  const next: PlayStat = {
    plays: (previous?.plays ?? 0) + (repeat ? 0 : 1),
    lastPlayedAt: now,
  };
  save({ ...stats, [trackId]: next });
  return next;
}

export function getPlayStat(trackId: string): PlayStat | undefined {
  return load()[trackId];
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePlayStats(): Stats {
  return useSyncExternalStore(subscribe, load, load);
}
