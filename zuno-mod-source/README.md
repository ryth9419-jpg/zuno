# Zuno mod: source

Changes to the open-source YouTube Music client Zuno (github.com/noFAYZ/zuno), v1.5.0.
Zuno can't be compiled here, so the mod patches the finished app instead of its source code:
the web pages Zuno shows are stored inside its program file, and these tools swap edited
copies in.

## What's where

| File | What it does |
|---|---|
| `mod/zuno-mod.js` | The add-on script, loaded before the app. Sign-in backup, play counts + auto-download box, sidebar Downloaded panel, Downloads page sorting and play stats, start on Downloads, download retries, music video background (lookup, saving, sync, auto-sync, fullscreen), Last.fm off, mini player off, updates blocked. |
| `mod/apply-edits.mjs` | Small edits to Zuno's own built code: routes its internal calls through the add-on, adds the slots for the new panels, removes Last.fm, fixes the tooltip freeze, adds the sort buttons, makes the header backdrop show on every page, starts on Downloads. Each edit must match exactly once or the build stops. |
| `tools/tauri-assets.mjs` | Lists, extracts and replaces the compressed web files inside the `zuno` program file. |
| `appimage/AppRun` | The AppImage start script: uses Bazzite's WebKit/GStreamer when installed (needed for video), keeps WebKit's DMA-BUF renderer on, and stops console logging (fixes songs stuck loading after a terminal is closed). |
| `extension/zuno-topbar@local/` | The GNOME top-bar player (spinning cover, scrolling song text, popup player, settings). Talks to Zuno over MPRIS. |
| `build.sh` | Rebuilds `~/AppImages/Zuno-1.5.0-mod.AppImage` from the official release. |

## Rebuilding

Needs Node.js (`brew install node` on Bazzite) and internet. Then run `bash build.sh`.

The edits in `apply-edits.mjs` match Zuno v1.5.0's built code exactly. A newer Zuno version
will have different built code, so they'll need updating before they apply.

## Settings it adds (stored in Zuno's own settings)

All keys start with `zuno.mod.`: auto-download, play counts, sign-in backup, sidebar panel
state, downloads sort, start page, video on/quality/blur/offsets, saved-video index/limit.
