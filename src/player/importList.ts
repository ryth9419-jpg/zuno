import type { Track } from "../datasource/types";
import { logInternalWarn } from "../internal/logging";
import { libraryController } from "./playerStore";

/**
 * "Import list" on the Downloads page: paste a list of songs as text, find each one on YouTube
 * Music, then download the ones you keep ticked.
 */

export type MatchQuality = "good" | "unsure" | "none";

export interface ImportLine {
  /** The line as pasted, tidied (numbering, bullets and times removed). */
  text: string;
  match: Track | null;
  quality: MatchQuality;
}

/** Splits pasted text into song lines: drops numbering, bullets, times and duplicates. */
export function parseSongList(text: string): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw
      // Numbering needs punctuation ("1.", "2)", "3 -"), so "99 Luftballons" keeps its number.
      .replace(/^\s*(?:\d{1,4}\s*[.):\]]\s*|\d{1,4}\s+-\s+|[-*•·▪►>]+\s*)/, "")
      .replace(/[([]?\b\d{1,2}:\d{2}(?::\d{2})?\b[)\]]?\s*$/, "")
      .replace(/\s+/g, " ")
      .replace(/["“”]/g, "")
      .trim();
    if (line.length < 2) continue;
    const key = line.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(line);
  }
  return lines;
}

/** Versions that aren't the song, unless the line asks for them. */
const VERSIONS = /\b(cover|karaoke|instrumental|live|remix|acoustic|slowed|sped up|nightcore|8d|reverb|tribute|piano version|lyrics?)\b/gi;
const STOP = new Set(["the", "a", "an", "and", "of", "by", "feat", "ft", "featuring", "with", "x", "vs", "official", "video", "audio", "song"]);

const words = (text: string) =>
  text.toLocaleLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .split(/[^\p{L}\p{N}']+/u)
    .map((word) => word.replace(/'/g, ""))
    .filter((word) => word && !STOP.has(word));

/** How much of the line the candidate covers (0-1), or -1 for the wrong version. */
function score(line: string, candidate: Track): number {
  const asked = new Set((line.match(VERSIONS) ?? []).map((word) => word.toLowerCase()));
  const candidateText = `${candidate.title} ${candidate.artist}`;
  for (const version of candidateText.match(VERSIONS) ?? []) {
    if (!asked.has(version.toLowerCase())) return -1;
  }
  const want = words(line);
  if (want.length === 0) return 0;
  const have = new Set(words(candidateText));
  const found = want.filter((word) => have.has(word)).length / want.length;
  // Every word of the candidate's title should be in the line, or it is a different song.
  const titleWords = words(candidate.title);
  const lineWords = new Set(want);
  const titleCovered = titleWords.length === 0
    ? 0
    : titleWords.filter((word) => lineWords.has(word)).length / titleWords.length;
  return found * 0.6 + titleCovered * 0.4;
}

async function findOne(text: string): Promise<ImportLine> {
  try {
    const results = await libraryController.searchCategory(text, "song");
    let best: Track | null = null;
    let bestScore = 0;
    for (const candidate of results.tracks.slice(0, 8)) {
      const value = score(text, candidate);
      // Equal scores keep the earlier result: YouTube's own ranking breaks ties.
      if (value > bestScore + 0.001) {
        best = candidate;
        bestScore = value;
      }
    }
    const quality: MatchQuality = !best || bestScore < 0.45 ? "none" : bestScore >= 0.8 ? "good" : "unsure";
    return { text, match: quality === "none" ? null : best, quality };
  } catch (error) {
    logInternalWarn("importList.search failed", { text, error: String(error).slice(0, 200) });
    return { text, match: null, quality: "none" };
  }
}

/**
 * Searches every line, a few at a time (gentle on YouTube), reporting each result as it lands.
 * Stops early when `signal` is aborted.
 */
export async function findSongs(
  lines: string[],
  onResult: (index: number, result: ImportLine) => void,
  signal: AbortSignal,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (!signal.aborted) {
      const index = next++;
      if (index >= lines.length) return;
      onResult(index, await findOne(lines[index]));
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}
