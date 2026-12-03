import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { loadYouTubeIframeApi, type YouTubePlayer } from "../../player/AudioEngine";
import { playerController } from "../../player/playerStore";
import { logInternalWarn } from "../../internal/logging";
import { getTotalVideoOffsetMs, useMusicVideoBlur } from "../settings/musicVideo";

/** Further apart than this and the video is seeked back to the audio. */
const MAX_DRIFT_SEC = 0.35;
const SYNC_INTERVAL_MS = 500;
/*
 * Every seek (and every playback-rate change) flushes the video pipeline, which on WebKitGTK
 * shows as a black blink. So a drift is corrected at most this often, and the rate is only
 * touched when it actually changed.
 */
const MIN_SEEK_GAP_MS = 4000;
const PLAYING = 1;

/**
 * The song's video, muted, following the audio (#217).
 *
 * Its own player rather than the audio engine's: the sound keeps coming from whichever engine
 * plays it, and this only ever seeks to match. `cover` crops 16:9 to fill like a cover image;
 * `contain` letterboxes, for fullscreen.
 */
export function MusicVideoBackdrop({
  videoId,
  isPlaying,
  fit = "cover",
  blur: blurOverride,
  className,
}: {
  videoId: string;
  isPlaying: boolean;
  fit?: "cover" | "contain";
  /** Forces blur on or off; otherwise the setting decides. */
  blur?: boolean;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YouTubePlayer | null>(null);
  const lastSeekRef = useRef(0);
  const lastRateRef = useRef(1);
  // Hidden until it is really playing, so YouTube's own play button and loading frame never show.
  const [visible, setVisible] = useState(false);
  const blurSetting = useMusicVideoBlur();
  const blur = blurOverride ?? blurSetting;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let player: YouTubePlayer | null = null;
    const target = document.createElement("div");
    host.appendChild(target);
    setVisible(false);

    loadYouTubeIframeApi()
      .then(() => {
        if (cancelled || !window.YT?.Player) return;
        player = new window.YT.Player(target, {
          width: 1280,
          height: 720,
          videoId,
          playerVars: {
            autoplay: 1,
            controls: 0,
            disablekb: 1,
            fs: 0,
            iv_load_policy: 3,
            modestbranding: 1,
            mute: 1,
            origin: window.location.origin,
            playsinline: 1,
            rel: 0,
          },
          events: {
            onReady: () => {
              player?.mute();
              playerRef.current = player;
              lastRateRef.current = 1;
            },
            onStateChange: (event) => {
              if (event.data === PLAYING) setVisible(true);
            },
            // A video that refuses to embed just leaves the backdrop empty.
            onError: () => setVisible(false),
          },
        });
      })
      .catch((error: unknown) => logInternalWarn("MusicVideoBackdrop load failed", { error: String(error) }));

    return () => {
      cancelled = true;
      player?.destroy();
      playerRef.current = null;
      host.replaceChildren();
    };
  }, [videoId]);

  useEffect(() => {
    const sync = () => {
      const player = playerRef.current;
      if (!player) return;
      if (!isPlaying) {
        if (player.getPlayerState() === PLAYING) player.pauseVideo();
        return;
      }
      const rate = playerController.getPlaybackRate();
      if (rate !== lastRateRef.current) {
        lastRateRef.current = rate;
        player.setPlaybackRate?.(rate);
      }
      const position = playerController.getCurrentTime() - getTotalVideoOffsetMs(videoId) / 1000;
      const now = Date.now();
      if (
        position >= 0
        && Math.abs(player.getCurrentTime() - position) > MAX_DRIFT_SEC
        && now - lastSeekRef.current > MIN_SEEK_GAP_MS
      ) {
        lastSeekRef.current = now;
        player.seekTo(position, true);
      }
      if (player.getPlayerState() !== PLAYING) player.playVideo();
    };
    sync();
    const intervalId = window.setInterval(sync, SYNC_INTERVAL_MS);
    // An offset change (the Sync buttons) should land at once, not after the seek gap.
    const resync = () => {
      lastSeekRef.current = 0;
      sync();
    };
    window.addEventListener("music-video-change", resync);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("music-video-change", resync);
    };
  }, [isPlaying, videoId]);

  return (
    <div
      ref={hostRef}
      className={cn(
        "absolute left-1/2 top-1/2 aspect-video -translate-x-1/2 -translate-y-1/2 transition-opacity duration-500 [&_iframe]:size-full [&_iframe]:pointer-events-none",
        // YouTube letterboxes inside its own frame, so `contain` just fills the box.
        fit === "cover" ? "min-h-full min-w-full" : "size-full",
        blur && "scale-110 blur-2xl",
        visible ? "opacity-100" : "opacity-0",
        className,
      )}
    />
  );
}
