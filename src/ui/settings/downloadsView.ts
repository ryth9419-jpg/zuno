import { useSyncExternalStore } from "react";
import {
  hydrateLocalBooleanSetting,
  hydrateLocalJsonSetting,
  readLocalBooleanSetting,
  readLocalJsonSetting,
  writeLocalBooleanSetting,
  writeLocalJsonSetting,
} from "../../internal/durableLocalSetting";

/** Order of the Downloads page. */
export type DownloadsSort = "downloaded" | "plays" | "recent";
export const DOWNLOADS_SORT_LABELS: Record<DownloadsSort, string> = {
  plays: "Most played",
  recent: "Recently played",
  downloaded: "Newest downloads",
};

const SORT_KEY = "downloads-sort";
const START_KEY = "start-on-downloads";
const CHANGE_EVENT = "downloads-view-change";

const isSort = (value: unknown): value is DownloadsSort =>
  value === "downloaded" || value === "plays" || value === "recent";
const readSort = (): DownloadsSort => readLocalJsonSetting(SORT_KEY, isSort) ?? "plays";
/** Opening on your downloads means the app is useful at once, even offline. */
export const readStartOnDownloads = () => readLocalBooleanSetting(START_KEY, true);

function subscribe(callback: () => void) {
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function setDownloadsSort(sort: DownloadsSort): void {
  writeLocalJsonSetting(SORT_KEY, sort);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export const setStartOnDownloads = (enabled: boolean) =>
  writeLocalBooleanSetting(START_KEY, enabled, CHANGE_EVENT);

export async function hydrateDownloadsViewSettings(): Promise<void> {
  await Promise.all([
    hydrateLocalJsonSetting(SORT_KEY, isSort),
    hydrateLocalBooleanSetting(START_KEY, true, CHANGE_EVENT),
  ]);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export const useDownloadsSort = () => useSyncExternalStore(subscribe, readSort, () => "plays" as const);
export const useStartOnDownloads = () => useSyncExternalStore(subscribe, readStartOnDownloads, () => true);
