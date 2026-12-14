import { PauseActiveIcon, PlayActiveIcon, SkipNextIcon, SkipPreviousIcon } from "@/ui/icons";
import { shallowEqual, usePlayerSelector, playerController } from "../../../player/playerStore";

const BUTTON = "flex size-10 items-center justify-center rounded-full active:bg-card disabled:opacity-30";

/** Android: previous, play/pause and next. Nothing animated. */
export function PhoneTransport() {
  const { status, hasTrack } = usePlayerSelector(
    (player) => ({ status: player.status, hasTrack: Boolean(player.currentTrack) }),
    shallowEqual,
  );
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  return (
    <div className="flex shrink-0 items-center gap-1" onClick={stop}>
      <button type="button" className={BUTTON} disabled={!hasTrack} aria-label="Previous track"
        onClick={() => void playerController.skipToPrevious()}>
        <SkipPreviousIcon size={22} />
      </button>
      <button
        type="button"
        className="flex size-11 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-40"
        disabled={!hasTrack || status === "loading"}
        aria-label={status === "playing" ? "Pause" : "Play"}
        onClick={() => void playerController.togglePlayPause()}
      >
        {status === "playing" ? <PauseActiveIcon size={22} /> : <PlayActiveIcon size={22} />}
      </button>
      <button type="button" className={BUTTON} disabled={!hasTrack} aria-label="Next track"
        onClick={() => void playerController.skipToNext()}>
        <SkipNextIcon size={22} />
      </button>
    </div>
  );
}
