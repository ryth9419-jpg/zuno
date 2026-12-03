// Zuno Top Bar Player — shows Zuno's now-playing in the top bar, right of the clock.
// Talks to Zuno over MPRIS (org.mpris.MediaPlayer2.zuno), so it works whenever Zuno is open.
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import Soup from 'gi://Soup?version=3.0';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
/* global global */
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const BUS_NAME = 'org.mpris.MediaPlayer2.zuno';
const OBJ_PATH = '/org/mpris/MediaPlayer2';

const PlayerIface = `
<node>
  <interface name="org.mpris.MediaPlayer2.Player">
    <method name="Next"/>
    <method name="Previous"/>
    <method name="PlayPause"/>
    <method name="SetPosition"><arg direction="in" type="o"/><arg direction="in" type="x"/></method>
    <property name="PlaybackStatus" type="s" access="read"/>
    <property name="Metadata" type="a{sv}" access="read"/>
    <property name="Rate" type="d" access="read"/>
    <signal name="Seeked"><arg type="x"/></signal>
  </interface>
</node>`;
const RootIface = `
<node>
  <interface name="org.mpris.MediaPlayer2">
    <method name="Raise"/>
  </interface>
</node>`;
const PlayerProxy = Gio.DBusProxy.makeProxyWrapper(PlayerIface);
const RootProxy = Gio.DBusProxy.makeProxyWrapper(RootIface);

function fmtTime(us) {
    if (!(us > 0))
        return '0:00';
    const s = Math.floor(us / 1e6);
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function ellipsize(label) {
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    label.clutter_text.line_wrap = false;
}

function vbox(params) {
    const b = new St.BoxLayout(params);
    if ('orientation' in b)
        b.orientation = Clutter.Orientation.VERTICAL; // GNOME 48+
    else
        b.vertical = true;
    return b;
}

function iconButton(iconName, styleClass, size) {
    const btn = new St.Button({
        style_class: styleClass,
        can_focus: true,
        reactive: true,
        track_hover: true,
        child: new St.Icon({icon_name: iconName, icon_size: size}),
    });
    return btn;
}

// A round cover with a progress ring around it (like Zuno's own mini player).
const CoverRing = GObject.registerClass(
class CoverRing extends St.Widget {
    _init(size, ring) {
        super._init({
            layout_manager: new Clutter.BinLayout(),
            width: size,
            height: size,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._fraction = 0;
        this._ring = ring;
        this._size = size;
        this._path = null;
        this._area = new St.DrawingArea({width: size, height: size});
        this._area.connect('repaint', a => this._paint(a));
        const inner = size - ring * 2 - 2;
        this._cover = new St.Bin({
            style_class: 'zuno-cover',
            width: inner,
            height: inner,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            style: `border-radius: ${inner / 2}px;`,
        });
        this._fallback = new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: Math.round(inner * 0.5)});
        this._cover.set_child(this._fallback);
        this._inner = inner;
        this.add_child(this._area);
        this.add_child(this._cover);
    }

    setSize(size) {
        if (size === this._size)
            return;
        this._size = size;
        this.set_size(size, size);
        this._area.set_size(size, size);
        const inner = size - this._ring * 2 - 2;
        this._inner = inner;
        this._cover.set_size(inner, inner);
        this._fallback.icon_size = Math.round(inner * 0.5);
        this._cover.style = this._path
            ? `border-radius: ${inner / 2}px; background-image: url("file://${this._path}"); background-size: cover;`
            : `border-radius: ${inner / 2}px;`;
        this._area.queue_repaint();
    }

    setSpinning(spin) {
        if (spin === this._spinning)
            return;
        this._spinning = spin;
        this._cover.set_pivot_point(0.5, 0.5);
        this._cover.remove_transition('rotation-angle-z');
        if (!spin)
            return;
        const from = this._cover.rotation_angle_z % 360;
        this._cover.rotation_angle_z = from;
        this._cover.ease({
            rotation_angle_z: from + 360,
            duration: 9000,
            mode: Clutter.AnimationMode.LINEAR,
            repeatCount: -1,
        });
    }

    setFraction(f) {
        f = Math.max(0, Math.min(1, f || 0));
        if (Math.abs(f - this._fraction) < 0.002)
            return;
        this._fraction = f;
        this._area.queue_repaint();
    }

    setImage(path) {
        this._path = path;
        if (path) {
            this._cover.set_child(null);
            this._cover.style = `border-radius: ${this._inner / 2}px; background-image: url("file://${path}"); background-size: cover;`;
        } else {
            this._cover.style = `border-radius: ${this._inner / 2}px;`;
            this._cover.set_child(this._fallback);
        }
    }

    _paint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const r = Math.min(w, h) / 2 - this._ring / 2;
        cr.setLineWidth(this._ring);
        cr.setSourceRGBA(1, 1, 1, 0.18);
        cr.arc(w / 2, h / 2, r, 0, 2 * Math.PI);
        cr.stroke();
        if (this._fraction > 0) {
            cr.setSourceRGBA(1, 1, 1, 0.95);
            cr.setLineCap(1); // round
            cr.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * this._fraction);
            cr.stroke();
        }
        cr.$dispose();
    }
});

// One line of text that scrolls slowly from right to left when it is too long to fit.
const Marquee = GObject.registerClass(
class Marquee extends St.Widget {
    _init() {
        super._init({
            clip_to_allocation: true,
            layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zuno-marquee',
        });
        this._track = new St.BoxLayout({x_align: Clutter.ActorAlign.START, x_expand: false});
        this._a = new St.Label({style_class: 'zuno-marquee-label', y_align: Clutter.ActorAlign.CENTER});
        this._gap = new St.Widget({width: 40});
        this._b = new St.Label({style_class: 'zuno-marquee-label', y_align: Clutter.ActorAlign.CENTER});
        for (const l of [this._a, this._b])
            l.clutter_text.line_wrap = false;
        this._track.add_child(this._a);
        this._track.add_child(this._gap);
        this._track.add_child(this._b);
        this.add_child(this._track);
        this._maxWidth = 150;
        this._speed = 30;
        this._running = false;
        this._markup = '';
        this.connect('notify::mapped', () => this._queueRefresh());
        this.connect('destroy', () => {
            if (this._idle)
                GLib.source_remove(this._idle);
            this._idle = 0;
        });
    }

    configure(maxWidth, speed, fontPx) {
        this._maxWidth = maxWidth;
        this._speed = speed;
        for (const l of [this._a, this._b])
            l.style = `font-size: ${fontPx}px;`;
        this._queueRefresh();
    }

    setMarkup(markup) {
        if (markup === this._markup)
            return;
        this._markup = markup;
        this._a.clutter_text.set_markup(markup);
        this._b.clutter_text.set_markup(markup);
        this._queueRefresh();
    }

    setRunning(running) {
        if (running === this._running)
            return;
        this._running = running;
        this._queueRefresh();
    }

    _queueRefresh() {
        if (this._idle)
            return;
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _refresh() {
        this._track.remove_all_transitions();
        this._track.translation_x = 0;
        if (!this.mapped)
            return;
        this._a.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._a.width = -1;
        const [, textW] = this._a.get_preferred_width(-1);
        const fits = textW <= this._maxWidth;
        this.width = Math.ceil(Math.min(textW, this._maxWidth));
        const scroll = !fits && this._running && this._speed > 0;
        this._gap.visible = this._b.visible = scroll;
        if (!scroll) {
            if (!fits) {
                // Not moving: end long names with "…" rather than cutting a letter in half.
                this._a.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                this._a.width = this._maxWidth;
            }
            return;
        }
        const distance = textW + this._gap.width;
        this._track.ease({
            translation_x: -distance,
            duration: Math.round(distance / this._speed * 1000),
            mode: Clutter.AnimationMode.LINEAR,
            repeatCount: -1,
        });
    }
});

const ZunoButton = GObject.registerClass(
class ZunoButton extends PanelMenu.Button {
    _init(ext, settings) {
        super._init(0.5, 'Zuno', false);
        this._ext = ext;
        this._settings = settings;
        this.add_style_class_name('zuno-topbar');

        // ---- panel row: [cover+ring] [title/artist] [prev] [play] [next]
        const row = new St.BoxLayout({style_class: 'zuno-row', y_align: Clutter.ActorAlign.CENTER});
        this._ring = new CoverRing(26, 2.5);
        const text = new Marquee();
        this._text = text;

        this._prev = iconButton('media-skip-backward-symbolic', 'zuno-ctl', 14);
        this._play = iconButton('media-playback-start-symbolic', 'zuno-ctl zuno-play', 14);
        this._next = iconButton('media-skip-forward-symbolic', 'zuno-ctl', 14);
        this._prev.connect('clicked', () => this._call('PreviousAsync'));
        this._play.connect('clicked', () => this._call('PlayPauseAsync'));
        this._next.connect('clicked', () => this._call('NextAsync'));

        row.add_child(this._ring);
        row.add_child(text);
        row.add_child(this._prev);
        row.add_child(this._play);
        row.add_child(this._next);
        this.add_child(row);

        // ---- popup: big cover, title, artist, seek bar, times, controls, open Zuno
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'zuno-popup-item'});
        const col = vbox({style_class: 'zuno-popup', x_expand: true});
        this._bigCover = new St.Bin({style_class: 'zuno-bigcover', x_align: Clutter.ActorAlign.CENTER});
        this._bigFallback = new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: 72});
        this._bigCover.set_child(this._bigFallback);
        this._bigTitle = new St.Label({style_class: 'zuno-bigtitle', x_align: Clutter.ActorAlign.CENTER});
        this._bigArtist = new St.Label({style_class: 'zuno-bigartist', x_align: Clutter.ActorAlign.CENTER});
        ellipsize(this._bigTitle);
        ellipsize(this._bigArtist);

        this._slider = new Slider.Slider(0);
        this._slider.add_style_class_name('zuno-slider');
        this._slider.accessible_name = 'Seek';
        this._sliderBusy = false;
        this._slider.connect('drag-begin', () => { this._sliderBusy = true; });
        this._slider.connect('drag-end', () => { this._sliderBusy = false; this._seekToSlider(); });
        this._slider.connect('scroll-event', () => {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 30, () => { this._seekToSlider(); return GLib.SOURCE_REMOVE; });
            return Clutter.EVENT_PROPAGATE;
        });
        const times = new St.BoxLayout({style_class: 'zuno-times', x_expand: true});
        this._posLabel = new St.Label({style_class: 'zuno-time', text: '0:00'});
        this._lenLabel = new St.Label({style_class: 'zuno-time', text: '0:00', x_expand: true, x_align: Clutter.ActorAlign.END});
        times.add_child(this._posLabel);
        times.add_child(this._lenLabel);

        const ctl = new St.BoxLayout({style_class: 'zuno-bigctl', x_align: Clutter.ActorAlign.CENTER});
        const bPrev = iconButton('media-skip-backward-symbolic', 'zuno-bigbtn', 20);
        this._bigPlay = iconButton('media-playback-start-symbolic', 'zuno-bigbtn zuno-bigplay', 24);
        const bNext = iconButton('media-skip-forward-symbolic', 'zuno-bigbtn', 20);
        bPrev.connect('clicked', () => this._call('PreviousAsync'));
        this._bigPlay.connect('clicked', () => this._call('PlayPauseAsync'));
        bNext.connect('clicked', () => this._call('NextAsync'));
        ctl.add_child(bPrev);
        ctl.add_child(this._bigPlay);
        ctl.add_child(bNext);

        col.add_child(this._bigCover);
        col.add_child(this._bigTitle);
        col.add_child(this._bigArtist);
        col.add_child(this._slider);
        col.add_child(times);
        col.add_child(ctl);
        item.add_child(col);
        this.menu.addMenuItem(item);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const open = new PopupMenu.PopupMenuItem('Open Zuno');
        open.connect('activate', () => this._root?.RaiseAsync?.().catch(() => {}));
        this.menu.addMenuItem(open);
        this.menu.connect('open-state-changed', (_m, isOpen) => { if (isOpen) this._pollPosition(); });

        // ---- state
        this._player = null;
        this._root = null;
        this._status = 'Stopped';
        this._length = 0;
        this._posUs = 0;
        this._posAt = GLib.get_monotonic_time();
        this._rate = 1;
        this._trackId = null;
        this._trackPath = '/';
        this._artUrl = null;
        this._session = new Soup.Session({timeout: 15});
        this._cacheDir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'zuno-topbar']);
        GLib.mkdir_with_parents(this._cacheDir, 0o755);
        this._cancellable = new Gio.Cancellable();
        this.container.visible = false;

        this._status = 'Stopped';
        this._applySettings();
        this._settingsId = settings.connect('changed', (_s, key) => {
            if (key !== 'panel-box' && key !== 'panel-index')
                this._applySettings();
        });

        this._watch = Gio.bus_watch_name(Gio.BusType.SESSION, BUS_NAME, Gio.BusNameWatcherFlags.NONE,
            () => this._connect(), () => this._disconnect());
    }

    // ------------------------------------------------------------ settings
    _applySettings() {
        const st = this._settings;
        const scale = st.get_double('scale');
        this._ring.setSize(st.get_int('cover-size'));
        const w = st.get_int('text-width');
        this._text.visible = w > 0;
        this._text.configure(w, st.get_int('scroll-speed'), (11.5 * scale).toFixed(1));
        this._spinEnabled = st.get_boolean('spin-cover');
        this._ring.setSpinning(this._spinEnabled && this._status === 'Playing');
        const icon = Math.round(14 * scale);
        for (const b of [this._prev, this._play, this._next])
            b.child.icon_size = icon;
        this._play.style = `padding: ${Math.round(4 * scale)}px;`;
        this._prev.style = this._next.style = `padding: ${Math.round(3 * scale)}px;`;
        this._play.visible = st.get_boolean('show-play-button');
        this._prev.visible = this._next.visible = st.get_boolean('show-skip-buttons');
        this._clickAction = st.get_string('click-action');
        if (this._clickAction !== 'popup' && this.menu.isOpen)
            this.menu.close();
    }

    _fromControl(event) {
        let actor = global.stage.get_event_actor?.(event) ?? event.get_source?.() ?? null;
        while (actor && actor !== this) {
            if (actor === this._prev || actor === this._play || actor === this._next)
                return true;
            actor = actor.get_parent();
        }
        return false;
    }

    vfunc_event(event) {
        // A press on play / previous / next is that button's job, never the popup's.
        const type0 = event.type();
        if ((type0 === Clutter.EventType.BUTTON_PRESS || type0 === Clutter.EventType.TOUCH_BEGIN) && this._fromControl(event))
            return Clutter.EVENT_PROPAGATE;
        if (this._clickAction && this._clickAction !== 'popup') {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) {
                if (this._clickAction === 'raise')
                    this._root?.RaiseAsync?.().catch(() => {});
                else
                    this._call('PlayPauseAsync');
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        return super.vfunc_event(event);
    }

    // ------------------------------------------------------------ D-Bus
    _connect() {
        this._disconnect();
        new PlayerProxy(Gio.DBus.session, BUS_NAME, OBJ_PATH, (proxy, error) => {
            if (error || this._destroyed) {
                if (error)
                    console.warn(`[zuno-topbar] player proxy failed: ${error.message}`);
                return;
            }
            this._player = proxy;
            this._propsId = proxy.connect('g-properties-changed', () => this._sync());
            this._seekedId = proxy.connectSignal('Seeked', (_p, _s, [pos]) => this._setPosition(pos));
            this._sync();
            this._pollPosition();
        }, this._cancellable);
        new RootProxy(Gio.DBus.session, BUS_NAME, OBJ_PATH, (proxy, error) => {
            if (!error && !this._destroyed)
                this._root = proxy;
        }, this._cancellable);
    }

    _disconnect() {
        if (this._player) {
            if (this._propsId)
                this._player.disconnect(this._propsId);
            if (this._seekedId)
                this._player.disconnectSignal(this._seekedId);
        }
        this._player = null;
        this._root = null;
        this._propsId = this._seekedId = 0;
        this._stopTicker();
        this._ring?.setSpinning(false);
        this._text?.setRunning(false);
        this.container.visible = false;
        if (this.menu.isOpen)
            this.menu.close();
    }

    _call(method) {
        this._player?.[method]?.().catch(e => console.warn(`[zuno-topbar] ${method}: ${e.message}`));
    }

    _sync() {
        const p = this._player;
        if (!p)
            return;
        this._status = p.PlaybackStatus || 'Stopped';
        this._rate = p.Rate || 1;
        const v = p.get_cached_property('Metadata');
        const md = v ? v.recursiveUnpack() : {};
        const title = md['xesam:title'] || '';
        let artist = md['xesam:artist'] || '';
        if (Array.isArray(artist))
            artist = artist.join(', ');
        this._length = Number(md['mpris:length'] || 0);
        // Zuno's MPRIS library reports every track as "/", so tell songs apart by their tags.
        this._trackPath = md['mpris:trackid'] || '/';
        const trackKey = `${title}\u0000${artist}\u0000${this._length}`;
        if (trackKey !== this._trackId) {
            this._trackId = trackKey;
            this._setPosition(0);
            this._pollPosition();
        }

        const has = Boolean(title);
        this.container.visible = has;
        const esc = t => GLib.markup_escape_text(t, -1);
        this._text.setMarkup(artist
            ? `<b>${esc(title)}</b>  <span alpha="65%">·  ${esc(artist)}</span>`
            : `<b>${esc(title)}</b>`);
        this._bigTitle.text = title;
        this._bigArtist.text = artist;
        this._lenLabel.text = fmtTime(this._length);

        const playing = this._status === 'Playing';
        const icon = playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._play.child.icon_name = icon;
        this._bigPlay.child.icon_name = icon;
        this._play.accessible_name = playing ? 'Pause' : 'Play';
        this.accessible_name = artist ? `${title} by ${artist}` : title;
        this._text.setRunning(playing);
        this._ring.setSpinning(Boolean(this._spinEnabled) && playing);

        this._loadArt(md['mpris:artUrl'] || null);
        if (playing)
            this._startTicker();
        else
            this._stopTicker();
        this._render();
    }

    _pollPosition() {
        if (!this._player)
            return;
        Gio.DBus.session.call(BUS_NAME, OBJ_PATH, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2.Player', 'Position']),
            new GLib.VariantType('(v)'), Gio.DBusCallFlags.NONE, 2000, this._cancellable,
            (conn, res) => {
                try {
                    const [v] = conn.call_finish(res).deepUnpack();
                    this._setPosition(Number(v.unpack()));
                } catch (e) {
                    // Older players may not expose Position; the ring then just stays put.
                }
            });
    }

    _setPosition(us) {
        this._posUs = Number(us) || 0;
        this._posAt = GLib.get_monotonic_time();
        this._render();
    }

    _currentPosition() {
        let pos = this._posUs;
        if (this._status === 'Playing')
            pos += (GLib.get_monotonic_time() - this._posAt) * this._rate;
        return this._length > 0 ? Math.min(pos, this._length) : pos;
    }

    _render() {
        const pos = this._currentPosition();
        const frac = this._length > 0 ? pos / this._length : 0;
        this._ring.setFraction(frac);
        if (this.menu.isOpen) {
            if (!this._sliderBusy) {
                this._sliderProgrammatic = true;
                this._slider.value = frac;
                this._sliderProgrammatic = false;
            }
            this._posLabel.text = fmtTime(this._sliderBusy ? this._slider.value * this._length : pos);
        }
    }

    _seekToSlider() {
        if (!this._player || !(this._length > 0))
            return;
        const target = Math.min(this._length - 1, Math.round(this._slider.value * this._length));
        this._player.SetPositionAsync(this._trackPath || '/', target).catch(() => {});
        this._setPosition(target);
    }

    _startTicker() {
        if (this._tick)
            return;
        let n = 0;
        this._tick = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            this._render();
            if (++n % 5 === 0)
                this._pollPosition(); // re-sync with Zuno now and then
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopTicker() {
        if (this._tick) {
            GLib.source_remove(this._tick);
            this._tick = 0;
        }
    }

    // ------------------------------------------------------------ cover art
    _loadArt(url) {
        if (url === this._artUrl)
            return;
        this._artUrl = url;
        if (!url) {
            this._applyArt(null);
            return;
        }
        if (url.startsWith('file://')) {
            const path = Gio.File.new_for_uri(url).get_path();
            this._applyArt(path && GLib.file_test(path, GLib.FileTest.EXISTS) ? path : null);
            return;
        }
        if (!url.startsWith('https://') && !url.startsWith('http://')) {
            this._applyArt(null);
            return;
        }
        const name = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1, url, -1);
        const path = GLib.build_filenamev([this._cacheDir, name]);
        if (GLib.file_test(path, GLib.FileTest.EXISTS)) {
            this._applyArt(path);
            return;
        }
        let msg;
        try {
            msg = Soup.Message.new('GET', url);
        } catch (e) {
            this._applyArt(null);
            return;
        }
        this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, this._cancellable, (session, res) => {
            try {
                const bytes = session.send_and_read_finish(res);
                if (msg.get_status() !== Soup.Status.OK)
                    throw new Error(`HTTP ${msg.get_status()}`);
                GLib.file_set_contents(path, bytes.get_data());
                this._pruneCache();
                if (this._artUrl === url)
                    this._applyArt(path);
            } catch (e) {
                if (this._artUrl === url)
                    this._applyArt(null);
            }
        });
    }

    _applyArt(path) {
        this._ring.setImage(path);
        if (path) {
            this._bigCover.set_child(null);
            this._bigCover.style = `background-image: url("file://${path}"); background-size: cover;`;
        } else {
            this._bigCover.style = null;
            this._bigCover.set_child(this._bigFallback);
        }
    }

    // Keep the cover cache small: newest 150 files.
    _pruneCache() {
        try {
            const dir = Gio.File.new_for_path(this._cacheDir);
            const en = dir.enumerate_children('standard::name,time::modified', Gio.FileQueryInfoFlags.NONE, null);
            const files = [];
            let info;
            while ((info = en.next_file(null)))
                files.push([info.get_modification_date_time()?.to_unix() ?? 0, info.get_name()]);
            en.close(null);
            if (files.length <= 150)
                return;
            files.sort((a, b) => b[0] - a[0]);
            for (const [, n] of files.slice(150))
                dir.get_child(n).delete(null);
        } catch (e) {}
    }

    destroy() {
        this._destroyed = true;
        if (this._settingsId)
            this._settings.disconnect(this._settingsId);
        this._settingsId = 0;
        this._cancellable.cancel();
        if (this._watch)
            Gio.bus_unwatch_name(this._watch);
        this._watch = 0;
        this._disconnect();
        this._ring.setSpinning(false);
        this._session?.abort();
        super.destroy();
    }
});

export default class ZunoTopBarExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._placeId = this._settings.connect('changed', (_s, key) => {
            if (key === 'panel-box' || key === 'panel-index')
                this._place();
        });
        this._place();
    }

    _boxFor(name) {
        return {left: Main.panel._leftBox, center: Main.panel._centerBox, right: Main.panel._rightBox}[name]
            ?? Main.panel._centerBox;
    }

    _place() {
        this._unplace();
        const boxName = this._settings.get_string('panel-box');
        const box = this._boxFor(boxName);
        const wanted = this._settings.get_int('panel-index');
        const last = wanted < 0;
        const index = last ? box.get_n_children() : Math.min(wanted, box.get_n_children());
        this._button = new ZunoButton(this, this._settings);
        Main.panel.addToStatusArea(this.uuid, this._button, index, boxName);
        if (!last)
            return;
        // "Last": if another extension (the weather) adds itself to the same part later,
        // move the player back to the end so it stays on the right of it.
        this._box = box;
        this._childAddedId = box.connect('child-added', (_b, actor) => {
            const mine = this._button?.container;
            if (!mine || actor === mine)
                return;
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (mine.get_parent() === box)
                    box.set_child_above_sibling(mine, null);
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _unplace() {
        if (this._childAddedId && this._box)
            this._box.disconnect(this._childAddedId);
        this._childAddedId = 0;
        this._box = null;
        this._button?.destroy();
        this._button = null;
    }

    disable() {
        if (this._placeId)
            this._settings.disconnect(this._placeId);
        this._placeId = 0;
        this._unplace();
        this._settings = null;
    }
}
