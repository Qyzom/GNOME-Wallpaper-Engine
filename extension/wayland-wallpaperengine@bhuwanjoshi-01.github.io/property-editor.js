// GNOME Wallpaper Engine - per-wallpaper property editor
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Wallpaper Engine lets the author publish parameters (colours, sliders,
// combo boxes, switches, text inputs). linux-wallpaperengine reports them with
// `--list-properties`; `wwe properties --json` turns that dump into the specs
// below, and the values are handed back to the renderer as
// `--set-property name=value` on the next start.
//
// Overrides are stored per wallpaper in `wwe`'s config
// (`wallpaper_properties`), so switching away and back keeps them.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk';

const KNOWN_LABELS = {
    ui_browse_properties_scheme_color: 'Scheme color',
    ui_browse_properties_playback_rate: 'Playback rate',
    ui_browse_properties_volume: 'Volume',
};

function humanize(text) {
    return text.replaceAll('_', ' ').replace(/\s+/g, ' ').trim()
        .replace(/\b\w/g, character => character.toUpperCase());
}

export function propertyTitle(key, spec) {
    let label = typeof spec.text === 'string' ? spec.text.trim() : '';
    if (KNOWN_LABELS[label])
        return KNOWN_LABELS[label];
    if (label.startsWith('ui_'))
        label = label.replace(/^ui_(?:browse|editor)_properties_/, '');
    if (!label)
        label = key;
    return humanize(label);
}

function formatColor(channels) {
    const [red = 0, green = 0, blue = 0, alpha = 1] = channels;
    const value = channel => Number(channel).toFixed(5);
    return `${value(red)} ${value(green)} ${value(blue)} ${value(alpha)}`;
}

function readColor(value) {
    if (Array.isArray(value))
        return value.map(Number);
    return String(value ?? '').split(/[\s,]+/).filter(Boolean).map(Number);
}

function colorButton(value) {
    const [red = 0, green = 0, blue = 0, alpha = 1] = readColor(value);
    return new Gtk.ColorDialogButton({
        dialog: new Gtk.ColorDialog({with_alpha: false}),
        rgba: new Gdk.RGBA({red, green, blue, alpha}),
        valign: Gtk.Align.CENTER,
    });
}

function sliderDigits(step) {
    if (!(step > 0) || step >= 1)
        return 0;
    return Math.min(3, Math.max(1, Math.ceil(-Math.log10(step))));
}

// The value the engine reports is the author's default; comparing against it
// lets us store only the parameters the user actually changed.
function serialize(spec, value) {
    if (spec.type === 'boolean')
        return value === true || value === 'true' || value === '1' || value === 1 ? 'true' : 'false';
    if (spec.type === 'color')
        return formatColor(readColor(value));
    if (spec.type === 'slider')
        return String(Number(value) || 0);
    if (spec.type === 'combo')
        return String(value ?? '');
    if (value === undefined || value === null)
        return '';
    return String(value);
}

// One editable field: read() returns the value in the format
// linux-wallpaperengine's --set-property accepts.
function makeControl(spec, key, value) {
    const title = propertyTitle(key, spec);
    switch (spec.type) {
    case 'boolean': {
        const row = new Adw.SwitchRow({
            title,
            active: value === true || value === 'true' || value === '1',
        });
        return [row, () => (row.active ? 'true' : 'false')];
    }
    case 'slider': {
        const min = Number(spec.min ?? 0);
        const max = Math.max(min, Number(spec.max ?? 100));
        const step = Number(spec.step) > 0 ? Number(spec.step) : 1;
        const row = Adw.SpinRow.new_with_range(min, max, step);
        row.title = title;
        row.digits = sliderDigits(step);
        row.value = Number(value) || 0;
        return [row, () => String(row.value)];
    }
    case 'combo': {
        const choices = Array.isArray(spec.options) ? spec.options : [];
        if (choices.length === 0)
            return [new Adw.ActionRow({title, subtitle: String(value ?? ''), use_markup: false}), null];
        const selected = Math.max(0, choices.findIndex(choice => String(choice.value) === String(value)));
        const row = new Adw.ComboRow({
            title,
            model: Gtk.StringList.new(choices.map(choice => String(choice.label ?? choice.value))),
            selected,
        });
        return [row, () => String(choices[row.selected].value)];
    }
    case 'color': {
        const row = new Adw.ActionRow({title});
        const button = colorButton(value);
        row.add_suffix(button);
        return [row, () => {
            const {red, green, blue, alpha} = button.rgba;
            return formatColor([red, green, blue, alpha]);
        }];
    }
    case 'file':
    case 'directory':
    case 'scene texture': {
        const row = new Adw.EntryRow({title, text: String(value ?? '')});
        const browse = new Gtk.Button({
            icon_name: 'document-open-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        row.add_suffix(browse);
        browse.connect('clicked', () => {
            const dialog = new Gtk.FileDialog();
            const directory = spec.type === 'directory';
            const open = directory ? 'select_folder' : 'open';
            dialog[open](row.get_root(), null, (chooser, result) => {
                try {
                    const path = chooser[`${open}_finish`](result).get_path();
                    if (path)
                        row.text = path;
                } catch {
                    // Dismissing the chooser leaves the field unchanged.
                }
            });
        });
        return [row, () => row.text];
    }
    case 'textinput':
    case 'usershortcut': {
        const row = new Adw.EntryRow({title, text: String(value ?? '')});
        return [row, () => row.text];
    }
    case 'text':
        // Display-only label published by the author; it has no value to set.
        return [new Adw.ActionRow({title, subtitle: String(value ?? ''), use_markup: false}), null];
    default:
        return [new Adw.ActionRow({
            title,
            subtitle: `Unsupported property type: ${spec.type ?? 'unknown'}`,
            use_markup: false,
        }), null];
    }
}

/**
 * Open the parameter editor for one wallpaper.
 *
 * @param {object} options
 * @param {Adw.PreferencesWindow} options.window parent window
 * @param {object} options.item wallpaper from `wwe list --json`
 * @param {object} options.overrides values saved for this wallpaper
 * @param {() => Promise<object[]>} options.load resolves to the property specs
 * @param {(overrides: object) => void} options.save called with the new values
 * @param {(message: string) => void} options.toast error reporting
 */
export function openPropertiesDialog({window, item, overrides, load, save, toast}) {
    const dialog = new Adw.Dialog({
        title: item.title || item.id,
        content_width: 600,
        content_height: 560,
    });

    const header = new Adw.HeaderBar();
    header.title_widget = new Adw.WindowTitle({
        title: item.title || item.id,
        subtitle: item.type ?? '',
    });
    const saveButton = new Gtk.Button({
        label: 'Save',
        css_classes: ['suggested-action'],
        sensitive: false,
    });
    const resetButton = new Gtk.Button({label: 'Reset', sensitive: Object.keys(overrides).length > 0});
    header.pack_end(saveButton);
    header.pack_start(resetButton);

    const page = new Adw.PreferencesPage();
    const group = new Adw.PreferencesGroup({
        title: 'Wallpaper parameters',
        description: 'Only the controls published by the wallpaper author appear here. ' +
            'Some wallpapers expose a single colour; speed, layer visibility and ' +
            'similar options are available only when the author added them.',
    });
    page.add(group);

    const toolbar = new Adw.ToolbarView({content: page});
    toolbar.add_top_bar(header);
    dialog.child = toolbar;

    const status = new Adw.ActionRow({title: 'Loading parameters…', use_markup: false});
    const spinner = new Gtk.Spinner({spinning: true, valign: Gtk.Align.CENTER});
    status.add_prefix(spinner);
    group.add(status);

    const fields = [];
    let built = false;

    const build = specs => {
        group.remove(status);
        built = true;
        const editable = specs.filter(spec => spec && spec.name && spec.type !== 'group');
        if (editable.length === 0) {
            group.add(new Adw.ActionRow({
                title: 'This wallpaper has no adjustable parameters',
                use_markup: false,
            }));
            return;
        }
        for (const spec of editable) {
            const saved = Object.prototype.hasOwnProperty.call(overrides, spec.name)
                ? overrides[spec.name]
                : spec.value;
            const control = makeControl(spec, spec.name, saved);
            if (!control)
                continue;
            const [row, read] = control;
            group.add(row);
            if (read) {
                fields.push({
                    key: spec.name,
                    read,
                    fallback: serialize(spec, spec.value),
                });
            }
        }
        saveButton.sensitive = fields.length > 0;
    };

    saveButton.connect('clicked', () => {
        const next = {};
        for (const field of fields) {
            const value = field.read();
            if (value !== null && String(value) !== field.fallback)
                next[field.key] = value;
        }
        save(next);
        dialog.close();
    });

    resetButton.connect('clicked', () => {
        save({});
        dialog.close();
    });

    dialog.present(window);

    load().then(specs => {
        if (dialog.get_root())
            build(specs);
    }).catch(error => {
        if (!dialog.get_root())
            return;
        group.remove(status);
        group.add(new Adw.ActionRow({
            title: 'Could not read the wallpaper parameters',
            subtitle: error.message,
            use_markup: false,
        }));
        toast(error.message);
    });

    return dialog;
}
