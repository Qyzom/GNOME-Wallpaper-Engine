// GNOME Wallpaper Engine - the "Wallpapers" page of the preferences window
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Replaces the old top bar picker: the Steam Workshop library lives in its own
// tab, next to the settings, and each wallpaper has a parameter editor for the
// properties its author published.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {openPropertiesDialog} from './property-editor.js';
import {runWwe} from './gwe.js';

const THUMB_WIDTH = 76;
const THUMB_HEIGHT = 46;
const THUMB_RADIUS = 8;
const WORKSHOP_URI = 'steam://url/SteamWorkshopPage/431960';

const TYPE_LABELS = {
    scene: 'Scene',
    video: 'Video',
    web: 'Web',
};

// Decoding a preview for every row on every refresh is the slowest part of
// opening this page, so keep the small rounded textures around.
const thumbnailCache = new Map();

function roundedThumbnail(path) {
    const [, sourceWidth, sourceHeight] = GdkPixbuf.Pixbuf.get_file_info(path);
    if (!sourceWidth || !sourceHeight)
        throw new Error(`Unreadable preview: ${path}`);

    const scale = Math.max(THUMB_WIDTH / sourceWidth, THUMB_HEIGHT / sourceHeight);
    const source = GdkPixbuf.Pixbuf.new_from_file_at_scale(path,
        Math.ceil(sourceWidth * scale), Math.ceil(sourceHeight * scale), true);
    const offsetX = Math.floor((source.width - THUMB_WIDTH) / 2);
    const offsetY = Math.floor((source.height - THUMB_HEIGHT) / 2);
    const input = source.read_pixel_bytes().get_data();
    const pixels = new Uint8Array(THUMB_WIDTH * THUMB_HEIGHT * 4);

    for (let y = 0; y < THUMB_HEIGHT; y++) {
        for (let x = 0; x < THUMB_WIDTH; x++) {
            const start = (y + offsetY) * source.rowstride + (x + offsetX) * source.n_channels;
            const position = (y * THUMB_WIDTH + x) * 4;
            pixels.set(input.subarray(start, start + 3), position);
            const dx = Math.max(THUMB_RADIUS - x - 0.5, x - THUMB_WIDTH + THUMB_RADIUS + 0.5, 0);
            const dy = Math.max(THUMB_RADIUS - y - 0.5, y - THUMB_HEIGHT + THUMB_RADIUS + 0.5, 0);
            const alpha = Math.max(0, Math.min(1, THUMB_RADIUS + 0.5 - Math.hypot(dx, dy)));
            pixels[position + 3] = alpha * (source.has_alpha ? input[start + 3] : 255);
        }
    }

    return Gdk.MemoryTexture.new(THUMB_WIDTH, THUMB_HEIGHT, Gdk.MemoryFormat.R8G8B8A8,
        new GLib.Bytes(pixels), THUMB_WIDTH * 4);
}

function previewTexture(item) {
    if (!item.preview)
        return null;
    if (!thumbnailCache.has(item.preview)) {
        let texture = null;
        try {
            texture = roundedThumbnail(item.preview);
        } catch {
            // A missing preview must not prevent selecting the wallpaper.
        }
        thumbnailCache.set(item.preview, texture);
    }
    return thumbnailCache.get(item.preview);
}

function previewWidget(item) {
    const picture = new Gtk.Picture({
        width_request: THUMB_WIDTH,
        height_request: THUMB_HEIGHT,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
        can_shrink: false,
    });
    const texture = previewTexture(item);
    if (texture)
        picture.paintable = texture;
    return picture;
}

function typeLabel(item) {
    return TYPE_LABELS[item.type] ?? (item.type ? String(item.type) : 'Wallpaper');
}

/**
 * Add the Wallpapers page to a preferences window.
 *
 * @param {object} options
 * @param {Adw.PreferencesWindow} options.window
 * @param {Gio.Cancellable} options.cancellable cancelled when the window closes
 * @param {(message: string) => void} options.toast
 * @returns {{page: Adw.PreferencesPage, reload: () => Promise<void>}}
 */
export function createLibraryPage({window, cancellable, toast}) {
    const page = new Adw.PreferencesPage({
        title: 'Wallpapers',
        icon_name: 'preferences-desktop-wallpaper-symbolic',
    });

    const group = new Adw.PreferencesGroup({
        title: 'Steam Workshop',
        description: 'Loading your downloaded wallpapers…',
    });

    const search = new Gtk.SearchEntry({
        placeholder_text: 'Search wallpapers',
        width_chars: 16,
        valign: Gtk.Align.CENTER,
    });

    const refreshButton = new Gtk.Button({
        icon_name: 'view-refresh-symbolic',
        tooltip_text: 'Reload the workshop library',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });

    const workshopButton = new Gtk.Button({
        icon_name: 'web-browser-symbolic',
        tooltip_text: 'Open the Steam Workshop',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });

    // Search and buttons must fit the group header at any window width; the
    // entry is vertically centered instead of stretching to the full height.
    const header = new Gtk.Box({spacing: 6, valign: Gtk.Align.CENTER});
    header.append(search);
    header.append(refreshButton);
    header.append(workshopButton);
    group.set_header_suffix(header);
    page.add(group);

    const statusRow = new Adw.ActionRow({
        title: 'Loading wallpapers…',
        use_markup: false,
    });
    group.add(statusRow);

    const emptyRow = new Adw.ActionRow({
        title: 'No wallpapers match your search',
        visible: false,
        use_markup: false,
    });
    group.add(emptyRow);

    let items = [];
    let rows = [];
    let reloading = false;
    let applying = false;
    let loaded = false;

    const filter = () => {
        const query = search.text.trim().toLocaleLowerCase();
        let found = false;
        for (const {row, text} of rows) {
            row.visible = text.includes(query);
            found ||= row.visible;
        }
        emptyRow.visible = loaded && !found;
        emptyRow.title = items.length > 0
            ? 'No wallpapers match your search'
            : 'No downloaded wallpapers';
        emptyRow.subtitle = items.length > 0
            ? ''
            : 'Subscribe to wallpapers in Steam Workshop and reload this page.';
    };

    const clearRows = () => {
        for (const {row} of rows)
            group.remove(row);
        rows = [];
    };

    const updateStatus = () => {
        group.set_description(
            `${items.length} wallpaper${items.length === 1 ? '' : 's'} downloaded`
        );
    };

    const rebuild = () => {
        clearRows();

        for (const item of items) {
            const row = new Adw.ActionRow({
                title: item.title || String(item.id),
                subtitle: `${typeLabel(item)} · ${item.id}`,
                use_markup: false,
                title_lines: 1,
                subtitle_lines: 1,
            });
            row.add_prefix(previewWidget(item));
            // Clicking the row applies the wallpaper; no separate button.
            row.activatable = true;
            row.connect('activated', () => applyWallpaper(item, row));

            const parameters = new Gtk.Button({
                icon_name: 'emblem-system-symbolic',
                tooltip_text: 'Wallpaper parameters',
                valign: Gtk.Align.CENTER,
                css_classes: ['flat'],
            });
            parameters.connect('clicked', () => editProperties(item));
            row.add_suffix(parameters);

            rows.push({
                row,
                item,
                text: `${item.title ?? ''} ${item.id} ${typeLabel(item)}`.toLocaleLowerCase(),
            });
            group.add(row);
        }

        updateStatus();
        statusRow.visible = false;
        // Keep the empty-state row below the wallpaper rows.
        group.remove(emptyRow);
        group.add(emptyRow);
        filter();
    };

    const reload = async () => {
        if (reloading)
            return;
        reloading = true;
        refreshButton.sensitive = false;
        try {
            const listOut = await runWwe(['list', '--json'], cancellable);
            if (cancellable.is_cancelled())
                return;
            items = JSON.parse(listOut);
            items.sort((a, b) => String(a.title || a.id)
                .localeCompare(String(b.title || b.id), undefined, {numeric: true}));
            loaded = true;
            rebuild();
        } catch (e) {
            if (cancellable.is_cancelled())
                return;
            clearRows();
            loaded = false;
            statusRow.visible = true;
            statusRow.title = 'Could not read the Steam Workshop library';
            statusRow.subtitle = e.message;
            group.set_description('gwe could not list the downloaded wallpapers.');
            emptyRow.visible = false;
        } finally {
            reloading = false;
            if (!cancellable.is_cancelled())
                refreshButton.sensitive = true;
        }
    };

    const applyWallpaper = async (item, row) => {
        // A click on a row while another wallpaper is still starting must not
        // restart the renderer twice.
        if (applying)
            return;
        applying = true;
        row.sensitive = false;
        try {
            await runWwe(['set', String(item.id)], cancellable);
            if (cancellable.is_cancelled())
                return;
            toast(`Wallpaper: ${item.title || item.id}`);
            await reload();
        } catch (e) {
            if (!cancellable.is_cancelled())
                toast(`Could not apply the wallpaper: ${e.message}`);
        } finally {
            applying = false;
            if (!cancellable.is_cancelled())
                row.sensitive = true;
        }
    };

    const editProperties = async item => {
        let saved = {};
        try {
            const cfg = JSON.parse(await runWwe(['config'], cancellable));
            const key = String(item.id);
            saved = (cfg.wallpaper_properties ?? {})[key] ?? {};
        } catch (e) {
            if (!cancellable.is_cancelled())
                toast(`Could not read the saved parameters: ${e.message}`);
            return;
        }
        if (cancellable.is_cancelled())
            return;

        openPropertiesDialog({
            window,
            item,
            overrides: saved,
            load: async () => JSON.parse(await runWwe(
                ['properties', '--json', String(item.id)], cancellable)),
            save: async next => {
                try {
                    await runWwe(['properties', String(item.id),
                        '--overrides', JSON.stringify(next)], cancellable);
                    if (!cancellable.is_cancelled())
                        toast(Object.keys(next).length > 0
                            ? 'Wallpaper parameters saved'
                            : 'Wallpaper parameters reset');
                    await reload();
                } catch (e) {
                    if (!cancellable.is_cancelled())
                        toast(`Could not save the parameters: ${e.message}`);
                }
            },
            toast,
        });
    };

    search.connect('search-changed', filter);
    refreshButton.connect('clicked', reload);
    workshopButton.connect('clicked', () => {
        Gio.AppInfo.launch_default_for_uri_async(WORKSHOP_URI, null, null, (_source, result) => {
            try {
                Gio.AppInfo.launch_default_for_uri_finish(result);
            } catch (e) {
                toast(e.message);
            }
        });
    });

    reload();

    return {page, reload};
}
