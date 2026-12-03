import { cn } from "@/lib/utils";
import { useOfflineState } from "../../../player/offlineStore";
import { AUTO_DOWNLOAD_PLAYS, setAutoDownload, useAutoDownload } from "../../settings/autoDownload";

/**
 * Bottom-left of the player: the auto-download switch, and a bar while a song is saving.
 * The same switch is in Settings → Downloads; this is the one you see while listening.
 */
export function AutoDownloadStatus() {
  const enabled = useAutoDownload();
  const offline = useOfflineState();
  const progress = offline.progress;
  const active = offline.downloadingId ? offline.pending[offline.downloadingId] : undefined;
  const waiting = offline.queued.filter((id) => id !== offline.downloadingId).length;
  const failed = Object.keys(offline.failed).length;

  return (
    <div
      className="flex min-w-0 max-w-[18rem] flex-col gap-1 pt-1"
      // The player bar opens the lyrics on click; this corner is for its own controls.
      onClick={(event) => event.stopPropagation()}
    >
      <label
        className="flex w-fit cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground"
        title={`Save songs for offline once you've played them ${AUTO_DOWNLOAD_PLAYS} times`}
      >
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setAutoDownload(event.target.checked)}
          className="size-3.5 cursor-pointer accent-primary"
        />
        Auto-download media played
      </label>
      {active && (
        <div className="flex min-w-0 items-center gap-2" aria-live="polite">
          <div
            className="h-1 min-w-16 flex-1 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label={`Downloading ${active.title}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress ?? undefined}
          >
            <div
              className={cn(
                "h-full rounded-full bg-primary transition-[width] duration-300",
                progress === null && "w-1/3 animate-pulse",
              )}
              style={progress === null ? undefined : { width: `${progress}%` }}
            />
          </div>
          <span className="max-w-[9rem] truncate text-[11px] text-muted-foreground">
            {progress === null ? "" : `${progress}% · `}
            {active.title}
            {waiting > 0 ? ` +${waiting}` : ""}
          </span>
        </div>
      )}
      {!active && failed > 0 && (
        <span className="text-[11px] text-muted-foreground">
          {failed} {failed === 1 ? "download" : "downloads"} will retry
        </span>
      )}
    </div>
  );
}
