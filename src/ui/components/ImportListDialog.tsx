import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { CloseIcon } from "@/ui/icons";
import { findSongs, parseSongList, type ImportLine } from "../../player/importList";
import { getOfflineStatus, queueDownloads } from "../../player/offlineStore";

/**
 * Paste a list of songs, see what each line matched, untick any wrong ones, download the rest.
 * Good matches start ticked; unsure ones start unticked so you look at them first.
 */
export function ImportListDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const [lines, setLines] = useState<string[] | null>(null);
  const [results, setResults] = useState<(ImportLine | null)[]>([]);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [queuedCount, setQueuedCount] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pasted = useMemo(() => parseSongList(text), [text]);
  const done = results.filter(Boolean).length;
  const searching = lines !== null && done < lines.length;

  const start = () => {
    if (pasted.length === 0) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLines(pasted);
    setResults(pasted.map(() => null));
    setTicked(new Set());
    setQueuedCount(null);
    void findSongs(pasted, (index, result) => {
      setResults((previous) => {
        const next = previous.slice();
        next[index] = result;
        return next;
      });
      if (result.quality === "good" && result.match && getOfflineStatus(result.match.id) === "absent") {
        setTicked((previous) => new Set(previous).add(index));
      }
    }, controller.signal);
  };

  /** Searches the missing lines again (YouTube may have refused them the first time). */
  const retryMissing = () => {
    if (!lines) return;
    const missing = lines.map((_, index) => index).filter((index) => results[index]?.quality === "none");
    if (missing.length === 0) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setResults((previous) => previous.map((result, index) => (missing.includes(index) ? null : result)));
    void findSongs(missing.map((index) => lines[index]), (position, result) => {
      const index = missing[position];
      setResults((previous) => {
        const next = previous.slice();
        next[index] = result;
        return next;
      });
      if (result.quality === "good" && result.match && getOfflineStatus(result.match.id) === "absent") {
        setTicked((previous) => new Set(previous).add(index));
      }
    }, controller.signal);
  };

  const toggle = (index: number) =>
    setTicked((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  const download = () => {
    const tracks = [...ticked]
      .map((index) => results[index]?.match)
      .filter((track): track is NonNullable<typeof track> => Boolean(track));
    const unique = [...new Map(tracks.map((track) => [track.id, track])).values()];
    queueDownloads(unique);
    setQueuedCount(unique.length);
    setTicked(new Set());
  };

  const counts = {
    good: results.filter((result) => result?.quality === "good").length,
    unsure: results.filter((result) => result?.quality === "unsure").length,
    none: results.filter((result) => result?.quality === "none").length,
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-background/80 p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Import a list of songs"
        className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold">Import a list of songs</h2>
            <p className="text-sm text-muted-foreground">
              {lines === null
                ? "Paste one song per line, like “Tom Petty - Free Fallin'”."
                : searching
                  ? `Finding songs… ${done} of ${lines.length}`
                  : `${counts.good} found · ${counts.unsure} unsure · ${counts.none} not found`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex size-9 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <CloseIcon size={18} />
          </button>
        </div>

        {lines === null ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 p-5">
            <textarea
              autoFocus
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder={"Tom Petty - Free Fallin'\nBillie Jean by Michael Jackson\n1. Funkytown\n…"}
              className="min-h-64 flex-1 resize-none rounded-xl border border-border bg-background p-3 text-sm outline-none focus:ring-2 focus:ring-ring"
            />
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-muted-foreground">
                {pasted.length} {pasted.length === 1 ? "song" : "songs"}
              </span>
              <button
                type="button"
                disabled={pasted.length === 0}
                onClick={start}
                className="rounded-full bg-primary px-5 py-2 text-sm font-medium text-primary-foreground disabled:opacity-40"
              >
                Find songs
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
              {lines.map((line, index) => {
                const result = results[index];
                const match = result?.match;
                const status = match ? getOfflineStatus(match.id) : "absent";
                const owned = status === "ready";
                return (
                  <label
                    key={`${index}:${line}`}
                    className={cn(
                      "flex items-center gap-3 rounded-xl px-3 py-2",
                      match && !owned && "cursor-pointer hover:bg-muted/50",
                    )}
                  >
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-primary"
                      disabled={!match || owned}
                      checked={ticked.has(index)}
                      onChange={() => toggle(index)}
                    />
                    {match?.artworkUrl ? (
                      <img src={match.artworkUrl} alt="" className="size-10 shrink-0 rounded-md object-cover" loading="lazy" />
                    ) : (
                      <div className="size-10 shrink-0 rounded-md bg-muted" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">
                        {result === null ? line : match ? match.title : line}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {result === null
                          ? "Searching…"
                          : match
                            ? `${match.artist}${result.quality === "unsure" ? ` · for “${line}”` : ""}`
                            : "Not found"}
                      </div>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
                        result === null && "text-muted-foreground",
                        owned && "bg-primary/15 text-primary",
                        !owned && result?.quality === "good" && "bg-muted text-muted-foreground",
                        !owned && result?.quality === "unsure" && "bg-amber-500/15 text-amber-500",
                        result?.quality === "none" && "bg-destructive/15 text-destructive",
                      )}
                    >
                      {result === null ? "" : owned ? "Downloaded" : result.quality === "good" ? "Found" : result.quality === "unsure" ? "Check" : "Missing"}
                    </span>
                  </label>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-4">
              <button
                type="button"
                onClick={() => {
                  abortRef.current?.abort();
                  setLines(null);
                  setResults([]);
                }}
                className="rounded-full bg-muted px-4 py-2 text-sm font-medium text-foreground"
              >
                Edit list
              </button>
              {!searching && counts.none > 0 ? (
                <button
                  type="button"
                  onClick={retryMissing}
                  className="rounded-full bg-muted px-4 py-2 text-sm font-medium text-foreground"
                >
                  Retry {counts.none} missing
                </button>
              ) : (
                <span className="text-sm text-muted-foreground">
                  {queuedCount !== null ? `${queuedCount} added to downloads` : ""}
                </span>
              )}
              <button
                type="button"
                disabled={ticked.size === 0}
                onClick={download}
                className="rounded-full bg-primary px-5 py-2 text-sm font-medium text-primary-foreground disabled:opacity-40"
              >
                Download {ticked.size} {ticked.size === 1 ? "song" : "songs"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
