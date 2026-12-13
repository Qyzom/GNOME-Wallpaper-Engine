// GNOME Wallpaper Engine - pausing the renderer while nobody looks at it
// SPDX-License-Identifier: GPL-3.0-or-later
//
// A paused renderer uses no CPU or GPU, and without new frames GNOME Shell has
// nothing to repaint; the clones keep showing the last frame. The extension
// decides when to pause and asks `wwe run`, which owns the renderer process,
// to stop or continue it ("pause <pid>" / "resume <pid>" on supervisor.sock).
//
// With several monitors, a monitor without windows still shows the wallpaper,
// so its renderer keeps playing while an app is focused on another monitor
// (muted: input.js plays sound only while the desktop is focused).

import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {DatagramSender} from './control-socket.js';
import {EmptyMonitors} from './monitors.js';
import {desktopActive, isRenderer} from './renderer.js';
import {CONFIG_PATH} from './wwe.js';

// wwe's config; the extension only reads "pause":
//   "focus"      (default) play while the desktop is focused, and on monitors
//                without windows
//   "fullscreen" pause only while another window is fullscreen
//   "never"
const PAUSE_MODES = new Set(['focus', 'fullscreen', 'never']);

export class PauseController {
    constructor(tracker, onPausedChanged, onDisplayChanged = () => {}) {
        this._tracker = tracker;
        this._onPausedChanged = onPausedChanged;
        this._onDisplayChanged = onDisplayChanged;
        this._mode = 'focus';
        this._overviewWallpaper = false;
        this._lockscreenWallpaper = true;
        this._displayContext = null;
        this._paused = false;
        this._stoppedPids = new Set();
        this._supervisor = new DatagramSender('supervisor.sock');
        this._reportedUnreachable = false;

        this._configFile = Gio.File.new_for_path(CONFIG_PATH);
        this._configCancellable = new Gio.Cancellable();
        this._configMonitor = this._configFile.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._configMonitorId = this._configMonitor.connect('changed', () => this._loadConfig());

        const update = () => this.update();
        this._signals = [
            [global.display, global.display.connect('in-fullscreen-changed', update)],
            [global.display, global.display.connect('notify::focus-window', update)],
            [global.workspace_manager, global.workspace_manager.connect('active-workspace-changed', update)],
            [Main.overview, Main.overview.connect('showing', update)],
            [Main.overview, Main.overview.connect('hidden', update)],
            [Main.sessionMode, Main.sessionMode.connect('updated', update)],
        ];
        this._emptyMonitors = new EmptyMonitors(update);

        this._loadConfig();
    }

    destroy() {
        this._configCancellable.cancel();
        this._configMonitor.disconnect(this._configMonitorId);
        this._configMonitor.cancel();
        for (const [object, id] of this._signals)
            object.disconnect(id);
        this._signals = [];
        this._emptyMonitors.destroy();
        this._emptyMonitors = null;

        // never leave a renderer frozen
        for (const pid of this._stoppedPids)
            this._supervisor.send(`resume ${pid}`);
        this._stoppedPids.clear();
        this._supervisor.close();
    }

    update() {
        const displayContext = `${Main.overview.visible}:${Main.sessionMode.isLocked}`;
        if (displayContext !== this._displayContext) {
            this._displayContext = displayContext;
            this._onDisplayChanged();
        }

        const playing = this._playingRenderers();
        const pause = playing.size === 0;
        if (pause !== this._paused) {
            this._paused = pause;
            this._onPausedChanged(pause);
        }

        const runningPids = new Set();
        for (const win of this._tracker.windows) {
            const pid = win.get_pid();
            if (pid <= 0)
                continue;
            runningPids.add(pid);
            // a renderer still waiting for its first frame must keep running
            const stop = !playing.has(win) && this._tracker.isReady(win);
            if (stop && !this._stoppedPids.has(pid)) {
                if (this._sendToSupervisor(`pause ${pid}`))
                    this._stoppedPids.add(pid);
            } else if (!stop && this._stoppedPids.has(pid)) {
                this._sendToSupervisor(`resume ${pid}`);
                this._stoppedPids.delete(pid);
            }
        }
        for (const pid of [...this._stoppedPids]) {
            if (!runningPids.has(pid))
                this._stoppedPids.delete(pid);
        }
    }

    // Whether the clones show the renderer at all. The overview keeps the
    // wallpaper: the renderer may pause there, but the last frame must stay on
    // screen, so opening the overview never blanks the desktop or the workspace
    // previews. Only the lock-screen setting hides it.
    showWallpaper() {
        if (Main.sessionMode.isLocked && !this._lockscreenWallpaper)
            return false;
        return true;
    }

    // The renderer windows that should play now.
    _playingRenderers() {
        const all = new Set(this._tracker.windows);
        // Never leave the renderer running while locked; the clones keep the
        // last frame (or hide it, see showWallpaper()).
        if (Main.sessionMode.isLocked)
            return new Set();

        // The overview rescales the wallpaper in the desktop, the backdrop and
        // every workspace preview at once. Keeping the renderer running there
        // saturates the GPU and makes the overview stutter, so it is paused by
        // default; the clones keep showing the last frame (extension.js never
        // hides them). overview_wallpaper keeps it live for people who want
        // that. This is checked before "never": the setting explicitly decides
        // whether the wallpaper moves in the overview.
        if (Main.overview.visible)
            return this._overviewWallpaper ? all : new Set();

        if (this._mode === 'never')
            return all;

        const fullscreen = this._fullscreenMonitors();

        if (this._mode === 'fullscreen') {
            const monitorCount = global.display.get_n_monitors();
            // The GNOME backend currently shares one renderer surface across
            // monitors. Keep it alive for every uncovered monitor; Mutter
            // already occludes it where a fullscreen window is displayed.
            if (all.size === 1 && fullscreen.size < monitorCount)
                return all;
            return new Set([...all].filter(win => !fullscreen.has(win.get_monitor())));
        }

        if (desktopActive())
            return all;

        // Monitors without windows still show the wallpaper.
        const shown = this._emptyMonitors.indices.map(i => this._tracker.windowFor(i));
        return new Set(shown.filter(win => win !== null));
    }

    // The renderer windows are fullscreen too; pause only renderers whose own
    // monitor is covered by another fullscreen app.
    _fullscreenMonitors() {
        const workspace = global.workspace_manager.get_active_workspace();
        return new Set(global.display.list_all_windows()
            .filter(w => !isRenderer(w) && w.is_fullscreen() && !w.minimized &&
                w.located_on_workspace(workspace))
            .map(w => w.get_monitor()));
    }

    _sendToSupervisor(message) {
        const sent = this._supervisor.send(message);
        if (!sent && !this._reportedUnreachable) {
            this._reportedUnreachable = true;
            console.warn('[wayland-wallpaperengine] cannot reach wwe (supervisor.sock); ' +
                'update wwe with the installer so the wallpaper can pause');
        }
        return sent;
    }

    _loadConfig() {
        this._configCancellable.cancel();
        const cancellable = new Gio.Cancellable();
        this._configCancellable = cancellable;
        this._configFile.load_contents_async(cancellable, (file, result) => {
            if (cancellable.is_cancelled())
                return;
            let mode = 'focus';
            let overviewWallpaper = false;
            let lockscreenWallpaper = true;
            try {
                const [, bytes] = file.load_contents_finish(result);
                const config = JSON.parse(new TextDecoder().decode(bytes));
                const value = config.pause;
                if (PAUSE_MODES.has(value))
                    mode = value;
                overviewWallpaper = Boolean(config.overview_wallpaper ?? false);
                lockscreenWallpaper = Boolean(config.lockscreen_wallpaper ?? true);
            } catch {
                // no config yet, or it is being rewritten: keep the default
            }
            this._mode = mode;
            this._overviewWallpaper = overviewWallpaper;
            this._lockscreenWallpaper = lockscreenWallpaper;
            this._onDisplayChanged();
            this.update();
        });
    }
}
