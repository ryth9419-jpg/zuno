import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { FullScreenIcon, QuitFullScreenIcon } from "@/ui/icons";
import { cn } from "@/lib/utils";
import type { Track } from "../../datasource/types";
import { useOnline } from "../../internal/connectivity";
import { logInternalWarn } from "../../internal/logging";
import { useMusicVideoId } from "../../player/musicVideoLookup";
import { shallowEqual, usePlayerSelector } from "../../player/playerStore";
import { nudgeVideoOffsetMs, useMusicVideoEnabled, useVideoOffsetMs } from "../settings/musicVideo";
import { MusicVideoBackdrop } from "./MusicVideoBackdrop";

/** The playing song and its music video, if the setting is on and one was found. */
export function useCurrentMusicVideo(): { track: Track | null; videoId: string | null; isPlaying: boolean } {
  const { track, isPlaying } = usePlayerSelector(
    (player) => ({ track: player.currentTrack, isPlaying: player.status === "playing" }),
    shallowEqual,
  );
  const enabled = useMusicVideoEnabled();
  const online = useOnline();
  const videoId = useMusicVideoId(track, enabled && online);
  return { track, videoId: videoId ?? null, isPlaying };
}

/**
 * The music video in the page header, where the cover-art wash otherwise sits, plus a button
 * that opens it fullscreen. Renders nothing when there is no video, so the wash shows instead.
 */
export function HeaderMusicVideo({
  videoId,
  trackId,
  isPlaying,
  hidden,
}: {
  videoId: string | null;
  trackId: string | undefined;
  isPlaying: boolean;
  hidden?: boolean;
}) {
  const [fullscreen, setFullscreen] = useState(false);
  const closeFullscreen = useCallback(() => setFullscreen(false), []);

  if (!videoId || !trackId) return null;
  return (
    <>
      {!fullscreen && !hidden && (
        <>
          <span
            className="pointer-events-none absolute inset-x-0 top-0 h-[22rem] overflow-hidden rounded-tl-lg [mask-image:linear-gradient(to_bottom,black_55%,transparent)]"
            aria-hidden="true"
            data-fx="ambient"
          >
            <MusicVideoBackdrop key={videoId} videoId={videoId} trackId={trackId} isPlaying={isPlaying} />
          </span>
          <button
            type="button"
            aria-label="Watch the music video fullscreen"
            title="Watch fullscreen"
            onClick={() => setFullscreen(true)}
            className="absolute right-5 top-16 z-20 flex size-8 items-center justify-center rounded-full bg-black/45 text-white/90 backdrop-blur-sm transition-colors hover:bg-black/65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <FullScreenIcon size={16} aria-hidden="true" />
          </button>
        </>
      )}
      {fullscreen && (
        <MusicVideoFullscreen videoId={videoId} trackId={trackId} isPlaying={isPlaying} onClose={closeFullscreen} />
      )}
    </>
  );
}

/** The video over the whole screen, sharp and letterboxed, with this video's sync nudges. */
function MusicVideoFullscreen({
  videoId,
  trackId,
  isPlaying,
  onClose,
}: {
  videoId: string;
  trackId: string;
  isPlaying: boolean;
  onClose: () => void;
}) {
  const offsetMs = useVideoOffsetMs(videoId);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    const warn = (error: unknown) =>
      logInternalWarn("MusicVideoFullscreen.setFullscreen failed", { error: String(error) });
    void appWindow.setFullscreen(true).catch(warn);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      void appWindow.setFullscreen(false).catch(warn);
    };
  }, [onClose]);

  const nudge = (deltaMs: number) => nudgeVideoOffsetMs(videoId, deltaMs);
  const pill = "rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium text-white/90 hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return createPortal(
    <div className="group fixed inset-0 z-[200] bg-black" role="dialog" aria-label="Music video">
      <MusicVideoBackdrop videoId={videoId} trackId={trackId} isPlaying={isPlaying} fit="contain" blur={false} />
      <div
        className={cn(
          "absolute inset-x-0 bottom-0 flex items-center justify-between gap-3 bg-gradient-to-t from-black/80 to-transparent px-6 pb-5 pt-12",
          "opacity-0 transition-opacity duration-300 group-hover:opacity-100 focus-within:opacity-100",
        )}
      >
        <div className="flex items-center gap-1.5" aria-label="Video sync">
          <span className="mr-1 text-xs text-white/70">Sync</span>
          <button type="button" className={pill} onClick={() => nudge(-1000)} title="Video earlier by 1 s">−1s</button>
          <button type="button" className={pill} onClick={() => nudge(-100)} title="Video earlier by 0.1 s">−0.1s</button>
          <span className="min-w-14 text-center text-xs tabular-nums text-white/80">
            {offsetMs > 0 ? "+" : ""}{(offsetMs / 1000).toFixed(1)}s
          </span>
          <button type="button" className={pill} onClick={() => nudge(100)} title="Video later by 0.1 s">+0.1s</button>
          <button type="button" className={pill} onClick={() => nudge(1000)} title="Video later by 1 s">+1s</button>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Exit fullscreen"
          className="flex size-9 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <QuitFullScreenIcon size={18} aria-hidden="true" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
