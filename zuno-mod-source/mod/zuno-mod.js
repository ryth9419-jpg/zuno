/* Zuno personal mod — loaded before the app in the main window.
 *  1. Session backup: if the system keyring loses the YouTube session, restore it from a copy.
 *  2. Play counter + "Auto-download songs" tick box with a progress bar (player bar, bottom left).
 *     A song is downloaded once it has been played 5+ times (more than 4).
 *  3. A prominent "Downloaded" panel at the top of the left sidebar.
 */
(function () {
  "use strict";
  if (window.__zunoInvoke) return;

  var raw = function (cmd, args, opts) { return window.__TAURI_INTERNALS__.invoke(cmd, args || {}, opts); };
  var log = function (level, msg, extra) {
    try { raw("frontend_log", { level: level, context: "zuno-mod " + msg, payload: extra ? JSON.stringify(extra) : "" }).catch(function () {}); } catch (e) {}
  };

  var MOD_START = Date.now();
  var offlineHydrated = false;
  var SESSION_KEY = "zuno.mod.session-backup.v1";
  var COUNTS_KEY = "zuno.mod.play-counts.v1";
  var AUTODL_KEY = "zuno.mod.auto-download.v1";
  var HISTORY_KEY = "zuno.play-history.v1";
  var THRESHOLD = 5; // "more than 4 times"

  // ---------------------------------------------------------------- durable settings
  function getSetting(key) { return raw("app_setting_get", { key: key }).catch(function () { return null; }); }
  function setSetting(key, value) { return raw("app_setting_set", { key: key, value: value }).catch(function () {}); }
  function removeSetting(key) { return raw("app_setting_remove", { key: key }).catch(function () {}); }

  // ---------------------------------------------------------------- 1. session backup
  var sessionBackup; // undefined = not loaded yet, null = none
  var sessionBackupLoad = getSetting(SESSION_KEY).then(function (v) {
    sessionBackup = v && typeof v.cookie === "string" && v.cookie ? v.cookie : null;
    return sessionBackup;
  });
  function backupSession(cookie) {
    if (typeof cookie !== "string" || !cookie) return;
    if (cookie === sessionBackup) return;
    sessionBackup = cookie;
    setSetting(SESSION_KEY, { cookie: cookie, savedAt: Date.now() });
  }
  function dropSessionBackup() {
    sessionBackup = null;
    removeSetting(SESSION_KEY);
  }

  function settle(promise) {
    return promise.then(function (v) { return { ok: true, value: v }; }, function (e) { return { ok: false, error: e }; });
  }

  var handlers = {
    load_youtube_music_cookie: function (args, opts) {
      return Promise.all([settle(raw("load_youtube_music_cookie", args, opts)), sessionBackupLoad]).then(function (r) {
        var res = r[0];
        if (res.ok && typeof res.value === "string" && res.value) {
          backupSession(res.value);
          return res.value;
        }
        if (sessionBackup) {
          log("warn", "keyring returned no session; restored from backup", { keyringError: res.ok ? null : String(res.error && res.error.message || res.error) });
          return sessionBackup;
        }
        if (res.ok) return res.value;
        throw res.error;
      });
    },
    sign_in_youtube_music: function (args, opts) {
      return raw("sign_in_youtube_music", args, opts).then(function (v) {
        if (v && v.cookie) backupSession(v.cookie);
        return v;
      });
    },
    refresh_youtube_music_cookie: function (args, opts) {
      return raw("refresh_youtube_music_cookie", args, opts).then(function (v) { backupSession(v); return v; });
    },
    switch_youtube_music_account: function (args, opts) {
      return raw("switch_youtube_music_account", args, opts).then(function (v) { backupSession(v); return v; });
    },
    delete_youtube_music_cookie: signOutLike("delete_youtube_music_cookie"),
    remove_youtube_music_account: signOutLike("remove_youtube_music_account"),
    // This build is modified: installing an official update would replace it and undo the changes.
    "plugin:updater|check": function () { return Promise.resolve(null); },
    offline_audio_list: function (args, opts) {
      return settle(raw("offline_audio_list", args, opts)).then(function (res) {
        // The offline store commits its entries right after this resolves.
        setTimeout(function () { offlineHydrated = true; sweepEligible(); scheduleRender(); }, 50);
        if (!res.ok) throw res.error;
        // Saved music videos share the folder; the app must never see them (it would delete
        // them as "orphans").
        var onDisk = {};
        var list = (res.value || []).filter(function (e) {
          if (String(e.trackId).indexOf("zv_") === 0) { onDisk[String(e.trackId).slice(3)] = e.byteLength; return false; }
          return true;
        });
        try { reconcileVideoCache(onDisk); } catch (e) {}
        return list;
      });
    },
    offline_audio_prune: function (args, opts) {
      // The app's size limit is for music; saved videos get their own limit on top of it.
      var a = {};
      for (var k in args) a[k] = args[k];
      try { a.maxBytes = Number(a.maxBytes) + videoCacheBytes(); } catch (e) {}
      return raw("offline_audio_prune", a, opts);
    },
    app_setting_get: function (args, opts) {
      if (args && args.key === "mini-player-enabled") return Promise.resolve(false);
      return raw("app_setting_get", args, opts);
    },
    app_setting_set: function (args, opts) {
      try { if (args && args.key === HISTORY_KEY) onHistoryWrite(args.value); } catch (e) { log("warn", "history hook failed", { e: String(e) }); }
      return raw("app_setting_set", args, opts);
    },
  };
  function signOutLike(cmd) {
    return function (args, opts) {
      return settle(raw(cmd, args, opts)).then(function (res) {
        if (res.ok && typeof res.value === "string" && res.value) backupSession(res.value);
        else dropSessionBackup();
        if (res.ok) return res.value;
        throw res.error;
      });
    };
  }

  window.__zunoInvoke = function (cmd, args, opts) {
    var h = handlers[cmd];
    return h ? h(args, opts) : raw(cmd, args, opts);
  };

  // Last.fm is not used: keep scrobbling switched off so it never asks the keyring for a session.
  try { localStorage.setItem("lastfm-scrobbling-enabled", "false"); } catch (e) {}
  setSetting("lastfm-scrobbling-enabled", false);

  // Zuno's own floating mini player is replaced by the top-bar extension. Keeping it off also
  // keeps Zuno to a single window, so the dock's click-to-minimise/restore works every time.
  try { localStorage.setItem("mini-player-enabled", "false"); } catch (e) {}
  setSetting("mini-player-enabled", false);

  // ---------------------------------------------------------------- 2. play counts
  function readJSON(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch (e) { return fallback; }
  }
  function writeJSON(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {} }

  // counts: { seeded: bool, tracks: { [id]: { n: number, track: Track } } }
  var counts = readJSON(COUNTS_KEY, null);
  var countsReady = counts
    ? Promise.resolve()
    : getSetting(COUNTS_KEY).then(function (v) { counts = v && v.tracks ? v : { seeded: false, tracks: {} }; });
  var saveTimer = null;
  function saveCounts() {
    writeJSON(COUNTS_KEY, counts);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { setSetting(COUNTS_KEY, counts); }, 2000);
  }

  var autoDownload = readJSON(AUTODL_KEY, null);
  if (autoDownload === null) autoDownload = true;
  getSetting(AUTODL_KEY).then(function (v) {
    if (typeof v === "boolean" && v !== autoDownload) { autoDownload = v; writeJSON(AUTODL_KEY, v); renderAll(); }
  });
  function setAutoDownload(on) {
    autoDownload = on;
    writeJSON(AUTODL_KEY, on);
    setSetting(AUTODL_KEY, on);
    if (on) sweepEligible();
    renderAll();
  }

  function seedFromHistory(entries) {
    if (counts.seeded) return;
    counts.seeded = true;
    (entries || []).forEach(function (e) {
      if (!e || !e.track || !e.track.id) return;
      var c = counts.tracks[e.track.id] || (counts.tracks[e.track.id] = { n: 0, track: e.track });
      c.n += 1;
    });
    saveCounts();
    log("info", "seeded play counts from history", { tracks: Object.keys(counts.tracks).length });
  }

  var lastTop = null; // { id, at }
  function topOf(entries) {
    var e = entries && entries[0];
    return e && e.track && e.track.id ? { id: e.track.id, at: e.playedAt, track: e.track } : null;
  }
  countsReady.then(function () {
    var local = readJSON(HISTORY_KEY, []);
    if (!counts.seeded && local.length) seedFromHistory(local);
    lastTop = topOf(local);
    sweepEligible();
  });

  function onHistoryWrite(entries) {
    countsReady.then(function () {
      if (!Array.isArray(entries)) return;
      if (!counts.seeded) { seedFromHistory(entries); lastTop = topOf(entries); return; }
      var top = topOf(entries);
      if (!top) { lastTop = null; return; }
      var prev = lastTop;
      lastTop = top;
      if (prev && prev.id === top.id && prev.at === top.at) return;      // nothing new
      if (top.at < MOD_START - 5000) return;                             // restored, not played
      if (prev && prev.id === top.id && top.at - prev.at < 60000) return; // quick restart, same play
      var c = counts.tracks[top.id] || (counts.tracks[top.id] = { n: 0, track: top.track });
      c.n += 1;
      c.track = top.track;
      c.last = top.at || Date.now();
      saveCounts();
      if (c.n >= THRESHOLD) maybeQueue(top.track);
      var o = offline();
      if (o && o.getState().failed[top.id]) setTimeout(function () { retries[top.id] = 0; retryNow(top.id); }, 20000);
    });
  }

  function offline() { return window.__zunoOffline; }
  function maybeQueue(track) {
    var o = offline();
    if (!autoDownload || !o || !track || track.source === "local") return;
    var s = o.getState();
    if (s.entries[track.id] || s.queued.indexOf(track.id) >= 0 || s.downloadingId === track.id) return;
    if (s.failed[track.id]) return; // don't retry failures automatically on every play
    log("info", "auto-download queued", { id: track.id, title: track.title, plays: counts.tracks[track.id] && counts.tracks[track.id].n });
    o.queue(track);
  }
  // ---------------------------------------------------------------- 2c. retry failed downloads
  // A download fails outright if any piece of it is refused or the connection hiccups, and
  // Zuno never tries again. Retry with a fresh link: after 15 s, 1 min, 3 min, then 10 min.
  var RETRY_DELAYS = [15000, 60000, 180000, 600000];
  var retries = {};   // id -> attempts made
  var retryAt = {};   // id -> timestamp of scheduled retry
  var retryTimers = {};
  function scheduleRetries() {
    var o = offline();
    if (!o) return;
    var s = o.getState();
    Object.keys(s.failed).forEach(function (id) {
      if (retryTimers[id]) return;
      var n = retries[id] || 0;
      if (n >= RETRY_DELAYS.length) return;
      var track = s.pending[id];
      if (!track) return;
      retryAt[id] = Date.now() + RETRY_DELAYS[n];
      log("info", "download failed; retry scheduled", { id: id, title: track.title, attempt: n + 1, inSec: RETRY_DELAYS[n] / 1000, error: String(s.failed[id]).slice(0, 300) });
      retryTimers[id] = setTimeout(function () { retryNow(id); }, RETRY_DELAYS[n]);
    });
  }
  function retryNow(id) {
    clearTimeout(retryTimers[id]);
    delete retryTimers[id];
    delete retryAt[id];
    var o = offline();
    if (!o) return;
    var s = o.getState();
    var track = s.pending[id];
    if (!s.failed[id] || !track) return; // removed or already retried by hand
    if (!navigator.onLine) { window.addEventListener("online", function () { retryNow(id); }, { once: true }); return; }
    retries[id] = (retries[id] || 0) + 1;
    o.queue(track); // queueing clears the failure and fetches a fresh link
  }
  function retryAllFailedNow() {
    var o = offline();
    if (!o) return;
    Object.keys(o.getState().failed).forEach(function (id) { retries[id] = 0; retryNow(id); });
  }
  window.addEventListener("online", function () { setTimeout(retryAllFailedNow, 3000); });
  setInterval(function () { if (Object.keys(retryAt).length) renderAutodl(); }, 1000);
  function nextRetrySec() {
    var ids = Object.keys(retryAt);
    if (!ids.length) return null;
    var t = Math.min.apply(null, ids.map(function (k) { return retryAt[k]; }));
    return Math.max(0, Math.round((t - Date.now()) / 1000));
  }

  var swept = false;
  function sweepEligible() {
    if (!autoDownload || !counts || !offline() || !offlineHydrated) return;
    swept = true;
    Object.keys(counts.tracks).forEach(function (id) {
      var c = counts.tracks[id];
      if (c.n >= THRESHOLD) maybeQueue(c.track);
    });
  }


  // ---------------------------------------------------------------- 2d. downloads page: sorting + play stats
  var DL_SORT_KEY = "zuno.mod.downloads-sort.v1";
  var statsCache = { sig: "", last: {} };
  function lastPlayedMap() {
    // History holds the newest plays (up to 500); counts keep the time of every play counted since.
    var raw2 = "";
    try { raw2 = localStorage.getItem(HISTORY_KEY) || ""; } catch (e) {}
    var sig = raw2.length + ":" + raw2.slice(0, 80);
    if (sig === statsCache.sig) return statsCache.last;
    var last = {};
    try { (JSON.parse(raw2) || []).forEach(function (e) { if (e && e.track && e.track.id && !(last[e.track.id] >= e.playedAt)) last[e.track.id] = e.playedAt; }); } catch (e) {}
    if (counts && counts.tracks) for (var k in counts.tracks) { var c = counts.tracks[k]; if (c.last && !(last[k] >= c.last)) last[k] = c.last; }
    statsCache = { sig: sig, last: last };
    return last;
  }
  function playsOf(id) { return counts && counts.tracks && counts.tracks[id] ? counts.tracks[id].n || 0 : 0; }
  function ago(t) {
    if (!t) return "never played";
    var s2 = Math.max(0, (Date.now() - t) / 1000);
    if (s2 < 3600) return Math.max(1, Math.round(s2 / 60)) + "m ago";
    if (s2 < 86400) return Math.round(s2 / 3600) + "h ago";
    if (s2 < 86400 * 30) return Math.round(s2 / 86400) + "d ago";
    return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  }
  window.__zunoDl = {
    mode: function () { var m = readJSON(DL_SORT_KEY, "downloaded"); return /^(plays|recent|downloaded)$/.test(m) ? m : "downloaded"; },
    setMode: function (m) { writeJSON(DL_SORT_KEY, m); setSetting(DL_SORT_KEY, m); },
    sort: function (list, mode) {
      if (mode !== "plays" && mode !== "recent") return list;
      var last = lastPlayedMap();
      return list.slice().sort(function (a, b) {
        var ia = a.track.id, ib = b.track.id;
        if (mode === "plays") {
          var d = playsOf(ib) - playsOf(ia);
          if (d) return d;
        }
        var l = (last[ib] || 0) - (last[ia] || 0);
        return l || (b.downloadedAt || 0) - (a.downloadedAt || 0);
      });
    },
    label: function (id, size, mode) {
      var n = playsOf(id), last = lastPlayedMap()[id];
      return (n === 1 ? "1 play" : n + " plays") + " · " + ago(last) + " · " + size;
    },
  };
  getSetting(DL_SORT_KEY).then(function (v) { if (typeof v === "string") writeJSON(DL_SORT_KEY, v); });

  // ---------------------------------------------------------------- 2e. open on Downloads
  var START_KEY = "zuno.mod.start-downloads.v1";
  window.__zunoStart = function (tabs, activeId, nextId) {
    var on = readJSON(START_KEY, true);
    if (!on) {
      window.__zunoStart.last = null;
      return { tabs: tabs || [{ id: "1", view: "home" }] };
    }
    tabs = (tabs || []).slice();
    var next = Number(nextId) || tabs.length + 1;
    var browse = null;
    for (var i = 0; i < tabs.length; i++) if (tabs[i] && tabs[i].view === "browse") { browse = tabs[i]; break; }
    if (browse) {
      tabs[i] = Object.assign({}, browse, { browseTab: "downloads" });
      activeId = browse.id;
    } else {
      var id = tabs.length ? String(next++) : "1";
      if (!tabs.length) next = 2;
      tabs.push({ id: id, view: "browse", title: "Browse", browseTab: "downloads" });
      activeId = id;
    }
    window.__zunoStart.last = { active: activeId, next: next };
    return { tabs: tabs };
  };
  getSetting(START_KEY).then(function (v) { if (typeof v === "boolean") writeJSON(START_KEY, v); });

  // ---------------------------------------------------------------- UI helpers
  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === "style") el.style.cssText = attrs[k];
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), attrs[k]);
      else if (k === "text") el.textContent = attrs[k];
      else el.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c != null) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return el;
  }
  var SVG = {
    down: '<svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>',
    play: '<svg viewBox="0 0 24 24" width="100%" height="100%" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z"/></svg>',
    shuffle: '<svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="m15 15 6 6"/><path d="M4 4l5 5"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
    note: '<svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  };
  function icon(name, size) {
    var s = h("span", { style: "display:inline-grid;place-items:center;flex-shrink:0;width:" + size + "px;height:" + size + "px" });
    s.innerHTML = SVG[name];
    return s;
  }

  var css = "\
#zuno-autodl{display:flex;flex-direction:column;gap:5px;width:212px;padding:7px 10px;border-radius:12px;background:var(--color-card);border:1px solid var(--color-border);font-size:12px;color:var(--color-foreground);cursor:default}\
#zuno-autodl label{display:flex;align-items:center;gap:8px;cursor:pointer;user-select:none;font-weight:500;line-height:1.2;white-space:nowrap}\
#zuno-autodl input{appearance:none;-webkit-appearance:none;margin:0;width:16px;height:16px;flex-shrink:0;border-radius:4px;border:2px solid var(--color-muted-foreground);display:grid;place-items:center;cursor:pointer;transition:background .15s,border-color .15s}\
#zuno-autodl input:checked{background:var(--color-primary);border-color:var(--color-primary)}\
#zuno-autodl input:checked::after{content:'';width:4px;height:8px;border:solid #fff;border-width:0 2px 2px 0;transform:translateY(-1px) rotate(45deg)}\
#zuno-autodl input:focus-visible{outline:2px solid var(--color-primary);outline-offset:2px}\
#zuno-autodl .zbar{height:5px;border-radius:99px;background:color-mix(in oklab,var(--color-muted-foreground) 25%,transparent);overflow:hidden}\
#zuno-autodl .zfill{height:100%;width:0;border-radius:99px;background:var(--color-primary);transition:width .3s ease}\
#zuno-autodl .zfill.indet{width:35%;animation:zunoIndet 1.2s ease-in-out infinite}\
@keyframes zunoIndet{0%{transform:translateX(-100%)}100%{transform:translateX(290%)}}\
#zuno-autodl .zstatus{font-size:11px;color:var(--color-muted-foreground);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.2}\
#zuno-dlpanel{margin:0 8px 8px;border-radius:14px;overflow:hidden;background:linear-gradient(135deg,color-mix(in oklab,var(--color-primary) 28%,var(--color-card)),var(--color-card) 70%);border:1px solid color-mix(in oklab,var(--color-primary) 45%,transparent);color:var(--color-foreground)}\
#zuno-dlpanel .zhead{display:flex;align-items:center;gap:10px;padding:10px 10px 10px 12px;cursor:pointer;user-select:none}\
#zuno-dlpanel .zbadge{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:var(--color-primary);color:#fff;flex-shrink:0;box-shadow:0 4px 14px color-mix(in oklab,var(--color-primary) 45%,transparent)}\
#zuno-dlpanel .ztitle{font-weight:700;font-size:14px;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\
#zuno-dlpanel .zsub{font-size:11.5px;color:var(--color-muted-foreground);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\
#zuno-dlpanel .zactions{display:flex;gap:6px;padding:0 10px 10px}\
#zuno-dlpanel .zbtn{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 10px;font-size:12.5px;font-weight:600;border-radius:99px;border:0;cursor:pointer;flex-shrink:0;background:color-mix(in oklab,var(--color-foreground) 10%,transparent);color:var(--color-foreground);transition:transform .12s,background .15s}\
#zuno-dlpanel .zbtn:hover{background:color-mix(in oklab,var(--color-foreground) 18%,transparent)}\
#zuno-dlpanel .zbtn.primary{background:var(--color-primary);color:#fff}\
#zuno-dlpanel .zbtn:active{transform:scale(.92)}\
#zuno-dlpanel .zchev{width:16px;height:16px;color:var(--color-muted-foreground);transition:transform .2s}\
#zuno-dlpanel.open .zchev{transform:rotate(180deg)}\
#zuno-dlpanel .zlist{display:none;max-height:38vh;overflow-y:auto;padding:0 6px 8px}\
#zuno-dlpanel.open .zlist{display:block}\
#zuno-dlpanel .zrow{display:flex;align-items:center;gap:9px;padding:5px 6px;border-radius:9px;cursor:pointer}\
#zuno-dlpanel .zrow:hover{background:color-mix(in oklab,var(--color-foreground) 8%,transparent)}\
#zuno-dlpanel .zrow.playing .zt{color:var(--color-primary)}\
#zuno-dlpanel .zart{width:34px;height:34px;border-radius:6px;flex-shrink:0;background:color-mix(in oklab,var(--color-foreground) 8%,transparent) center/cover no-repeat;display:grid;place-items:center;color:var(--color-muted-foreground)}\
#zuno-dlpanel .zt{font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\
#zuno-dlpanel .za{font-size:11.5px;color:var(--color-muted-foreground);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\
#zuno-dlpanel .zempty{padding:4px 10px 12px;font-size:12px;color:var(--color-muted-foreground)}\
#zuno-dlpanel.mini .zhead{flex-direction:column;padding:8px 4px;gap:4px}\
#zuno-dlpanel.mini .ztext,#zuno-dlpanel.mini .zactions,#zuno-dlpanel.mini .zchev,#zuno-dlpanel.mini .zlist{display:none!important}\
#zuno-dlpanel .zcount{display:none;font-size:11px;font-weight:700}\
.zvid-host{position:absolute;inset:0;overflow:hidden;opacity:0;transition:opacity 1.2s ease;pointer-events:none}\
.zvid-host.ready{opacity:.62}\
.zvid-box{position:absolute;left:50%;top:50%;transform-origin:center;filter:blur(var(--zvid-blur,7px)) saturate(1.25) brightness(.85)}\
.zvid-box iframe,.zvid-box video{display:block;border:0;pointer-events:none;width:100%;height:100%;object-fit:cover}\
.zvid-frost{position:absolute;inset:0;background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,.03) 45%,rgba(0,0,0,.25));backdrop-filter:blur(var(--zvid-frost,3px)) saturate(1.1);-webkit-backdrop-filter:blur(var(--zvid-frost,3px)) saturate(1.1)}\
.zvid-watch{position:fixed;z-index:40;transform:translateY(-50%);display:flex;align-items:center;gap:8px;padding:9px 16px;border-radius:999px;border:1px solid rgba(255,255,255,.22);background:rgba(20,20,20,.35);backdrop-filter:blur(14px) saturate(1.4);-webkit-backdrop-filter:blur(14px) saturate(1.4);color:#fff;font:600 13px/1 inherit;cursor:pointer;box-shadow:0 6px 24px rgba(0,0,0,.35);transition:background .15s,transform .12s}\
.zvid-watch:hover{background:rgba(255,255,255,.18)}\
.zvid-watch:active{transform:translateY(-50%) scale(.96)}\
.zvid-watch.compact{padding:9px}\
.zvid-watch.compact span,.zvid-watch.compact svg:last-child{display:none}\
.zvid-fs{position:fixed;inset:0;z-index:100000;background:#000;cursor:default}\
.zvid-fs.idle{cursor:none}\
.zvid-fsbox{position:absolute;left:50%;top:50%;transform-origin:center}\
.zvid-fsbox iframe{display:block;border:0;pointer-events:none}\
.zvid-shield{position:absolute;inset:0}\
.zvid-msg{position:absolute;left:50%;bottom:48px;transform:translateX(-50%);max-width:560px;padding:12px 18px;border-radius:12px;background:rgba(40,40,40,.85);color:#fff;font-size:14px;line-height:1.4;text-align:center}\
.zvid-bar{position:absolute;left:0;right:0;top:0;display:flex;align-items:center;gap:12px;padding:16px 20px;background:linear-gradient(rgba(0,0,0,.7),transparent);color:#fff;transition:opacity .3s}\
.zvid-fs.idle .zvid-bar{opacity:0}\
.zvid-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:15px}\
.zvid-name span{opacity:.7}\
.zvid-q,.zvs-select{background:rgba(255,255,255,.12);color:inherit;border:1px solid rgba(255,255,255,.2);border-radius:8px;padding:6px 10px;font:inherit;font-size:13px}\
.zvid-q option,.zvs-select option{background:#1a1a1a;color:#fff}\
.zvid-sync{display:flex;align-items:center;gap:4px;font-size:12.5px;padding:3px 4px 3px 10px;border-radius:999px;background:rgba(255,255,255,.1)}\
.zvid-sync button{width:26px;height:26px;border-radius:99px;border:0;background:rgba(255,255,255,.14);color:#fff;font-size:14px;cursor:pointer}\
.zvid-sync button:hover{background:rgba(255,255,255,.26)}\
.zvid-off{min-width:40px;text-align:center;font-variant-numeric:tabular-nums}\
.zvid-close{width:36px;height:36px;border-radius:99px;border:0;background:rgba(255,255,255,.14);color:#fff;font-size:16px;cursor:pointer}\
.zvid-close:hover{background:rgba(255,255,255,.26)}\
#zuno-video-settings .zvs-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 0;border-top:1px solid var(--color-border)}\
#zuno-video-settings .zvs-row:first-of-type{border-top:0}\
#zuno-video-settings .zvs-label{font-size:14px;font-weight:500;color:var(--color-foreground)}\
#zuno-video-settings .zvs-hint{font-size:12px;color:var(--color-muted-foreground);margin-top:2px}\
#zuno-video-settings .zvs-select{color:var(--color-foreground);border-color:var(--color-border);background:var(--color-card)}\
#zuno-video-settings .zvs-check{width:18px;height:18px;accent-color:var(--color-primary);flex-shrink:0}\
#zuno-dlpanel.mini .zcount{display:block}\
";
  function injectCSS() {
    if (document.getElementById("zuno-mod-css")) return;
    document.head.appendChild(h("style", { id: "zuno-mod-css", text: css }));
  }

  // ---------------------------------------------------------------- 2b. auto-download box
  var autodlEl = null, autodlRefs = null;
  function buildAutodl() {
    var box = h("input", { type: "checkbox", "aria-label": "Auto-download songs played 5 or more times" });
    box.addEventListener("change", function () { setAutoDownload(box.checked); });
    var fill = h("div", { class: "zfill" });
    var status = h("div", { class: "zstatus", title: "Click to retry failed downloads now", onclick: function () { retryAllFailedNow(); } });
    var el = h("div", { id: "zuno-autodl", title: "Songs you have played more than 4 times are saved for offline playback.", onclick: function (e) { e.stopPropagation(); } }, [
      h("label", null, [box, h("span", { text: "Auto-download media played" })]),
      h("div", { class: "zbar" }, [fill]),
      status,
    ]);
    autodlRefs = { box: box, fill: fill, status: status };
    return el;
  }
  function renderAutodl() {
    if (!autodlRefs) return;
    autodlRefs.box.checked = !!autoDownload;
    var o = offline();
    var s = o && o.getState();
    var fill = autodlRefs.fill, status = autodlRefs.status;
    if (s && s.downloadingId) {
      var t = s.pending[s.downloadingId];
      var more = s.queued.length ? " · +" + s.queued.length + " queued" : "";
      if (typeof s.progress === "number") {
        fill.classList.remove("indet");
        fill.style.width = Math.max(2, Math.min(100, s.progress)) + "%";
        status.textContent = Math.round(s.progress) + "% · " + (t ? t.title : "Downloading") + more;
      } else {
        fill.classList.add("indet");
        fill.style.width = "";
        status.textContent = "Starting · " + (t ? t.title : "download") + more;
      }
    } else {
      fill.classList.remove("indet");
      fill.style.width = "0%";
      var n = s ? Object.keys(s.entries).length : 0;
      var failed = s ? Object.keys(s.failed).length : 0;
      var text = !autoDownload ? "Off · " + n + " downloaded"
        : s && s.queued.length ? s.queued.length + " waiting"
        : "Idle · " + n + " downloaded";
      if (failed) {
        var sec = nextRetrySec();
        text += sec !== null ? " · " + failed + " retrying in " + (sec >= 60 ? Math.ceil(sec / 60) + "m" : sec + "s") : " · " + failed + " failed (click)";
      }
      status.textContent = text;
      status.style.cursor = failed ? "pointer" : "";
    }
  }

  // ---------------------------------------------------------------- 3. sidebar panel
  var OPEN_KEY = "zuno.mod.downloads-open.v1";
  var panelEl = null, panelRefs = null, panelOpen = readJSON(OPEN_KEY, true);
  var artCache = {};
  var artObserver = null;

  function downloadedTracks() {
    var o = offline();
    if (!o) return [];
    var entries = o.getState().entries;
    return Object.keys(entries).map(function (k) { return entries[k]; })
      .sort(function (a, b) { return (b.downloadedAt || 0) - (a.downloadedAt || 0); });
  }
  function playDownloads(startId, shuffle) {
    var p = window.__zunoPlayer;
    var list = downloadedTracks().map(function (e) { return e.track; });
    if (!p || !list.length) return;
    if (shuffle) {
      for (var i = list.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = list[i]; list[i] = list[j]; list[j] = t; }
    }
    var id = startId || list[0].id;
    p.playTrackById(id, list);
  }
  function loadArt(el) {
    var id = el.getAttribute("data-id");
    var hasArt = el.getAttribute("data-art") === "1";
    var url = el.getAttribute("data-url");
    if (artCache[id]) { el.style.backgroundImage = "url(" + artCache[id] + ")"; el.innerHTML = ""; return; }
    if (hasArt) {
      raw("offline_artwork", { trackId: id }).then(function (a) {
        if (!a) throw 0;
        artCache[id] = "data:" + a.mimeType + ";base64," + a.dataBase64;
        el.style.backgroundImage = "url(" + artCache[id] + ")"; el.innerHTML = "";
      }).catch(function () { if (url && navigator.onLine) { el.style.backgroundImage = "url(" + url + ")"; } });
    } else if (url && /^https:/.test(url)) {
      el.style.backgroundImage = "url(" + url + ")";
    }
  }
  function buildPanel() {
    var count = h("div", { class: "zsub" });
    var countMini = h("div", { class: "zcount" });
    var list = h("div", { class: "zlist" });
    var playBtn = h("button", { class: "zbtn primary", type: "button", title: "Play all downloads", onclick: function (e) { e.stopPropagation(); playDownloads(null, false); } }, [icon("play", 13), h("span", { text: "Play all" })]);
    var shufBtn = h("button", { class: "zbtn", type: "button", title: "Shuffle downloads", onclick: function (e) { e.stopPropagation(); playDownloads(null, true); } }, [icon("shuffle", 13), h("span", { text: "Shuffle" })]);
    var chev = h("span", { class: "zchev" }); chev.innerHTML = SVG.chevron;
    var head = h("div", { class: "zhead", role: "button", tabindex: "0", "aria-expanded": String(panelOpen), onclick: togglePanel, onkeydown: function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); togglePanel(); } } }, [
      h("span", { class: "zbadge" }, [icon("down", 18)]),
      countMini,
      h("div", { class: "ztext", style: "flex:1;min-width:0" }, [h("div", { class: "ztitle", text: "Downloaded" }), count]),
      chev,
    ]);
    var actions = h("div", { class: "zactions" }, [playBtn, shufBtn]);
    var el = h("div", { id: "zuno-dlpanel", class: panelOpen ? "open" : "" }, [head, actions, list]);
    panelRefs = { count: count, countMini: countMini, list: list, head: head, sig: "" };
    return el;
  }
  function togglePanel() {
    panelOpen = !panelOpen;
    writeJSON(OPEN_KEY, panelOpen);
    if (panelEl) { panelEl.classList.toggle("open", panelOpen); panelRefs.head.setAttribute("aria-expanded", String(panelOpen)); }
  }
  function currentTrackId() {
    try { var tabs = window.__zunoGetTabs && window.__zunoGetTabs(); var st = tabs && tabs.getActiveState(); return st && st.currentTrack && st.currentTrack.id; } catch (e) { return null; }
  }
  function renderPanel() {
    if (!panelRefs) return;
    var items = downloadedTracks();
    var n = items.length;
    var o = offline(), s = o && o.getState();
    var extra = s && (s.downloadingId || s.queued.length) ? " · " + ((s.downloadingId ? 1 : 0) + s.queued.length) + " saving" : "";
    panelRefs.count.textContent = n + (n === 1 ? " song" : " songs") + (extra || " · offline");
    panelRefs.count.title = n + " songs saved on this computer — they play without internet";
    panelRefs.countMini.textContent = String(n);
    panelEl.title = n + " downloaded songs";
    var playing = currentTrackId();
    var sig = items.map(function (e) { return e.track.id; }).join(",") + "|" + playing;
    if (sig === panelRefs.sig) return;
    panelRefs.sig = sig;
    var list = panelRefs.list;
    list.textContent = "";
    if (!n) {
      list.appendChild(h("div", { class: "zempty", text: autoDownload ? "Nothing yet. Songs you play 5+ times will be saved here automatically." : "Nothing downloaded yet." }));
      return;
    }
    if (artObserver) artObserver.disconnect();
    artObserver = new IntersectionObserver(function (es) {
      es.forEach(function (en) { if (en.isIntersecting) { artObserver.unobserve(en.target); loadArt(en.target); } });
    }, { root: list, rootMargin: "120px" });
    items.forEach(function (e) {
      var t = e.track;
      var art = h("div", { class: "zart", "data-id": t.id, "data-art": e.hasArtwork ? "1" : "0", "data-url": t.artworkUrl || "" });
      art.appendChild(icon("note", 16));
      var row = h("div", { class: "zrow" + (t.id === playing ? " playing" : ""), title: t.title + " — " + t.artist, onclick: function () { playDownloads(t.id, false); } }, [
        art,
        h("div", { style: "min-width:0;flex:1" }, [h("div", { class: "zt", text: t.title }), h("div", { class: "za", text: t.artist || "" })]),
      ]);
      list.appendChild(row);
      artObserver.observe(art);
    });
  }

  // ---------------------------------------------------------------- 4. music video backdrop
  // The playing song's music video, muted and frosted, behind the page header (where Zuno draws
  // its blurred artwork), plus a "Watch video" button that opens it full screen.
  var VKEY = { blur: "zuno.mod.video-blur.v1", on: "zuno.mod.video-bg.v1", preview: "zuno.mod.video-preview-q.v1", full: "zuno.mod.video-full-q.v1", ids: "zuno.mod.video-ids.v4" };
  var video = {
    on: readJSON(VKEY.on, true),
    preview: readJSON(VKEY.preview, "small"),
    full: readJSON(VKEY.full, "hd1080"),
    blur: readJSON(VKEY.blur, 7),
  };
  var BLUR_LEVELS = [[0, "None (clear)"], [2, "Very light"], [3, "Light"], [7, "Medium"], [12, "Strong"], [20, "Heavy"], [32, "Maximum"]];
  function applyBlur() {
    document.documentElement.style.setProperty("--zvid-blur", (Number(video.blur) || 0) + "px");
    document.documentElement.style.setProperty("--zvid-frost", Number(video.blur) > 0 ? "3px" : "0px");
  }
  applyBlur();
  // Per-song sync offset in seconds (video time = song time + offset), set with the fullscreen +/- buttons.
  VKEY.offsets = "zuno.mod.video-offsets.v1";
  var offsets = readJSON(VKEY.offsets, {});
  function offsetFor(trackId) { return Number(offsets[trackId]) || 0; }
  getSetting(VKEY.offsets).then(function (v) { if (v && typeof v === "object") { offsets = v; writeJSON(VKEY.offsets, v); } });
  var Q = { // YouTube quality name -> [label, player size used to request it]
    saved: ["Saved copy", 0, 0], tiny: ["144p", 256, 144], small: ["240p", 426, 240], medium: ["360p", 640, 360], large: ["480p", 854, 480],
    hd720: ["720p HD", 1280, 720], hd1080: ["1080p HD", 1920, 1080], hd1440: ["1440p", 2560, 1440], auto: ["Auto", 0, 0],
  };
  function setVideoSetting(k, v) {
    video[k] = v; writeJSON(VKEY[k], v); setSetting(VKEY[k], v);
    if (k === "on" && !v) destroyPreview();
    if (k === "preview" && preview.player) { destroyPreview(); }
    if (k === "full" && fs.el) applyFullQuality();
    if (k === "blur") applyBlur();
    videoTick();
  }
  ["on", "preview", "full", "blur"].forEach(function (k) {
    getSetting(VKEY[k]).then(function (v) { if (v != null && v !== video[k]) { video[k] = v; writeJSON(VKEY[k], v); if (k === "blur") applyBlur(); } });
  });

  // -- which video belongs to a song: YouTube Music pairs most songs with a "video version"
  var videoIds = readJSON(VKEY.ids, {});
  var lookups = {};
  function rememberVideoId(trackId, vid) {
    videoIds[trackId] = vid ? vid : { none: Date.now() };
    var keys = Object.keys(videoIds);
    if (keys.length > 400) keys.slice(0, keys.length - 400).forEach(function (k) { delete videoIds[k]; });
    writeJSON(VKEY.ids, videoIds);
  }
  function b64(str) { return btoa(unescape(encodeURIComponent(str))); }
  function decodeFrame(res) {
    var buf = res instanceof ArrayBuffer ? new Uint8Array(res) : res instanceof Uint8Array ? res : Uint8Array.from(res || []);
    var len = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(0, true);
    var meta = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + len)));
    return { meta: meta, body: new TextDecoder().decode(buf.subarray(4 + len)) };
  }
  function videoTypeOf(r) {
    try { return r.navigationEndpoint.watchEndpoint.watchEndpointMusicSupportedConfigs.watchEndpointMusicConfig.musicVideoType; } catch (e) { return null; }
  }
  function pickVideoId(json, trackId) {
    var found = null;
    (function walk(node, depth) {
      if (found !== null || !node || typeof node !== "object" || depth > 40) return;
      var w = node.playlistPanelVideoWrapperRenderer;
      if (w) {
        var prim = w.primaryRenderer && w.primaryRenderer.playlistPanelVideoRenderer;
        var cp = w.counterpart && w.counterpart[0] && w.counterpart[0].counterpartRenderer && w.counterpart[0].counterpartRenderer.playlistPanelVideoRenderer;
        if (prim && cp && (prim.videoId === trackId || cp.videoId === trackId)) {
          var pt = videoTypeOf(prim), ct = videoTypeOf(cp);
          found = pt && pt !== "MUSIC_VIDEO_TYPE_ATV" ? prim.videoId : ct && ct !== "MUSIC_VIDEO_TYPE_ATV" ? cp.videoId : cp.videoId !== trackId ? cp.videoId : prim.videoId;
          return;
        }
      }
      var r = node.playlistPanelVideoRenderer;
      if (r && r.videoId === trackId) {
        var t = videoTypeOf(r);
        if (t && t !== "MUSIC_VIDEO_TYPE_ATV" && t !== "MUSIC_VIDEO_TYPE_PODCAST_EPISODE") { found = trackId; return; }
      }
      for (var k in node) if (Object.prototype.hasOwnProperty.call(node, k)) walk(node[k], depth + 1);
    })(json, 0);
    return found;
  }
  function findVideoId(track) {
    var cached = videoIds[track.id];
    if (typeof cached === "string") return Promise.resolve(cached);
    if (cached && cached.none && Date.now() - cached.none < 86400000) return Promise.resolve(null);
    if (lookups[track.id]) return lookups[track.id];
    function post(endpoint, extra) {
      var body = { context: { client: { clientName: "WEB_REMIX", clientVersion: "1.20250219.01.00", hl: "en" } } };
      for (var k in extra) body[k] = extra[k];
      return raw("proxy_http_request", { input: {
        url: "https://music.youtube.com/youtubei/v1/" + endpoint + "?prettyPrint=false",
        method: "POST",
        headers: { "content-type": "application/json", "origin": "https://music.youtube.com", "x-youtube-client-name": "67", "x-youtube-client-version": "1.20250219.01.00" },
        body_base64: b64(JSON.stringify(body)),
        timeout_ms: 15000,
      } }).then(function (res) {
        var f = decodeFrame(res);
        if (f.meta.status < 200 || f.meta.status >= 300) throw new Error(endpoint + " HTTP " + f.meta.status);
        return { text: f.body, json: JSON.parse(f.body) };
      });
    }
    // YouTube Music search, "Videos" filter: the official video is normally the top match.
    function searchVideo() {
      var norm = function (x) {
        return String(x || "").toLowerCase().replace(/\(.*?\)|\[.*?\]/g, " ").replace(/\b(feat|ft)\.?\b.*$/, " ")
          .replace(/official|music|video|lyrics?|audio|hd|4k|remaster(ed)?/g, " ").replace(/[^a-z0-9\u00c0-\uffff]+/g, " ").trim();
      };
      var title = norm(track.title), artist = norm(String(track.artist || "").split(/,|&| x | and /i)[0]);
      return post("search", { query: track.title + " " + (track.artist || ""), params: "EgWKAQIQAWoKEAMQBBAJEAoQBQ==" }).then(function (r) {
        var items = [];
        (function walk(n, d) {
          if (!n || typeof n !== "object" || d > 45) return;
          if (n.musicResponsiveListItemRenderer) { items.push(n.musicResponsiveListItemRenderer); return; }
          for (var k in n) if (Object.prototype.hasOwnProperty.call(n, k)) walk(n[k], d + 1);
        })(r.json, 0);
        var best = null, bestScore = 0, bestGap = null;
        items.slice(0, 8).forEach(function (it, i) {
          var we = null, text = "";
          (function walk(n, d) {
            if (!n || typeof n !== "object" || d > 30) return;
            if (n.watchEndpoint && n.watchEndpoint.videoId && !we) we = n.watchEndpoint;
            if (typeof n.text === "string") text += " " + n.text;
            for (var k in n) if (Object.prototype.hasOwnProperty.call(n, k)) walk(n[k], d + 1);
          })(it, 0);
          if (!we) return;
          var t = norm(text), type = (we.watchEndpointMusicSupportedConfigs && we.watchEndpointMusicSupportedConfigs.watchEndpointMusicConfig || {}).musicVideoType || "";
          if (title && t.indexOf(title) < 0) return;          // must be the same song
          var score = 10 - i;
          if (artist && t.indexOf(artist) >= 0) score += 10;   // by the same artist
          if (type === "MUSIC_VIDEO_TYPE_OMV") score += 8;      // the official video
          if (type === "MUSIC_VIDEO_TYPE_ATV") return;          // a static cover, not a video
          if (/\b(live|cover|karaoke|reaction|slowed|nightcore|8d)\b/.test(t) && !/\b(live|cover|slowed)\b/.test(norm(track.title))) score -= 12;
          // Same length as the song usually means the same edit, which keeps the video in sync.
          var songLen = Number(track.durationSec) || 0, m = text.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/), vidLen = 0;
          if (m) vidLen = m[3] ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : (+m[1]) * 60 + (+m[2]);
          if (songLen && vidLen) {
            var gap = Math.abs(vidLen - songLen);
            score += gap <= 3 ? 9 : gap <= 8 ? 5 : gap <= 20 ? 0 : gap <= 45 ? -4 : -8;
          }
          if (score > bestScore) { bestScore = score; best = we.videoId; bestGap = songLen && vidLen ? vidLen - songLen : null; }
        });
        return { vid: best, r: r, candidates: items.length, lengthDiffSec: bestGap };
      });
    }
    function ask(audioOnly) {
      var body = { context: { client: { clientName: "WEB_REMIX", clientVersion: "1.20250219.01.00", hl: "en" } }, videoId: track.id, isAudioOnly: audioOnly };
      return raw("proxy_http_request", { input: {
        url: "https://music.youtube.com/youtubei/v1/next?prettyPrint=false",
        method: "POST",
        headers: { "content-type": "application/json", "origin": "https://music.youtube.com", "x-youtube-client-name": "67", "x-youtube-client-version": "1.20250219.01.00" },
        body_base64: b64(JSON.stringify(body)),
        timeout_ms: 15000,
      } }).then(function (res) {
        var f = decodeFrame(res);
        if (f.meta.status < 200 || f.meta.status >= 300) throw new Error("HTTP " + f.meta.status);
        return { text: f.body, json: JSON.parse(f.body) };
      });
    }
    function describe(r) {
      var t = r.text, i = t.indexOf('"' + track.id + '"');
      return { bytes: t.length, wrappers: (t.match(/playlistPanelVideoWrapperRenderer/g) || []).length,
        panels: (t.match(/playlistPanelVideoRenderer/g) || []).length, counterparts: (t.match(/counterpartRenderer/g) || []).length,
        types: (t.match(/MUSIC_VIDEO_TYPE_[A-Z_]+/g) || []).slice(0, 6), near: i >= 0 ? t.slice(Math.max(0, i - 120), i + 120) : "track id not in response" };
    }
    lookups[track.id] = ask(true).then(function (r) {
      var vid = pickVideoId(r.json, track.id);
      if (vid) return { vid: vid, r: r, how: "counterpart" };
      return searchVideo().then(function (o) { o.how = "search"; return o; });
    }).then(function (o) {
      rememberVideoId(track.id, o.vid);
      log("info", "music video lookup", { track: track.id, title: track.title, artist: track.artist, video: o.vid, how: o.how, candidates: o.candidates, lengthDiffSec: o.lengthDiffSec,
        response: o.vid ? undefined : describe(o.r) });
      return o.vid;
    }).catch(function (e) {
      log("warn", "music video lookup failed", { track: track.id, error: String(e && e.message || e) });
      return null; // not remembered: try again next time
    }).then(function (v) { delete lookups[track.id]; return v; });
    return lookups[track.id];
  }

  // -- YouTube's embedded player, driven directly over postMessage (no iframe_api script needed:
  //    the iframe speaks the same "widget" protocol that script uses under the hood).
  var ytSeq = 0;
  function loadYT() { return Promise.resolve(); }
  function makePlayer(host, w, h, vid, start, quality, onReady, onError) {
    var id = ++ytSeq, listeners = {}, info = { playerState: -1, currentTime: start || 0 }, ready = false, done = false;
    var origin = window.location.origin;
    var src = "https://www.youtube.com/embed/" + encodeURIComponent(vid) + "?" + [
      "enablejsapi=1", "autoplay=1", "mute=1", "controls=0", "disablekb=1", "fs=0", "iv_load_policy=3", "rel=0", "playsinline=1",
      "modestbranding=1", "start=" + Math.floor(start || 0), "origin=" + encodeURIComponent(origin),
      "widget_referrer=" + encodeURIComponent("https://music.youtube.com/"),
    ].join("&");
    var f = document.createElement("iframe");
    f.src = src; f.width = w; f.height = h;
    f.setAttribute("allow", "autoplay; encrypted-media");
    f.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    f.setAttribute("tabindex", "-1");
    f.style.border = "0";
    host.appendChild(f);
    function send(func, args) {
      try { f.contentWindow.postMessage(JSON.stringify({ event: "command", func: func, args: args || [], id: id, channel: "widget" }), "https://www.youtube.com"); } catch (e) {}
    }
    function emit(name, data) { (listeners[name] || []).forEach(function (fn) { try { fn({ data: data, target: player }); } catch (e) {} }); }
    var player = {
      getIframe: function () { return f; },
      getPlayerState: function () { return info.playerState; },
      getCurrentTime: function () { return info.currentTime || 0; },
      // Where the video is right now: the last report plus the time since it arrived.
      now: function () {
        var t = info.currentTime || 0;
        if (info.playerState === 1 && info.at) t += Math.min(2, (performance.now() - info.at) / 1000) * (info.playbackRate || 1);
        return t;
      },
      setPlaybackRate: function (r) { send("setPlaybackRate", [r]); },
      getPlaybackQuality: function () { return info.playbackQuality; },
      getAvailableQualityLevels: function () { return info.availableQualityLevels || []; },
      getVideoLoadedFraction: function () { return info.videoLoadedFraction || 0; },
      getVideoData: function () { return info.videoData || { video_id: vid }; },
      playVideo: function () { send("playVideo"); info.playerState = 3; },
      pauseVideo: function () { send("pauseVideo"); info.playerState = 2; },
      mute: function () { send("mute"); },
      seekTo: function (t) { send("seekTo", [t, true]); info.currentTime = t; info.at = performance.now(); },
      setPlaybackQuality: function (q) { send("setPlaybackQuality", [q]); },
      loadVideoById: function (o) { vid = o.videoId; info.videoData = { video_id: vid }; send("loadVideoById", [{ videoId: o.videoId, startSeconds: o.startSeconds || 0, suggestedQuality: o.suggestedQuality }]); send("mute"); },
      setSize: function (W, H) { f.width = W; f.height = H; },
      addEventListener: function (name, fn) { (listeners[name] = listeners[name] || []).push(fn); },
      destroy: function () { done = true; window.removeEventListener("message", onMsg); f.remove(); },
    };
    function onMsg(e) {
      if (e.source !== f.contentWindow) return;
      var m; try { m = typeof e.data === "string" ? JSON.parse(e.data) : e.data; } catch (x) { return; }
      if (!m || !m.event) return;
      if (m.event === "onReady" || (m.event === "initialDelivery" && !ready)) {
        if (!ready) {
          ready = true;
          log("info", "music video: player ready", { video: vid, quality: quality });
          send("mute");
          if (quality && quality !== "auto") send("setPlaybackQuality", [quality]);
          watchPlayer(player, quality || "auto");
          onReady(player);
        }
      }
      if ((m.event === "infoDelivery" || m.event === "initialDelivery") && m.info) {
        var prevState = info.playerState, prevQ = info.playbackQuality;
        for (var k in m.info) info[k] = m.info[k];
        if (m.info.currentTime !== undefined) info.at = performance.now();
        if (m.info.playerState !== undefined && m.info.playerState !== prevState) emit("onStateChange", m.info.playerState);
        if (m.info.playbackQuality && m.info.playbackQuality !== prevQ) emit("onPlaybackQualityChange", m.info.playbackQuality);
      }
      if (m.event === "onStateChange" && m.info !== info.playerState) { info.playerState = m.info; emit("onStateChange", m.info); }
      if (m.event === "onError") { log("warn", "music video: player error", { video: vid, code: m.info }); if (!done) onError(m.info); }
    }
    window.addEventListener("message", onMsg);
    // The iframe only reports back once told someone is listening.
    var tries = 0;
    function hello() {
      if (done || ready) return;
      try { f.contentWindow.postMessage(JSON.stringify({ event: "listening", id: id, channel: "widget" }), "https://www.youtube.com"); } catch (e) {}
      if (++tries < 60) setTimeout(hello, 250);
    }
    f.addEventListener("load", function () { log("info", "music video: frame loaded", { video: vid }); hello(); });
    setTimeout(function () { if (!ready && !done) log("warn", "music video: no reply from YouTube's player after 15 s", { video: vid }); }, 15000);
    return player;
  }

  // -- diagnostics: what this WebKit can decode, logged once at startup
  var videoCapable = true;
  (function codecReport() {
    var types = {
      vp9_webm: 'video/webm; codecs="vp9"', vp8_webm: 'video/webm; codecs="vp8"',
      h264_mp4: 'video/mp4; codecs="avc1.4d401f"', av1_mp4: 'video/mp4; codecs="av01.0.05M.08"',
      opus_webm: 'audio/webm; codecs="opus"', aac_mp4: 'audio/mp4; codecs="mp4a.40.2"',
    };
    var out = { mse: typeof MediaSource !== "undefined" };
    Object.keys(types).forEach(function (k) {
      var mse = false; try { mse = !!(window.MediaSource && MediaSource.isTypeSupported(types[k])); } catch (e) {}
      var cpt = ""; try { cpt = document.createElement("video").canPlayType(types[k]); } catch (e) {}
      out[k] = (mse ? "mse" : "-") + "/" + (cpt || "no");
    });
    // YouTube's player needs an audio format even when muted; without one the video stays black.
    videoCapable = /^mse/.test(out.opus_webm) || /^mse/.test(out.aac_mp4);
    out.youtubeVideoPossible = videoCapable;
    log("info", "video codec support", out);
  })();
  var stateNames = { "-1": "unstarted", 0: "ended", 1: "playing", 2: "paused", 3: "buffering", 5: "cued" };
  function watchPlayer(pl, label) {
    try {
      pl.addEventListener("onStateChange", function (e) {
        var info = { player: label, state: stateNames[e.data] || e.data };
        try { info.time = Math.round(pl.getCurrentTime()); info.quality = pl.getPlaybackQuality(); info.loaded = Math.round((pl.getVideoLoadedFraction() || 0) * 100); } catch (x) {}
        log("info", "music video state", info);
      });
      pl.addEventListener("onPlaybackQualityChange", function (e) { log("info", "music video quality", { player: label, quality: e.data }); });
    } catch (e) {}
    // After 8 s, report whether the video's clock is actually moving.
    setTimeout(function () {
      try {
        var a = pl.getCurrentTime();
        setTimeout(function () {
          try { log("info", "music video progress check", { player: label, state: stateNames[pl.getPlayerState()], movedSec: Math.round((pl.getCurrentTime() - a) * 10) / 10, quality: pl.getPlaybackQuality(), levels: (pl.getAvailableQualityLevels() || []).join(",") }); } catch (x) {}
        }, 3000);
      } catch (x) {}
    }, 8000);
  }

  // -- current playback, from Zuno itself
  function playback() {
    try {
      var st = window.__zunoGetTabs().getActiveState();
      var p = window.__zunoPlayer;
      return { track: st.currentTrack, playing: st.status === "playing" || st.status === "loading", time: p.getCurrentTime() || 0 };
    } catch (e) {
      if (!playback.warned) { playback.warned = true; log("warn", "music video: cannot read playback", { error: String(e && e.message || e) }); }
      return { track: null, playing: false, time: 0 };
    }
  }
  // Keeps a video on the song's clock. Small drifts are corrected with a jump that aims slightly
  // ahead, by how long jumps have been taking to land on this connection (learned as it goes).
  var SEEK_LEAD = 0.15; // a jump in YouTube's player takes a moment to land
  function syncPlayer(pl, pb) {
    if (!pl || !pl.getPlayerState) return;
    if (pl.isFile) return syncFile(pl, pb);
    try {
      var state = pl.getPlayerState(); // 1 playing, 2 paused, 3 buffering
      var now = performance.now();
      // Every play/pause command makes YouTube flash its big icon, so send them sparingly.
      if (pb.playing && state !== 1 && state !== 3 && (!pl._cmdAt || now - pl._cmdAt > 2500)) { pl.playVideo(); pl._cmdAt = now; }
      if (!pb.playing && state === 1 && (!pl._cmdAt || now - pl._cmdAt > 1000)) { pl.pauseVideo(); pl._cmdAt = now; }
      if (state === 3) return;
      var target = pb.time + offsetFor(pb.track && pb.track.id);
      if (target < 0) return;
      if (pl._seekAt && now - pl._seekAt < 2000) return; // let the last jump land
      var d = (pl.now ? pl.now() : pl.getCurrentTime()) - target;
      if (Math.abs(d) > (pb.playing ? 0.4 : 0.8)) {
        pl.seekTo(target + (pb.playing ? SEEK_LEAD : 0), true);
        pl._seekAt = now;
      }
    } catch (e) {}
  }

  // Saved copies play from disk on the same clock as the song, so they barely drift. WebKit on
  // Linux turns every speed change and every jump into a pipeline flush (a black blink), so:
  // never change speed, and jump only when clearly off, at most once every few seconds.
  function syncFile(pl, pb) {
    try {
      var state = pl.getPlayerState(), now = performance.now();
      if (pb.playing && state === 2) pl.playVideo();
      if (!pb.playing && state !== 2) pl.pauseVideo();
      if (pl.el && pl.el.playbackRate !== 1) pl.el.playbackRate = 1;
      var target = pb.time + offsetFor(pb.track && pb.track.id);
      if (target < 0) {
        // The song's intro is longer: hold the video's first frame until its moment comes.
        if (state !== 2) pl.pauseVideo();
        if (pl.now() > 0.05 && (!pl._seekAt || now - pl._seekAt > 1000)) { pl.seekTo(0); pl._seekAt = now; }
        return;
      }
      var d = pl.now() - target;
      var limit = pb.playing ? 0.3 : 0.2, wait = pb.playing ? 4000 : 800;
      if (Math.abs(d) > limit && (!pl._seekAt || now - pl._seekAt > wait)) {
        pl.seekTo(target + (pb.playing ? 0.05 : 0));
        pl._seekAt = now;
      }
    } catch (e) {}
  }

  // ---------------------------------------------------------------- 5. saved music videos
  // A small copy of each music video, saved beside the music downloads ("zv_<id>.bin"), so it
  // plays without streaming (and offline), straight from disk, in near-perfect sync.
  VKEY.cache = "zuno.mod.video-cache-on.v1"; VKEY.cacheQ = "zuno.mod.video-cache-q.v1"; VKEY.cacheMax = "zuno.mod.video-cache-max.v1";
  VKEY.cacheIdx = "zuno.mod.video-cache-index.v1";
  video.cache = readJSON(VKEY.cache, true);
  video.cacheQ = readJSON(VKEY.cacheQ, 240);
  video.cacheMax = readJSON(VKEY.cacheMax, 2048); // MB
  ["cache", "cacheQ", "cacheMax"].forEach(function (k) {
    getSetting(VKEY[k]).then(function (v) { if (v != null && v !== video[k]) { video[k] = v; writeJSON(VKEY[k], v); } });
  });
  var vcache = readJSON(VKEY.cacheIdx, {}); // videoId -> { bytes, mime, height, at, used }
  getSetting(VKEY.cacheIdx).then(function (v) { if (v && typeof v === "object" && !Object.keys(vcache).length) { vcache = v; writeJSON(VKEY.cacheIdx, v); } });
  var idxTimer = 0;
  function saveCacheIndex() {
    writeJSON(VKEY.cacheIdx, vcache);
    clearTimeout(idxTimer);
    idxTimer = setTimeout(function () { setSetting(VKEY.cacheIdx, vcache); }, 3000);
  }
  function videoCacheBytes() {
    var t = 0;
    for (var k in vcache) t += Number(vcache[k].bytes) || 0;
    return t;
  }
  function reconcileVideoCache(onDisk) {
    var changed = false;
    for (var k in vcache) if (!(k in onDisk)) { delete vcache[k]; changed = true; }
    for (var d in onDisk) if (!vcache[d]) { raw("offline_audio_remove", { trackId: "zv_" + d }).catch(function () {}); } // unknown leftovers
    if (changed) saveCacheIndex();
  }
  function removeSavedVideo(vid) {
    delete vcache[vid];
    saveCacheIndex();
    return raw("offline_audio_remove", { trackId: "zv_" + vid }).catch(function () {});
  }
  function trimVideoCache() {
    var max = (Number(video.cacheMax) || 2048) * 1048576;
    var ids = Object.keys(vcache).sort(function (a, b) { return (vcache[a].used || 0) - (vcache[b].used || 0); });
    var total = videoCacheBytes();
    while (total > max && ids.length) {
      var id = ids.shift();
      if (id === current.vid) continue;
      total -= Number(vcache[id].bytes) || 0;
      log("info", "saved video removed to make room", { video: id });
      removeSavedVideo(id);
    }
  }

  // Zuno's own YouTube connection (the "download" client it uses for music downloads).
  function dataSource() {
    try {
      var t = window.__zunoGetTabs();
      return t.dataSource || t.getActivePlayer().dataSource || null;
    } catch (e) { return null; }
  }
  function resolveVideoFile(vid) {
    var ds = dataSource();
    if (!ds || typeof ds.getClient !== "function") return Promise.reject(new Error("Zuno's YouTube connection isn't reachable"));
    var want = Number(video.cacheQ) || 240;
    var run = function () {
      return Promise.resolve(ds.getClient("download")).then(function (yt) {
        return Promise.resolve(typeof ds.attestForTrack === "function" ? ds.attestForTrack(yt, vid) : undefined).then(function (pot) {
          return yt.getBasicInfo(vid, pot ? { po_token: pot } : undefined).then(function (info) {
            var all = (info.streaming_data && info.streaming_data.adaptive_formats) || [];
            var vids = all.filter(function (f) { return f.mime_type && f.mime_type.indexOf("video/") === 0 && !f.has_audio; });
            if (!vids.length) throw new Error("YouTube offered no video-only file. Offered: " + all.map(function (f) { return f.mime_type; }).slice(0, 6).join(", "));
            function rank(f) {
              var h = f.height || 0, mt = f.mime_type;
              var codec = /vp09|vp9/.test(mt) ? 0 : /avc1/.test(mt) ? 2 : /av01/.test(mt) ? 6 : 8;
              return Math.abs(h - want) * 10 + (h > want ? 15 : 0) + codec;
            }
            vids.sort(function (a, b) { return rank(a) - rank(b); });
            var f = vids[0];
            return Promise.resolve(f.decipher(yt.session.player)).then(function (u) {
              if (typeof ds.withSessionClientVersion === "function") u = ds.withSessionClientVersion(u, yt);
              if (!u) throw new Error("empty video URL");
              return { url: u, mime: (f.mime_type || "video/webm").split(";")[0], height: f.height, bytes: Number(f.content_length) || 0, itag: f.itag };
            });
          });
        });
      });
    };
    return typeof ds.withDownloadLock === "function" ? ds.withDownloadLock(run) : run();
  }

  var saveQueue = [], saving = null, saveFailed = {}, videoTrack = {};
  function wantSavedVideo(vid, trackId) {
    if (trackId) videoTrack[vid] = trackId;
    if (!video.cache || !vid || vcache[vid] || saving === vid || saveQueue.indexOf(vid) >= 0) return;
    if (saveFailed[vid] && Date.now() - saveFailed[vid] < 3600000) return;
    saveQueue.push(vid);
    pumpSaves();
  }
  function pumpSaves() {
    if (saving || !saveQueue.length) return;
    var vid = saving = saveQueue.shift();
    var t0 = Date.now();
    resolveVideoFile(vid).then(function (f) {
      log("info", "saving music video", { video: vid, height: f.height, itag: f.itag, mime: f.mime, sizeMb: Math.round(f.bytes / 104857.6) / 10 });
      return raw("offline_audio_save", { url: f.url, trackId: "zv_" + vid }).then(function (bytes) {
        vcache[vid] = { bytes: Number(bytes) || f.bytes, mime: f.mime, height: f.height, at: Date.now(), used: Date.now() };
        saveCacheIndex();
        log("info", "music video saved", { video: vid, sizeMb: Math.round((Number(bytes) || 0) / 104857.6) / 10, seconds: Math.round((Date.now() - t0) / 1000) });
        trimVideoCache();
        videoTick(); // switch to the saved copy straight away
        var tid = videoTrack[vid];
        if (tid && !(tid in offsets) && vid !== tid) autoAlign(tid, vid);
      });
    }).catch(function (e) {
      saveFailed[vid] = Date.now();
      log("warn", "saving music video failed", { video: vid, error: String(e && e.message || e).slice(0, 400) });
    }).then(function () {
      saving = null;
      setTimeout(pumpSaves, 1500);
    });
  }

  // A plain <video> playing the saved copy, with the same controls as the YouTube player.
  function makeFilePlayer(host, vid, start, onReady, onError) {
    var v = document.createElement("video");
    v.muted = true; v.defaultMuted = true; v.playsInline = true; v.preload = "auto";
    v.setAttribute("muted", ""); v.setAttribute("playsinline", "");
    v.className = "zvid-file";
    host.appendChild(v);
    var gone = false;
    var player = {
      isFile: true,
      el: v,
      getIframe: function () { return v; },
      getPlayerState: function () { return v.ended ? 0 : v.paused ? 2 : v.readyState < 3 ? 3 : 1; },
      playVideo: function () { var p = v.play(); if (p && p.catch) p.catch(function () {}); },
      pauseVideo: function () { v.pause(); },
      getCurrentTime: function () { return v.currentTime; },
      now: function () { return v.currentTime; },
      seekTo: function (t) { try { v.currentTime = Math.max(0, t); } catch (e) {} },
      setPlaybackRate: function (r) { if (v.playbackRate !== r) v.playbackRate = r; },
      mute: function () { v.muted = true; },
      setPlaybackQuality: function () {},
      loadVideoById: function () {},
      getVideoData: function () { return { video_id: vid }; },
      setSize: function (w, h) { v.style.width = w + "px"; v.style.height = h + "px"; },
      getPlaybackQuality: function () { return ((vcache[vid] || {}).height || "?") + "p saved"; },
      getAvailableQualityLevels: function () { return []; },
      getVideoLoadedFraction: function () { return 1; },
      addEventListener: function () {},
      destroy: function () { gone = true; try { v.pause(); v.removeAttribute("src"); v.load(); } catch (e) {} v.remove(); },
    };
    raw("offline_audio_source", { trackId: "zv_" + vid, mimeType: (vcache[vid] || {}).mime || "video/webm" }).then(function (src) {
      if (gone) return;
      v.addEventListener("loadeddata", function once() {
        v.removeEventListener("loadeddata", once);
        try { v.currentTime = Math.max(0, start || 0); } catch (e) {}
        log("info", "music video: playing saved copy", { video: vid, height: (vcache[vid] || {}).height });
        onReady(player);
      });
      v.addEventListener("error", function () {
        if (gone) return;
        log("warn", "saved music video failed to play", { video: vid, code: v.error && v.error.code });
        onError("file");
      });
      v.src = src.url;
    }).catch(function (e) {
      log("warn", "saved music video unavailable", { video: vid, error: String(e && e.message || e) });
      if (!gone) onError("file");
    });
    if (vcache[vid]) { vcache[vid].used = Date.now(); saveCacheIndex(); }
    return player;
  }

  // ---------------------------------------------------------------- 6. automatic sync
  // Official videos often have an intro or a different edit. Fetch a small, low-bitrate copy of
  // the song's audio and of the video's audio, compare their beat patterns, and work out how far
  // apart they are. The result becomes the song's sync offset (the fullscreen +/- still overrides it).
  function decodeFrameBytes(res) {
    var buf = res instanceof ArrayBuffer ? new Uint8Array(res) : res instanceof Uint8Array ? res : Uint8Array.from(res || []);
    var len = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(0, true);
    var meta = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + len)));
    return { meta: meta, body: buf.slice(4 + len) };
  }
  function resolveSmallAudio(id) {
    var ds = dataSource();
    if (!ds || typeof ds.getClient !== "function") return Promise.reject(new Error("no YouTube connection"));
    var run = function () {
      return Promise.resolve(ds.getClient("download")).then(function (yt) {
        return Promise.resolve(typeof ds.attestForTrack === "function" ? ds.attestForTrack(yt, id) : undefined).then(function (pot) {
          return yt.getBasicInfo(id, pot ? { po_token: pot } : undefined).then(function (info) {
            var a = ((info.streaming_data && info.streaming_data.adaptive_formats) || []).filter(function (f) {
              return f.mime_type && f.mime_type.indexOf("audio/") === 0;
            });
            a.sort(function (x, y) { return (x.bitrate || 1e9) - (y.bitrate || 1e9); }); // smallest is plenty
            var f = a[0];
            if (!f) throw new Error("no audio offered for " + id);
            return Promise.resolve(f.decipher(yt.session.player)).then(function (u) {
              if (typeof ds.withSessionClientVersion === "function") u = ds.withSessionClientVersion(u, yt);
              var clen = Number(f.content_length) || 0;
              return clen ? u + (u.indexOf("?") >= 0 ? "&" : "?") + "range=0-" + (clen - 1) : u;
            });
          });
        });
      });
    };
    return typeof ds.withDownloadLock === "function" ? ds.withDownloadLock(run) : run();
  }
  function fetchBytes(url) {
    return raw("proxy_http_request", { input: { url: url, method: "GET", headers: {}, timeout_ms: 60000 } }).then(function (res) {
      var f = decodeFrameBytes(res);
      if (f.meta.status < 200 || f.meta.status >= 300) throw new Error("HTTP " + f.meta.status);
      return f.body.buffer;
    });
  }
  var actx = null;
  function decodeAudio(bytes) {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    return new Promise(function (resolve, reject) {
      var p = actx.decodeAudioData(bytes, resolve, reject);
      if (p && p.then) p.then(resolve, reject);
    });
  }
  // Onset strength (how sharply loudness rises) every ~20 ms over the first 150 s.
  var HOP = 0.02;
  function onsetEnvelope(buf) {
    var sr = buf.sampleRate, hop = Math.round(sr * HOP), n = Math.min(buf.length, Math.round(sr * 150));
    var ch = [];
    for (var c = 0; c < buf.numberOfChannels; c++) ch.push(buf.getChannelData(c));
    var frames = Math.floor(n / hop), env = new Float32Array(frames), prev = 0;
    for (var i = 0; i < frames; i++) {
      var sum = 0, o = i * hop;
      for (var j = 0; j < hop; j += 2) { var v = 0; for (c = 0; c < ch.length; c++) v += ch[c][o + j]; sum += v * v; }
      var e = Math.log(1e-6 + sum / (hop / 2));
      env[i] = Math.max(0, e - prev);
      prev = e;
    }
    var mean = 0; for (i = 0; i < frames; i++) mean += env[i]; mean /= frames || 1;
    var sd = 0; for (i = 0; i < frames; i++) { env[i] -= mean; sd += env[i] * env[i]; }
    sd = Math.sqrt(sd / (frames || 1)) || 1;
    for (i = 0; i < frames; i++) env[i] /= sd;
    return env;
  }
  // Positive result: the video's audio is that many seconds later than the song's.
  function bestLag(song, vid, maxSec) {
    var maxLag = Math.round(maxSec / HOP), best = 0, bestScore = -1e9, scores = [];
    for (var L = -maxLag; L <= maxLag; L++) {
      var sum = 0, cnt = 0;
      var i0 = Math.max(0, -L), i1 = Math.min(song.length, vid.length - L);
      for (var i = i0; i < i1; i++) { sum += song[i] * vid[i + L]; cnt++; }
      var sc = cnt > 500 ? sum / cnt : -1e9;
      scores.push(sc);
      if (sc > bestScore) { bestScore = sc; best = L; }
    }
    // Confidence: how far the peak stands above the typical score.
    var arr = scores.filter(function (x) { return x > -1e8; }).sort(function (a, b) { return a - b; });
    var median = arr[Math.floor(arr.length / 2)] || 0, spread = (arr[Math.floor(arr.length * 0.9)] - median) || 1e-6;
    return { seconds: best * HOP, confidence: (bestScore - median) / spread };
  }
  var aligning = {};
  function autoAlign(trackId, vid) {
    if (aligning[trackId]) return;
    aligning[trackId] = true;
    var t0 = Date.now();
    Promise.all([
      resolveSmallAudio(trackId).then(fetchBytes).then(decodeAudio),
      resolveSmallAudio(vid).then(fetchBytes).then(decodeAudio),
    ]).then(function (bufs) {
      var a = onsetEnvelope(bufs[0]), b = onsetEnvelope(bufs[1]);
      var r = bestLag(a, b, 40);
      var info = { track: trackId, video: vid, offsetSec: Math.round(r.seconds * 100) / 100, confidence: Math.round(r.confidence * 10) / 10, seconds: Math.round((Date.now() - t0) / 1000) };
      if (trackId in offsets) { info.kept = "manual offset already set"; log("info", "auto-sync measured", info); return; }
      if (r.confidence >= 3 && Math.abs(r.seconds) >= 0.05) {
        offsets[trackId] = Math.round(r.seconds * 100) / 100;
        offsets["auto:" + trackId] = true;
        writeJSON(VKEY.offsets, offsets); setSetting(VKEY.offsets, offsets);
        info.applied = true;
        if (fs.showOff) fs.showOff();
      } else if (r.confidence >= 3) {
        offsets[trackId] = 0; offsets["auto:" + trackId] = true;
        writeJSON(VKEY.offsets, offsets); setSetting(VKEY.offsets, offsets);
        info.applied = "already in sync";
      } else info.applied = false;
      log("info", "auto-sync", info);
    }).catch(function (e) {
      log("warn", "auto-sync failed", { track: trackId, video: vid, error: String(e && e.message || e).slice(0, 300) });
    });
  }

  // -- the frosted preview behind the header
  var preview = { host: null, player: null, vid: null, ambient: null, box: null };
  function destroyPreview() {
    try { preview.player && preview.player.destroy(); } catch (e) {}
    if (preview.host) preview.host.remove();
    preview.host = preview.player = preview.vid = preview.ambient = preview.box = preview.mode = null;
    placeWatchButton();
  }
  function fitPreview() {
    if (!preview.host || !preview.box) return;
    var q = Q[video.preview] || Q.small, w = q[1] || 426, h = q[2] || 240;
    var W = preview.host.clientWidth, H = preview.host.clientHeight;
    var s = Math.max(W / w, H / h) * 1.12; // a little extra so the blurred edges stay off-screen
    preview.box.style.width = w + "px"; preview.box.style.height = h + "px";
    preview.box.style.transform = "translate(-50%,-50%) scale(" + s + ")";
  }
  var waitingSince = {};
  function ensurePreview(ambient, vid, pb) {
    var mode;
    if (vcache[vid]) mode = "file";
    else if (video.cache && !saveFailed[vid]) {
      // Saving is on: the small copy is usually ready in a few seconds, and a saved copy plays
      // without YouTube's icons and in much tighter sync, so wait for it rather than stream.
      wantSavedVideo(vid, pb.track && pb.track.id);
      if (!waitingSince[vid]) waitingSince[vid] = Date.now();
      mode = Date.now() - waitingSince[vid] > 25000 ? "stream" : "wait";
    } else mode = "stream";
    if (mode === "wait") {
      if (preview.vid !== vid) destroyPreview();
      return;
    }
    if (preview.ambient === ambient && preview.vid === vid && preview.mode === mode && preview.host && preview.host.isConnected) return;

    // Build the new layer beside the old one and fade over, instead of cutting to black.
    var nowMs = Date.now();
    ensurePreview.builds = (ensurePreview.builds || []).filter(function (t) { return nowMs - t < 60000; });
    ensurePreview.builds.push(nowMs);
    if (ensurePreview.builds.length <= 3 || ensurePreview.builds.length % 10 === 0)
      log(ensurePreview.builds.length > 5 ? "warn" : "info", "music video: background layer built", {
        video: vid, mode: mode, sameVideo: preview.vid === vid, sameBackdrop: preview.ambient === ambient, inLastMinute: ensurePreview.builds.length });
    var old = preview.host && preview.host.isConnected ? { host: preview.host, player: preview.player } : null;
    if (old && preview.ambient !== ambient) { try { old.player && old.player.destroy(); } catch (e) {} old.host.remove(); old = null; }
    var host = h("div", { class: "zvid-host" });
    var box = h("div", { class: "zvid-box" });
    host.appendChild(box);
    host.appendChild(h("div", { class: "zvid-frost" }));
    ambient.appendChild(host);
    preview.host = host; preview.box = box; preview.ambient = ambient; preview.vid = vid; preview.mode = mode; preview.player = null;
    new ResizeObserver(fitPreview).observe(host);
    fitPreview();
    function dropOld() {
      if (!old) return;
      var o = old; old = null;
      setTimeout(function () { try { o.player && o.player.destroy(); } catch (e) {} o.host.remove(); }, 1300);
    }
    function ready() {
      if (preview.host !== host) return;
      host.classList.add("ready");
      dropOld();
      placeWatchButton();
    }
    var q = Q[video.preview] || Q.small;
    if (mode === "file") {
      preview.player = makeFilePlayer(box, vid, pb.time + offsetFor(pb.track && pb.track.id), ready, function () {
        removeSavedVideo(vid); // broken copy: drop it, stream next time round
        dropOld();
        if (preview.host === host) destroyPreview();
      });
      return;
    }
    preview.player = makePlayer(box, q[1] || 426, q[2] || 240, vid, pb.time + offsetFor(pb.track && pb.track.id), video.preview, ready, function (code) {
      log("warn", "music video cannot be embedded", { video: preview.vid, code: code });
      if (current.trackId) rememberVideoId(current.trackId, null);
      dropOld();
      if (preview.host === host) destroyPreview();
    });
  }

  // -- the "Watch video" button
  var watchBtn = null;
  function placeWatchButton() {
    var show = !!(preview.host && preview.host.classList.contains("ready") && preview.ambient && preview.ambient.isConnected && !fs.el);
    if (!show) { if (watchBtn) watchBtn.style.display = "none"; return; }
    if (!watchBtn) {
      watchBtn = h("button", { type: "button", class: "zvid-watch", title: "Watch the music video full screen", onclick: openFullscreen });
      watchBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z"/></svg><span>Watch video</span><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
      document.body.appendChild(watchBtn);
    }
    // Top row, right of the search bar: the same spot on every page.
    var r = preview.ambient.getBoundingClientRect();
    var search = document.querySelector('input[placeholder^="Search artists"]');
    if (!search) {
      var walker = document.createTreeWalker(document.querySelector("main") || document.body, NodeFilter.SHOW_TEXT, {
        acceptNode: function (n) { return /^\s*Search artists/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP; },
      });
      var tn = walker.nextNode();
      search = tn && tn.parentElement;
    }
    // The whole search bar (the one holding the "Ctrl Space" hint), not just its text box.
    var row = search;
    while (row && row.parentElement && !/Ctrl/.test(row.textContent || "")) row = row.parentElement;
    var sr = row ? row.getBoundingClientRect() : null;
    var free = sr ? r.right - sr.right - 24 : 999;
    watchBtn.classList.toggle("compact", free < 170);
    var visible = r.bottom > 80 && (!sr || sr.bottom > 0);
    watchBtn.style.display = visible ? "" : "none";
    // Beside the search bar when there is room, otherwise just under its right end.
    var top = !sr ? r.top + 30 : free >= 50 ? sr.top + sr.height / 2 : sr.bottom + 28;
    watchBtn.style.top = top + "px";
    watchBtn.style.right = Math.max(12, window.innerWidth - r.right + 14) + "px";
  }
  window.addEventListener("scroll", function () { if (watchBtn) placeWatchButton(); }, true);
  window.addEventListener("resize", function () { placeWatchButton(); if (fs.el) fitFull(); });

  // -- full screen player
  var fs = { el: null, box: null, player: null, quality: null, hideTimer: 0 };
  function setWindowFullscreen(on) {
    return raw("plugin:window|set_fullscreen", { label: "main", value: on }).catch(function () {
      try { on ? document.documentElement.requestFullscreen() : document.exitFullscreen(); } catch (e) {}
    });
  }
  function fitFull() {
    if (!fs.el || !fs.box) return;
    var q = Q[video.full] || Q.hd1080, W = window.innerWidth, H = window.innerHeight;
    var w = q[1] || W, hh = q[2] || H;
    var vw = Math.min(W, H * 16 / 9), vh = vw * 9 / 16; // 16:9 area that fits the screen
    var s = q[1] ? vw / w : 1;
    fs.box.style.width = (q[1] ? w : vw) + "px"; fs.box.style.height = (q[1] ? hh : vh) + "px";
    fs.box.style.transform = "translate(-50%,-50%) scale(" + s + ")";
    try { fs.player && fs.player.setSize && fs.player.setSize(q[1] ? w : vw, q[1] ? hh : vh); } catch (e) {}
  }
  function applyFullQuality() {
    if (!fs.el) return;
    fs.qualitySelect.value = video.full;
    fitFull();
    var pb = playback();
    try { fs.player.setPlaybackQuality(video.full); fs.player.loadVideoById({ videoId: current.vid, startSeconds: pb.time, suggestedQuality: video.full }); } catch (e) {}
  }
  function wakeControls() {
    if (!fs.el) return;
    fs.el.classList.remove("idle");
    clearTimeout(fs.hideTimer);
    fs.hideTimer = setTimeout(function () { fs.el && fs.el.classList.add("idle"); }, 2500);
  }
  function openFullscreen() {
    if (fs.el || !current.vid) return;
    var pb = playback();
    var el = h("div", { class: "zvid-fs", role: "dialog", "aria-label": "Music video" });
    var box = h("div", { class: "zvid-fsbox" });
    var shield = h("div", { class: "zvid-shield", title: "Click to play / pause", onclick: function () { try { window.__zunoPlayer.togglePlayPause(); } catch (e) {} }, ondblclick: closeFullscreen });
    var sel = h("select", { class: "zvid-q", title: "Video quality", onchange: function () { setVideoSetting("full", sel.value); } });
    ["auto", "hd720", "hd1080", "hd1440", "large", "saved"].forEach(function (k) { sel.appendChild(h("option", { value: k, text: Q[k][0] })); });
    sel.value = video.full;
    var t = pb.track || {};
    var offLabel = h("span", { class: "zvid-off" });
    function showOff() { var o = offsetFor(playback().track && playback().track.id); offLabel.textContent = (o > 0 ? "+" : "") + o.toFixed(1) + "s"; }
    function nudge(dv) {
      var tr = playback().track; if (!tr) return;
      var o = Math.round((offsetFor(tr.id) + dv) * 10) / 10;
      if (o) offsets[tr.id] = o; else delete offsets[tr.id];
      writeJSON(VKEY.offsets, offsets); setSetting(VKEY.offsets, offsets);
      showOff(); wakeControls();
      if (fs.player) fs.player._seekAt = 0;
    }
    showOff();
    fs.showOff = showOff;
    var sync = h("div", { class: "zvid-sync", title: "If the video runs ahead or behind the song, nudge it. Saved for this song." }, [
      h("span", { text: "Sync" }),
      h("button", { type: "button", text: "−", title: "Video earlier (−0.1 s)", onclick: function () { nudge(-0.1); } }),
      offLabel,
      h("button", { type: "button", text: "+", title: "Video later (+0.1 s)", onclick: function () { nudge(0.1); } }),
      h("button", { type: "button", text: "↺", title: "Reset", onclick: function () { nudge(-offsetFor(playback().track && playback().track.id)); } }),
    ]);
    var bar = h("div", { class: "zvid-bar" }, [
      h("div", { class: "zvid-name" }, [h("b", { text: t.title || "" }), h("span", { text: t.artist ? "  ·  " + t.artist : "" })]),
      sync,
      sel,
      h("button", { type: "button", class: "zvid-close", title: "Exit full screen (Esc)", onclick: closeFullscreen, text: "✕" }),
    ]);
    el.appendChild(box); el.appendChild(shield); el.appendChild(bar);
    el.addEventListener("mousemove", wakeControls);
    document.body.appendChild(el);
    fs.el = el; fs.box = box; fs.qualitySelect = sel; fs.name = bar.firstChild;
    placeWatchButton();
    setWindowFullscreen(true);
    fitFull(); wakeControls();
    var q = Q[video.full] || Q.hd1080;
    if (video.full === "saved" && vcache[current.vid]) {
      fs.player = makeFilePlayer(box, current.vid, pb.time, function (pl) { fitFull(); syncPlayer(pl, playback()); }, function () {});
      return;
    }
    loadYT().then(function () {
      if (fs.el !== el) return;
      fs.player = makePlayer(box, q[1] || window.innerWidth, q[2] || window.innerHeight, current.vid, pb.time, video.full, function (pl) {
        fitFull(); syncPlayer(pl, playback());
        setTimeout(function () {
          if (fs.el !== el) return;
          var st = -1, a = 0;
          try { st = pl.getPlayerState(); a = pl.getCurrentTime(); } catch (e) {}
          setTimeout(function () {
            if (fs.el !== el) return;
            var moved = 0; try { moved = pl.getCurrentTime() - a; } catch (e) {}
            if (playback().playing && moved < 0.5 && vcache[current.vid]) {
              log("info", "full screen: streaming stalled, using the saved copy", { video: current.vid });
              try { fs.player.destroy(); } catch (e) {}
              fs.player = makeFilePlayer(box, current.vid, playback().time, function () { fitFull(); }, function () {});
              return;
            }
            if (playback().playing && moved < 0.5)
              el.appendChild(h("div", { class: "zvid-msg", text: "The video isn't starting here. Zuno may be running on its built-in media plugins, which can't play YouTube video. Press Esc to go back." }));
          }, 3000);
        }, 6000);
      }, function (code) { log("warn", "full screen video failed", { code: code }); closeFullscreen(); });
    });
  }
  function closeFullscreen() {
    if (!fs.el) return;
    try { fs.player && fs.player.destroy(); } catch (e) {}
    fs.el.remove();
    clearTimeout(fs.hideTimer);
    fs.el = fs.box = fs.player = null;
    setWindowFullscreen(false);
    placeWatchButton();
  }
  window.addEventListener("keydown", function (e) { if (fs.el && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFullscreen(); } }, true);

  // -- the loop that keeps it all in step with Zuno
  var current = { trackId: null, vid: null };
  function videoTick() {
    if (!videoCapable) { destroyPreview(); if (fs.el) closeFullscreen(); return; }
    var pb = playback();
    var ambient = document.querySelector('[data-fx="ambient"]');
    var track = pb.track;
    if (!track || track.source === "local") {
      if (track && current.trackId !== track.id) log("info", "music video skipped", { track: track.id, reason: "local file" });
      current.trackId = track && track.id; current.vid = null;
      destroyPreview(); if (fs.el) closeFullscreen();
      return;
    }
    if (track.id !== current.trackId) {
      current.trackId = track.id; current.vid = undefined;
      var id = track.id;
      log("info", "music video: song changed", { track: id, title: track.title, source: track.source, playing: pb.playing, backdrop: !!ambient, enabled: !!video.on });
      findVideoId(track).then(function (vid) { if (current.trackId === id) { current.vid = vid; videoTick(); } });
      if (fs.el && fs.name) { fs.name.firstChild.textContent = track.title || ""; fs.name.lastChild.textContent = track.artist ? "  ·  " + track.artist : ""; if (fs.showOff) fs.showOff(); }
    }
    if (!current.vid) { destroyPreview(); return; }
    if (fs.el && fs.player && fs.player.isFile && fs.player.getVideoData().video_id !== current.vid) {
      try { fs.player.destroy(); } catch (e) {}
      fs.player = vcache[current.vid]
        ? makeFilePlayer(fs.box, current.vid, pb.time, function () { fitFull(); }, function () {})
        : makePlayer(fs.box, (Q[video.full] || Q.hd1080)[1] || window.innerWidth, (Q[video.full] || Q.hd1080)[2] || window.innerHeight, current.vid, pb.time, video.full, function (pl) { fitFull(); }, function () {});
    }
    if (fs.el && fs.player && fs.player.getVideoData) {
      try { if (fs.player.getVideoData().video_id !== current.vid) fs.player.loadVideoById({ videoId: current.vid, startSeconds: pb.time, suggestedQuality: video.full }); } catch (e) {}
      syncPlayer(fs.player, pb);
    }
    if (video.on && ambient) {
      ensurePreview(ambient, current.vid, pb);
      syncPlayer(preview.player, pb);
    } else destroyPreview();
    placeWatchButton();
  }
  setInterval(videoTick, 500);

  // -- settings section (Settings page, after "Playback")
  function injectVideoSettings() {
    var anchor = document.querySelector('section[aria-labelledby="playback-settings-title"]');
    if (!anchor || document.getElementById("zuno-video-settings")) return;
    var sec = h("section", { id: "zuno-video-settings", class: anchor.className, "aria-labelledby": "zuno-video-settings-title" });
    var anchorTitle = anchor.querySelector("h2");
    var title = h("h2", { id: "zuno-video-settings-title", class: anchorTitle ? anchorTitle.className : "", text: "Music video" });
    function row(label, hint, control) {
      return h("div", { class: "zvs-row" }, [h("div", { class: "zvs-text" }, [h("div", { class: "zvs-label", text: label }), hint ? h("div", { class: "zvs-hint", text: hint }) : null]), control]);
    }
    var onBox = h("input", { type: "checkbox", class: "zvs-check" });
    onBox.checked = !!video.on;
    onBox.addEventListener("change", function () { setVideoSetting("on", onBox.checked); });
    function select(key, keys) {
      var s = h("select", { class: "zvs-select" });
      keys.forEach(function (k) { s.appendChild(h("option", { value: k, text: Q[k][0] })); });
      s.value = video[key];
      s.addEventListener("change", function () { setVideoSetting(key, s.value); });
      return s;
    }
    sec.appendChild(title);
    var startBox = h("input", { type: "checkbox", class: "zvs-check" });
    startBox.checked = readJSON(START_KEY, true) !== false;
    startBox.addEventListener("change", function () { writeJSON(START_KEY, startBox.checked); setSetting(START_KEY, startBox.checked); });
    sec.appendChild(row("Open on Downloads", "Start Zuno on Browse > Downloads (your saved songs).", startBox));
    if (!videoCapable)
      sec.appendChild(h("div", { class: "zvs-hint", style: "padding:8px 0 4px;color:var(--color-destructive)", text: "Not available right now: Zuno's built-in media plugins can't play YouTube video, so the music video is switched off." }));
    sec.appendChild(row("Show the music video behind page headers", "Muted and frosted, in step with the song. Songs without a video keep the normal background.", onBox));
    var blurSel = h("select", { class: "zvs-select" });
    BLUR_LEVELS.forEach(function (b) { blurSel.appendChild(h("option", { value: String(b[0]), text: b[1] })); });
    blurSel.value = String(video.blur);
    blurSel.addEventListener("change", function () { setVideoSetting("blur", Number(blurSel.value)); });
    sec.appendChild(row("Blur level", "How frosted the background video looks. None shows it clearly.", blurSel));
    sec.appendChild(row("Background video quality", "Low is enough behind the frost and saves data (about 5–10 MB a song at 240p).", select("preview", ["tiny", "small", "medium", "large"])));
    sec.appendChild(row("Full screen video quality", "Used by the Watch video button. 1080p HD uses roughly 60–120 MB a song.", select("full", ["auto", "large", "hd720", "hd1080", "hd1440", "saved"])));
    var saveBox = h("input", { type: "checkbox", class: "zvs-check" });
    saveBox.checked = !!video.cache;
    saveBox.addEventListener("change", function () { video.cache = saveBox.checked; writeJSON(VKEY.cache, video.cache); setSetting(VKEY.cache, video.cache); });
    sec.appendChild(row("Save music videos", "Keeps a small copy of each video you watch, so it plays from disk next time (and offline), in tighter sync, without using data again.", saveBox));
    var sq = h("select", { class: "zvs-select" });
    [[144, "144p (≈2–4 MB a song)"], [240, "240p (≈4–8 MB)"], [360, "360p (≈8–15 MB)"], [480, "480p (≈15–30 MB)"]].forEach(function (o) { sq.appendChild(h("option", { value: String(o[0]), text: o[1] })); });
    sq.value = String(video.cacheQ);
    sq.addEventListener("change", function () { video.cacheQ = Number(sq.value); writeJSON(VKEY.cacheQ, video.cacheQ); setSetting(VKEY.cacheQ, video.cacheQ); });
    sec.appendChild(row("Saved video quality", "Applies to videos saved from now on.", sq));
    var sm = h("select", { class: "zvs-select" });
    [[512, "500 MB"], [1024, "1 GB"], [2048, "2 GB"], [5120, "5 GB"], [10240, "10 GB"]].forEach(function (o) { sm.appendChild(h("option", { value: String(o[0]), text: o[1] })); });
    sm.value = String(video.cacheMax);
    sm.addEventListener("change", function () { video.cacheMax = Number(sm.value); writeJSON(VKEY.cacheMax, video.cacheMax); setSetting(VKEY.cacheMax, video.cacheMax); trimVideoCache(); });
    sec.appendChild(row("Space for saved videos", "The least recently played are removed first. Never touches your music downloads.", sm));
    var usage = h("div", { class: "zvs-hint" });
    function showUsage() { usage.textContent = Object.keys(vcache).length + " saved · " + (videoCacheBytes() / 1048576).toFixed(0) + " MB"; }
    showUsage();
    var clearBtn = h("button", { type: "button", class: "zvs-select", text: "Delete saved videos", onclick: function () {
      Object.keys(vcache).forEach(function (id) { if (id !== current.vid || !preview.player || !preview.player.isFile) removeSavedVideo(id); });
      showUsage();
    } });
    sec.appendChild(row("Saved videos", null, h("div", { style: "display:flex;align-items:center;gap:12px" }, [usage, clearBtn])));
    anchor.parentNode.insertBefore(sec, anchor.nextSibling);
  }

  // ---------------------------------------------------------------- mounting
  function renderAll() { renderAutodl(); renderPanel(); }
  var rafPending = false;
  function scheduleRender() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(function () { rafPending = false; renderAll(); });
  }
  function mount() {
    injectCSS();
    injectVideoSettings();
    var slot = document.getElementById("zuno-autodl-slot");
    if (slot && (!autodlEl || autodlEl.parentNode !== slot)) {
      if (!autodlEl) autodlEl = buildAutodl();
      slot.appendChild(autodlEl);
      renderAutodl();
    }
    var side = document.getElementById("zuno-downloads-slot");
    if (side && (!panelEl || panelEl.parentNode !== side)) {
      if (!panelEl) panelEl = buildPanel();
      side.appendChild(panelEl);
      watchSideWidth(side);
      panelRefs.sig = "";
      renderPanel();
    }
  }
  var sideObserver = null, observedSide = null;
  function watchSideWidth(side) {
    if (observedSide === side) return;
    observedSide = side;
    if (sideObserver) sideObserver.disconnect();
    sideObserver = new ResizeObserver(function (es) {
      var w = es[0].contentRect.width;
      if (panelEl) panelEl.classList.toggle("mini", w > 0 && w < 150);
    });
    sideObserver.observe(side);
  }

  var hooked = false;
  function hookStores() {
    if (hooked) return;
    var o = offline();
    if (!o) return;
    hooked = true;
    o.subscribe(function () { scheduleRender(); scheduleRetries(); if (!swept) sweepEligible(); });
    var tabs = window.__zunoGetTabs && window.__zunoGetTabs();
    if (tabs && tabs.subscribe) tabs.subscribe(function () { if (panelOpen) scheduleRender(); });
    scheduleRender();
    countsReady.then(sweepEligible);
  }

  function start() {
    new MutationObserver(function () { mount(); hookStores(); }).observe(document.body, { childList: true, subtree: true });
    mount(); hookStores();
  }
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();
