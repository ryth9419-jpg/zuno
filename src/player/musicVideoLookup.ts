import { useEffect, useState } from "react";
import type { Track } from "../datasource/types";
import { getCachedJson, setCachedJson } from "../internal/cache";
import { logInternalInfo, logInternalWarn } from "../internal/logging";
import { libraryController } from "./playerStore";

/**
 * Finds the music video for a song.
 *
 * A YouTube Music *song* id plays as a still of the cover art, so the backdrop needs the
 * separate video upload. Searched once per song and cached: a found video for good, "none"
 * for a day (a video may be uploaded later, or the search may simply have failed).
 */
const CACHE_PREFIX = "music-video:lookup:v1:";
const MISS_TTL_MS = 24 * 60 * 60 * 1000;

interface CachedLookup {
  videoId: string | null;
  at: number;
}

/** Uploads that are about the song rather than its video. */
const NOT_THE_VIDEO = /\b(lyrics?|lyric video|visuali[sz]er|cover|karaoke|instrumental|reaction|live|8d|slowed|sped up|nightcore|remix|tutorial|lesson|audio)\b/i;

const normalize = (text: string) =>
  text.toLocaleLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)|\[.*?\]|feat\..*$|ft\..*$/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function score(track: Track, candidate: Track): number {
  const wantTitle = normalize(track.title);
  const title = normalize(candidate.title);
  if (!wantTitle || !title.includes(wantTitle)) return -1;
  // A word like "live" in the song's own title is fine; one only in the upload's title is not.
  const extra = candidate.title.match(NOT_THE_VIDEO)?.[0];
  if (extra && !new RegExp(`\\b${extra}\\b`, "i").test(track.title)) return -1;

  let points = 1;
  const artist = normalize(track.artist);
  if (artist && (normalize(candidate.artist).includes(artist) || title.includes(artist))) points += 2;
  if (/official (music )?video|\bm\/?v\b/i.test(candidate.title)) points += 2;
  if (track.durationSec && candidate.durationSec) {
    // Official videos often carry an intro or outro, so a longer video is fine; a shorter one is a cut.
    const difference = candidate.durationSec - track.durationSec;
    if (difference < -8 || difference > 120) return -1;
    if (Math.abs(difference) <= 5) points += 2;
  }
  return points;
}

export async function findMusicVideoId(track: Track): Promise<string | null> {
  const key = CACHE_PREFIX + track.id;
  const cached = await getCachedJson<CachedLookup>(key);
  if (cached && (cached.videoId || Date.now() - cached.at < MISS_TTL_MS)) return cached.videoId;

  let videoId: string | null = null;
  try {
    const results = await libraryController.searchCategory(`${track.artist} ${track.title}`, "video");
    let best = 0;
    for (const candidate of results.tracks.slice(0, 10)) {
      const points = score(track, candidate);
      if (points > best) {
        best = points;
        videoId = candidate.id;
      }
    }
    logInternalInfo("musicVideoLookup", { trackId: track.id, videoId, candidates: results.tracks.length });
  } catch (error) {
    logInternalWarn("musicVideoLookup failed", { trackId: track.id, error: String(error) });
    return null;
  }
  await setCachedJson(key, { videoId, at: Date.now() } satisfies CachedLookup);
  return videoId;
}

/** The music video for `track`: undefined while looking, null when it has none. */
export function useMusicVideoId(track: Track | null, enabled: boolean): string | null | undefined {
  const [result, setResult] = useState<{ trackId: string; videoId: string | null } | null>(null);
  const trackId = enabled && track && track.source !== "local" ? track.id : null;

  useEffect(() => {
    if (!trackId || !track) return;
    let active = true;
    void findMusicVideoId(track).then((videoId) => {
      if (active) setResult({ trackId, videoId });
    });
    return () => {
      active = false;
    };
    // The track object changes identity on every player update; the id is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackId]);

  if (!trackId) return null;
  return result?.trackId === trackId ? result.videoId : undefined;
}
