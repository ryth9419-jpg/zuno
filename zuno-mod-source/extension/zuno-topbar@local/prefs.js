import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

function comboRow(settings, key, title, subtitle, options) {
    const model = new Gtk.StringList();
    options.forEach(([, label]) => model.append(label));
    const row = new Adw.ComboRow({title, subtitle, model});
    const sync = () => {
        const i = options.findIndex(([v]) => v === settings.get_string(key));
        row.selected = i < 0 ? 0 : i;
    };
    sync();
    row.connect('notify::selected', () => {
        const v = options[row.selected]?.[0];
        if (v && v !== settings.get_string(key))
            settings.set_string(key, v);
    });
    settings.connect(`changed::${key}`, sync);
    return row;
}

function spinRow(settings, key, title, subtitle, lower, upper, step, digits = 0) {
    const row = new Adw.SpinRow({
        title,
        subtitle,
        digits,
        adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 5}),
    });
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function switchRow(settings, key, title, subtitle) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

export default class ZunoTopBarPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(560, 640);
        const page = new Adw.PreferencesPage({title: 'Zuno Top Bar', icon_name: 'audio-x-generic-symbolic'});

        const place = new Adw.PreferencesGroup({title: 'Location', description: 'Changes apply straight away.'});
        place.add(comboRow(settings, 'panel-box', 'Part of the top bar', 'Centre puts it beside the clock', [
            ['left', 'Left'],
            ['center', 'Centre (next to the clock)'],
            ['right', 'Right (next to the system icons)'],
        ]));
        place.add(spinRow(settings, 'panel-index', 'Order', '−1 = last (furthest right), 0 = first', -1, 30, 1));
        page.add(place);

        const size = new Adw.PreferencesGroup({title: 'Size'});
        size.add(spinRow(settings, 'cover-size', 'Cover size', 'Pixels, including the progress ring', 16, 44, 1));
        size.add(spinRow(settings, 'text-width', 'Song text width', 'Pixels. 0 hides the song and artist', 0, 400, 10));
        size.add(spinRow(settings, 'scale', 'Text and button size', '1.0 = normal', 0.6, 1.8, 0.05, 2));
        page.add(size);

        const motion = new Adw.PreferencesGroup({title: 'Motion'});
        motion.add(switchRow(settings, 'spin-cover', 'Spin the cover while playing', null));
        motion.add(spinRow(settings, 'scroll-speed', 'Text scrolling speed', 'Pixels per second. 0 = no scrolling (long names get cut off with …)', 0, 150, 5));
        page.add(motion);

        const show = new Adw.PreferencesGroup({title: 'Buttons'});
        show.add(switchRow(settings, 'show-play-button', 'Play / pause button', null));
        show.add(switchRow(settings, 'show-skip-buttons', 'Previous and next buttons', null));
        show.add(comboRow(settings, 'click-action', 'Clicking the cover or song', null, [
            ['popup', 'Show the larger player'],
            ['raise', 'Open Zuno'],
            ['playpause', 'Play / pause'],
        ]));
        page.add(show);

        const reset = new Adw.PreferencesGroup();
        const btn = new Gtk.Button({label: 'Reset to defaults', halign: Gtk.Align.CENTER, css_classes: ['pill']});
        btn.connect('clicked', () => {
            for (const k of settings.settings_schema.list_keys())
                settings.reset(k);
        });
        reset.add(btn);
        page.add(reset);

        window.add(page);
    }
}
