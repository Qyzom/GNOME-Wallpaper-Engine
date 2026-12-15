// GNOME Wallpaper Engine - recognising renderer and desktop windows
// SPDX-License-Identifier: GPL-3.0-or-later

import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Wayland app_ids of the renderers `gwe run` starts: the patched
// linux-wallpaperengine build and mpv (--wayland-app-id). Unpatched
// linux-wallpaperengine builds set no app_id, only this title.
export const ENGINE_APP_ID = 'linux-wallpaperengine';
export const VIDEO_APP_ID = 'gwe-video';
const ENGINE_FALLBACK_TITLE = 'wallpaperengine';

// Accepts a Meta.Window or a Meta.WindowActor: WorkspaceThumbnail._isOverviewWindow passes actors.
export function isRenderer(win) {
    if (win instanceof Meta.WindowActor)
        win = win.meta_window;
    if (!(win instanceof Meta.Window))
        return false;
    const appId = win.get_wm_class();
    if (appId)
        return appId === ENGINE_APP_ID || appId === VIDEO_APP_ID;
    return win.get_title() === ENGINE_FALLBACK_TITLE;
}

// A DESKTOP-type window, or the window of the Desktop Icons (DING)
// extension, which cannot set that type on Wayland.
export function isDesktopWindow(win) {
    if (!win)
        return false;
    if (win.get_window_type() === Meta.WindowType.DESKTOP)
        return true;
    return win.get_wm_class() === 'gjs' && (win.get_title() ?? '').startsWith('Desktop Icons');
}

// The user is looking at the desktop: nothing or the desktop is focused, and
// neither the overview nor the lock screen is showing.
export function desktopActive() {
    if (Main.sessionMode.isLocked || Main.overview.visible)
        return false;
    const focus = global.display.focus_window;
    return !focus || isDesktopWindow(focus) || isRenderer(focus);
}

// The window has drawn its first frame. get_texture() is null until then.
export function hasContent(windowActor) {
    const texture = windowActor.get_texture();
    if (!texture)
        return false;
    const [ok, width, height] = texture.get_preferred_size();
    return ok && width > 0 && height > 0;
}
