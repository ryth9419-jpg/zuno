/**
 * The Android build. One switch for the phone layout: no sidebar, no tabs, a three-button top
 * bar, a compact player and a plain black, low-effects look (see ui/styles/phone.css).
 */
export const IS_PHONE = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

if (IS_PHONE && typeof document !== "undefined") {
  document.documentElement.classList.add("zuno-phone");
}
