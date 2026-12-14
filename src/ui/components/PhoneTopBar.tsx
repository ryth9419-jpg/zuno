import { ArrowLeftIcon, DownloadIcon, SearchIcon, SettingsIcon } from "@/ui/icons";
import { cn } from "@/lib/utils";

const BUTTON =
  "flex size-10 items-center justify-center rounded-full text-foreground/85 active:bg-card disabled:opacity-30";

/** Android: the only buttons at the top are Back, Search, Downloads and Settings. */
export function PhoneTopBar({
  canGoBack,
  onBack,
  onSearch,
  onDownloads,
  onSettings,
  active,
}: {
  canGoBack: boolean;
  onBack: () => void;
  onSearch: () => void;
  onDownloads: () => void;
  onSettings: () => void;
  active: "downloads" | "settings" | null;
}) {
  return (
    <div className="flex h-12 shrink-0 items-center gap-1 bg-background px-2">
      <button type="button" className={BUTTON} onClick={onBack} disabled={!canGoBack} aria-label="Back">
        <ArrowLeftIcon size={22} />
      </button>
      <span className="ml-1 text-base font-semibold tracking-tight">zuno_</span>
      <div className="ml-auto flex items-center gap-1">
        <button type="button" className={BUTTON} onClick={onSearch} aria-label="Search">
          <SearchIcon size={22} />
        </button>
        <button
          type="button"
          className={cn(BUTTON, active === "downloads" && "text-primary")}
          onClick={onDownloads}
          aria-label="Downloads"
        >
          <DownloadIcon size={22} />
        </button>
        <button
          type="button"
          className={cn(BUTTON, active === "settings" && "text-primary")}
          onClick={onSettings}
          aria-label="Settings"
        >
          <SettingsIcon size={22} />
        </button>
      </div>
    </div>
  );
}
