import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { loadYouTubeIframeApi, type YouTubePlayer } from "../../player/AudioEngine";
import { playerController } from "../../player/playerStore";
import { logInternalWarn } from "../../internal/logging";
import { getTotalVideoOffsetMs, useMusicVideoBlur, useMusicVideoSaving } from "../settings/musicVideo";
import {
  getSavedVideo,
  savedVideoSource,
  useSavedVideosVersion,
  useVideoSaveWaitOver,
  videoSaveFailedRecently,
  wantSavedVideo,
} from "../../player/musicVideoCache";

/** How long to wait for the first saved copy before falling back to streaming. */
const SAVE_WAIT_MS = 25_000;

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

interface BackdropProps {
  videoId: string;
  /** The song the video belongs to: auto-sync compares the two. */
  trackId: string;
  isPlaying: boolean;
  fit?: "cover" | "contain";
  /** Forces blur on or off; otherwise the setting decides. */
  blur?: boolean;
  className?: string;
}

/**
 * The song's video, muted, following the audio (#217).
 *
 * Plays the saved copy from disk when there is one (see musicVideoCache): it follows the song
 * closely and shows no YouTube controls. The first time, it waits a little for that copy to
 * save, then streams instead if saving is off, failed or slow. `cover` crops 16:9 to fill like
 * a cover image; `contain` letterboxes, for fullscreen.
 */
export function MusicVideoBackdrop(props: BackdropProps) {
  useSavedVideosVersion();
  const saving = useMusicVideoSaving();
  const waitOver = useVideoSaveWaitOver(props.videoId, SAVE_WAIT_MS);
  const saved = getSavedVideo(props.videoId);
  const [fileFailed, setFileFailed] = useState<string | null>(null);

  useEffect(() => {
    if (saving) void wantSavedVideo(props.videoId, props.trackId);
  }, [saving, props.videoId, props.trackId]);

  if (saved && fileFailed !== props.videoId) {
    return <FilePlayer {...props} onFailed={() => setFileFailed(props.videoId)} />;
  }
  if (saving && !waitOver && !videoSaveFailedRecently(props.videoId) && fileFailed !== props.videoId) return null;
  return <StreamPlayer {...props} />;
}

function backdropClass(fit: "cover" | "contain", blur: boolean, visible: boolean, className?: string) {
  return cn(
    "absolute left-1/2 top-1/2 aspect-video -translate-x-1/2 -translate-y-1/2 transition-opacity duration-500 [&_iframe]:size-full [&_iframe]:pointer-events-none",
    // YouTube letterboxes inside its own frame, so `contain` just fills the box.
    fit === "cover" ? "min-h-full min-w-full" : "size-full",
    blur && "scale-110 blur-2xl",
    visible ? "opacity-100" : "opacity-0",
    className,
  );
}

/** Where the video should be for the song's current position; negative while the song's intro runs. */
function videoTarget(videoId: string): number {
  return playerController.getCurrentTime() - getTotalVideoOffsetMs(videoId) / 1000;
}

/** The saved copy in a plain <video>: no YouTube chrome, and seeks are cheap and exact. */
function FilePlayer({
  videoId,
  isPlaying,
  fit = "cover",
  blur: blurOverride,
  className,
  onFailed,
}: BackdropProps & { onFailed: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const lastSeekRef = useRef(0);
  const [visible, setVisible] = useState(false);
  const blurSetting = useMusicVideoBlur();
  const blur = blurOverride ?? blurSetting;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    setVisible(false);
    savedVideoSource(videoId)
      .then((url) => {
        if (cancelled) return;
        video.src = url;
      })
      .catch((error: unknown) => {
        logInternalWarn("MusicVideoBackdrop saved copy unavailable", { videoId, error: String(error) });
        if (!cancelled) onFailed();
      });
    return () => {
      cancelled = true;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
    // onFailed is a fresh closure every render; the video id is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId]);

  useEffect(() => {
    const sync = () => {
      const video = videoRef.current;
      if (!video || video.readyState < 1) return;
      const rate = playerController.getPlaybackRate();
      if (video.playbackRate !== rate) video.playbackRate = rate;
      const target = videoTarget(videoId);
      const now = Date.now();
      if (target < 0) {
        // The song's intro is longer than the video's: hold the first frame until it starts.
        if (!video.paused) video.pause();
        if (video.currentTime > 0.05 && now - lastSeekRef.current > 1000) {
          lastSeekRef.current = now;
          video.currentTime = 0;
        }
        return;
      }
      if (isPlaying && video.paused && !video.ended) void video.play().catch(() => {});
      if (!isPlaying && !video.paused) video.pause();
      const drift = Math.abs(video.currentTime - target);
      const [limit, gap] = isPlaying ? [0.3, MIN_SEEK_GAP_MS] : [0.2, 800];
      if (drift > limit && now - lastSeekRef.current > gap && target < (video.duration || Infinity)) {
        lastSeekRef.current = now;
        video.currentTime = target + (isPlaying ? 0.05 : 0);
      }
    };
    sync();
    const intervalId = window.setInterval(sync, 250);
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
    <video
      ref={videoRef}
      muted
      playsInline
      preload="auto"
      disablePictureInPicture
      onLoadedData={(event) => {
        const target = videoTarget(videoId);
        event.currentTarget.currentTime = Math.max(0, target);
        lastSeekRef.current = Date.now();
        setVisible(true);
      }}
      onError={() => {
        logInternalWarn("MusicVideoBackdrop saved copy failed to play", { videoId });
        onFailed();
      }}
      className={cn(backdropClass(fit, blur, visible, className), fit === "cover" ? "object-cover" : "object-contain")}
    />
  );
}

/** The YouTube stream, when there is no saved copy. */
function StreamPlayer({
  videoId,
  isPlaying,
  fit = "cover",
  blur: blurOverride,
  className,
}: BackdropProps) {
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
      const position = videoTarget(videoId);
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

  return <div ref={hostRef} className={backdropClass(fit, blur, visible, className)} />;
}
