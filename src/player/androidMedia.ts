import { IS_PHONE } from "../internal/phone";
import { playerController, tabManager } from "./playerStore";

/**
 * Android: tells the app's background service what is playing (lock screen, notification, and
 * keeping music going with the screen off), and takes its button presses back.
 * See packaging/android/ZunoMedia.kt for the other side.
 */
declare global {
  interface Window {
    ZunoAndroid?: { update: (json: string) => void };
    __zunoMediaAction?: (name: string) => void;
  }
}

export function startAndroidMediaBridge(): void {
  if (!IS_PHONE || typeof window === "undefined") return;

  window.__zunoMediaAction = (name: string) => {
    if (name === "play") void playerController.play();
    else if (name === "pause") void playerController.pause();
    else if (name === "next") void playerController.skipToNext();
    else if (name === "previous") void playerController.skipToPrevious();
    else if (name.startsWith("seek:")) void playerController.seekTo(Number(name.slice(5)) || 0);
  };

  let last = "";
  const report = () => {
    const bridge = window.ZunoAndroid;
    if (!bridge) return;
    const state = tabManager.getActiveState();
    const track = state.currentTrack;
    if (!track) return;
    const json = JSON.stringify({
      title: track.title,
      artist: track.artist,
      artwork: track.artworkUrl ?? "",
      playing: state.status === "playing" || state.status === "loading",
      position: playerController.getCurrentTime(),
      duration: track.durationSec ?? 0,
    });
    // Position changes every tick; only send when something else changed, or every 10 s.
    const key = json.replace(/"position":[\d.]+,/, "");
    if (key === last && Date.now() - lastSentAt < 10_000) return;
    last = key;
    lastSentAt = Date.now();
    bridge.update(json);
  };
  let lastSentAt = 0;
  tabManager.subscribe(report);
  window.setInterval(report, 2000);
}
