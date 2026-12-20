// GNOME Wallpaper Engine - GNOME Shell extension preferences
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Exposes all `gwe` configuration keys in a Libadwaita preferences window.
// Changes are written through `gwe config` so `gwe.service` and the extension's
// PauseController pick them up live.

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {createLibraryPage} from './library.js';
import {CONFIG_PATH, runWwe} from './gwe.js';

const VOLUME_DEBOUNCE_MS = 250;
const FPS_DEBOUNCE_MS = 400;
const RELOAD_DEBOUNCE_MS = 150;

// What "Reset Settings to Defaults" writes. It leaves `source` and the
// wallpaper alone, so the current wallpaper stays.
const DEFAULT_SETTINGS = {
    fps: 30,
    silent: false,
    volume: 50,
    automute: false,
    audio_processing: false,
    pause: 'focus',
    overview_wallpaper: false,
    lockscreen_wallpaper: true,
    override_wallpaper: false,
    scaling: 'fill',
    gpu: 'igpu',
    backend: 'auto',
    video_player: 'auto',
    disable_mouse: false,
    disable_parallax: false,
    disable_particles: false,
    engine: null,
    extra_args: [],
};

const SCALING_OPTIONS = [
    {value: 'fill', label: 'Fill (crop to cover)'},
    {value: 'fit', label: 'Fit (letterbox)'},
    {value: 'stretch', label: 'Stretch'},
    {value: 'default', label: 'Default (wallpaper decides)'},
];

const PAUSE_OPTIONS = [
    {value: 'focus', label: 'Focused app'},
    {value: 'fullscreen', label: 'Fullscreen apps'},
    {value: 'never', label: 'Never'},
];

const GPU_OPTIONS = [
    {value: 'igpu', label: 'Integrated GPU'},
    {value: 'dgpu', label: 'Discrete NVIDIA GPU (PRIME offload)'},
];

const VIDEO_PLAYER_OPTIONS = [
    {value: 'auto', label: 'Automatic'},
    {value: 'mpv', label: 'mpv (hardware decoding)'},
    {value: 'engine', label: 'linux-wallpaperengine'},
];

const AUDIO_PROCESSING_OPTIONS = [
    {value: false, label: 'Off'},
    {value: 'auto', label: 'Automatic (audio-reactive wallpapers)'},
    {value: true, label: 'Always on'},
];

const BACKEND_OPTIONS = [
    {value: 'auto', label: 'Automatic'},
    {value: 'gnome', label: 'GNOME extension'},
    {value: 'layer-shell', label: 'Layer-shell (wlroots / KWin)'},
];

function normalizeAudioProcessing(value) {
    if (value === true || value === 'true' || value === 'on')
        return true;
    if (value === false || value === 'false' || value === 'off' || value === null || value === undefined)
        return false;
    return 'auto';
}

// Parse a shell-like argument string into an argv array.
export function parseExtraArgs(text) {
    const args = [];
    let current = '';
    let hasToken = false;
    let quote = null;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quote === "'") {
            if (ch === "'")
                quote = null;
            else
                current += ch;
        } else if (quote === '"') {
            if (ch === '"') {
                quote = null;
            } else if (ch === '\\' && i + 1 < text.length && ['"', '\\'].includes(text[i + 1])) {
                current += text[++i];
            } else {
                current += ch;
            }
        } else if (/\s/.test(ch)) {
            if (hasToken) {
                args.push(current);
                current = '';
                hasToken = false;
            }
        } else if (ch === "'" || ch === '"') {
            quote = ch;
            hasToken = true;
        } else if (ch === '\\' && i + 1 < text.length) {
            current += text[++i];
            hasToken = true;
        } else {
            current += ch;
            hasToken = true;
        }
    }

    if (quote !== null)
        throw new Error('Unclosed quote in extra arguments');
    if (hasToken)
        args.push(current);
    return args;
}

export function formatExtraArgs(args) {
    if (!Array.isArray(args) || args.length === 0)
        return '';
    return args.map(arg => {
        const s = String(arg);
        if (s === '' || /[\s"'\\]/.test(s))
            return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
        return s;
    }).join(' ');
}

function makeComboRow({title, subtitle, options, onChange}) {
    const row = new Adw.ComboRow({
        title,
        subtitle,
        model: Gtk.StringList.new(options.map(o => o.label)),
    });
    row.connect('notify::selected', () => {
        const opt = options[row.selected];
        if (opt !== undefined)
            onChange(opt.value);
    });
    return {
        row,
        setValue(value) {
            const idx = options.findIndex(o => o.value === value);
            row.selected = idx >= 0 ? idx : 0;
        },
    };
}

function makeSwitchRow({title, subtitle, onChange}) {
    const row = new Adw.SwitchRow({title, subtitle});
    row.connect('notify::active', () => onChange(row.active));
    return {
        row,
        setValue(value) {
            row.active = Boolean(value);
        },
    };
}

export default class WaylandWallpaperEnginePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_search_enabled(true);
        window.set_default_size(760, 720);

        const cancellable = new Gio.Cancellable();
        const pendingWrites = new Map();
        let syncing = false;
        let writing = false;
        let volumeTimeoutId = 0;
        let fpsTimeoutId = 0;
        let reloadTimeoutId = 0;
        let pendingVolume = null;
        let pendingFps = null;
        let lastEngineText = '';
        let lastExtraArgsText = '';

        const showToast = title => {
            window.add_toast(new Adw.Toast({title}));
        };

        const flushWrites = async (useCancellable = true) => {
            if (writing || pendingWrites.size === 0)
                return;
            writing = true;
            try {
                while (pendingWrites.size > 0) {
                    const batch = new Map(pendingWrites);
                    pendingWrites.clear();
                    const pairs = [...batch.entries()].map(([k, v]) => `${k}=${JSON.stringify(v)}`);
                    try {
                        await runWwe(['config', ...pairs], useCancellable ? cancellable : null);
                    } catch (e) {
                        if (!cancellable.is_cancelled()) {
                            console.error(`[gwe] ${e.message}`);
                            showToast(`Failed to save setting: ${e.message}`);
                        }
                    }
                }
            } finally {
                writing = false;
            }
        };

        const queueWrite = updates => {
            if (syncing)
                return;
            for (const [k, v] of Object.entries(updates))
                pendingWrites.set(k, v);
            flushWrites();
        };

        // Page 1: Wallpapers (the Steam Workshop library that used to live in
        // the top bar picker).
        const libraryPage = createLibraryPage({window, cancellable, toast: showToast});
        window.add(libraryPage.page);

        // Page 2: every setting, grouped so the window search can filter both
        // the wallpapers and the settings by name.
        const generalPage = new Adw.PreferencesPage({
            title: 'Settings',
            icon_name: 'preferences-system-symbolic',
        });

        const errorGroup = new Adw.PreferencesGroup({visible: false});
        const errorRow = new Adw.ActionRow({
            title: 'gwe command unavailable',
            subtitle: 'Install gwe with install.sh to configure GNOME Wallpaper Engine.',
            use_markup: false,
        });
        errorRow.add_prefix(new Gtk.Image({
            icon_name: 'dialog-warning-symbolic',
            css_classes: ['warning'],
        }));
        const runTerminalScript = (script) => {
            const terminals = [
                ['kgx', '--', 'bash', '-c', script],
                ['gnome-terminal', '--', 'bash', '-c', script],
                ['ptyxis', '--', 'bash', '-c', script],
                ['xterm', '-e', 'bash', '-c', script],
            ];
            for (const argv of terminals) {
                if (GLib.find_program_in_path(argv[0])) {
                    try {
                        Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
                    } catch (e) {
                        showToast(`Failed to launch ${argv[0]}: ${e.message}`);
                    }
                    return;
                }
            }
            try {
                Gio.Subprocess.new(['bash', '-c', script], Gio.SubprocessFlags.NONE);
            } catch (e) {
                showToast(`Failed to run script: ${e.message}`);
            }
        };

        const setupScript =
            'SRC="$HOME/.local/share/gwe/src"; ' +
            'if [ ! -f "$SRC/install.sh" ]; then ' +
            'mkdir -p "$(dirname "$SRC")" && git clone https://github.com/Qyzom/GNOME-Wallpaper-Engine.git "$SRC"; ' +
            'fi; ' +
            'bash "$SRC/install.sh" --yes; ' +
            'echo "Done. Press Enter to close..."; read -r _';

        const uninstallScript =
            'SRC="$HOME/.local/share/gwe/src"; ' +
            'if [ -f "$SRC/uninstall.sh" ]; then bash "$SRC/uninstall.sh"; ' +
            'else rm -f "$HOME/.local/bin/gwe" "$HOME/.config/systemd/user/gwe.service"; ' +
            'systemctl --user disable --now gwe.service 2>/dev/null || true; ' +
            'rm -rf "$HOME/.local/share/gnome-shell/extensions/gwe@qyzom.github.io" "$HOME/.local/share/gwe"; fi; ' +
            'echo "Uninstalled. Press Enter to close..."; read -r _';

        const setupErrBtn = new Gtk.Button({
            label: 'Setup GWE',
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
        });
        setupErrBtn.connect('clicked', () => runTerminalScript(setupScript));
        errorRow.add_suffix(setupErrBtn);
        errorGroup.add(errorRow);
        generalPage.add(errorGroup);

        const sourceGroup = new Adw.PreferencesGroup({
            title: 'Wallpaper Source',
        });
        const followSwitch = makeSwitchRow({
            title: 'Follow the Wallpaper Engine app',
            subtitle: 'Use the wallpaper selected in Steam\'s Wallpaper Engine app when available',
            onChange: active => queueWrite({source: active ? 'wallpaper-engine' : 'manual'}),
        });
        sourceGroup.add(followSwitch.row);
        generalPage.add(sourceGroup);

        const displayGroup = new Adw.PreferencesGroup({
            title: 'Display &amp; Playback',
        });
        const scalingCombo = makeComboRow({
            title: 'Scaling',
            subtitle: 'How the wallpaper is fitted to your monitor',
            options: SCALING_OPTIONS,
            onChange: value => queueWrite({scaling: value}),
        });
        displayGroup.add(scalingCombo.row);

        const fpsAdjustment = new Gtk.Adjustment({
            lower: 1,
            upper: 240,
            step_increment: 5,
            page_increment: 15,
            value: DEFAULT_SETTINGS.fps,
        });
        const fpsRow = new Adw.SpinRow({
            title: 'Frame Rate Limit',
            subtitle: 'Target FPS for scene and web wallpapers',
            adjustment: fpsAdjustment,
            numeric: true,
        });
        fpsRow.connect('notify::value', () => {
            if (syncing)
                return;
            const fps = Math.round(fpsRow.value);
            pendingFps = fps;
            if (fpsTimeoutId)
                GLib.Source.remove(fpsTimeoutId);
            fpsTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FPS_DEBOUNCE_MS, () => {
                fpsTimeoutId = 0;
                const value = pendingFps;
                pendingFps = null;
                if (value !== null)
                    queueWrite({fps: value});
                return GLib.SOURCE_REMOVE;
            });
        });
        displayGroup.add(fpsRow);

        const pauseCombo = makeComboRow({
            title: 'Pause Playback',
            subtitle: 'Fullscreen mode pauses only the monitor covered by a fullscreen app',
            options: PAUSE_OPTIONS,
            onChange: value => queueWrite({pause: value}),
        });
        displayGroup.add(pauseCombo.row);

        // The config key is the positive "keep animating" flag, the switch is
        // the negative (and clearer) "pause" flag.
        const pauseOverviewSwitch = makeSwitchRow({
            title: 'Pause Wallpaper in Overview',
            subtitle: 'Freeze the last frame while the overview is open to keep it smooth; turn off to keep the wallpaper animating there',
            onChange: paused => queueWrite({overview_wallpaper: !paused}),
        });
        displayGroup.add(pauseOverviewSwitch.row);

        const lockscreenWallpaperSwitch = makeSwitchRow({
            title: 'Show Wallpaper on Lock Screen',
            subtitle: 'Show the last frame on the lock screen; animation pauses while locked',
            onChange: active => queueWrite({lockscreen_wallpaper: active}),
        });
        displayGroup.add(lockscreenWallpaperSwitch.row);

        const overrideWallpaperSwitch = makeSwitchRow({
            title: 'Override Wallpaper Image',
            subtitle: 'Save a snapshot of the active wallpaper as GNOME\'s static desktop and lock screen background; restores your original image when turned off',
            onChange: active => queueWrite({override_wallpaper: active}),
        });
        displayGroup.add(overrideWallpaperSwitch.row);
        generalPage.add(displayGroup);

        const graphicsGroup = new Adw.PreferencesGroup({
            title: 'Graphics &amp; Video',
        });
        const gpuCombo = makeComboRow({
            title: 'GPU',
            subtitle: 'Discrete NVIDIA GPU uses PRIME render offload',
            options: GPU_OPTIONS,
            onChange: value => queueWrite({gpu: value}),
        });
        graphicsGroup.add(gpuCombo.row);

        const videoPlayerCombo = makeComboRow({
            title: 'Video Player',
            subtitle: 'Automatic uses hardware-decoded mpv on GNOME',
            options: VIDEO_PLAYER_OPTIONS,
            onChange: value => queueWrite({video_player: value}),
        });
        graphicsGroup.add(videoPlayerCombo.row);
        generalPage.add(graphicsGroup);

        const effectsGroup = new Adw.PreferencesGroup({
            title: 'Effects',
            description: 'Scene effects that cost render time; turning them off keeps the wallpaper static but smoother.',
        });
        const parallaxSwitch = makeSwitchRow({
            title: 'Pointer Parallax',
            subtitle: 'Let the scene shift with the pointer; disabling it also avoids the empty border it can expose',
            onChange: active => queueWrite({disable_parallax: !active}),
        });
        effectsGroup.add(parallaxSwitch.row);

        const particlesSwitch = makeSwitchRow({
            title: 'Particles',
            subtitle: 'Draw particle effects such as snow, rain or sparks',
            onChange: active => queueWrite({disable_particles: !active}),
        });
        effectsGroup.add(particlesSwitch.row);
        generalPage.add(effectsGroup);

        // Audio, input, renderer and maintenance all belong to the same
        // Settings tab so the window's search covers every group at once.
        const audioGroup = new Adw.PreferencesGroup({
            title: 'Audio',
        });
        const silentSwitch = makeSwitchRow({
            title: 'Mute Wallpaper Audio',
            subtitle: 'Silence the wallpaper without losing your saved volume level',
            onChange: active => queueWrite({silent: active}),
        });
        audioGroup.add(silentSwitch.row);

        const volumeRow = new Adw.ActionRow({
            title: 'Volume',
            subtitle: 'Applied live without restarting the wallpaper',
        });
        const volumeAdjustment = new Gtk.Adjustment({
            lower: 0,
            upper: 100,
            step_increment: 5,
            page_increment: 10,
            value: DEFAULT_SETTINGS.volume,
        });
        const volumeScale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: volumeAdjustment,
            digits: 0,
            draw_value: false,
            width_request: 180,
            valign: Gtk.Align.CENTER,
        });
        const volumeLabel = new Gtk.Label({
            label: `${DEFAULT_SETTINGS.volume}%`,
            width_chars: 4,
            xalign: 1,
            valign: Gtk.Align.CENTER,
            css_classes: ['dim-label', 'numeric'],
        });
        volumeScale.connect('value-changed', () => {
            const vol = Math.round(volumeScale.get_value());
            volumeLabel.label = `${vol}%`;
            if (syncing)
                return;
            // Dragging the slider above 0 while muted unmutes automatically.
            const unmute = vol > 0 && silentSwitch.row.active;
            if (unmute) {
                syncing = true;
                silentSwitch.setValue(false);
                syncing = false;
            }
            pendingVolume = unmute ? {volume: vol, silent: false} : {volume: vol};
            if (volumeTimeoutId)
                GLib.Source.remove(volumeTimeoutId);
            volumeTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, VOLUME_DEBOUNCE_MS, () => {
                volumeTimeoutId = 0;
                const updates = pendingVolume;
                pendingVolume = null;
                if (updates !== null)
                    queueWrite(updates);
                return GLib.SOURCE_REMOVE;
            });
        });
        volumeRow.add_suffix(volumeScale);
        volumeRow.add_suffix(volumeLabel);
        audioGroup.add(volumeRow);

        const automuteSwitch = makeSwitchRow({
            title: 'Mute While Other Apps Play Audio',
            subtitle: 'Automatically silence the wallpaper when another application outputs sound',
            onChange: active => queueWrite({automute: active}),
        });
        audioGroup.add(automuteSwitch.row);

        const audioProcCombo = makeComboRow({
            title: 'Audio-Reactive Visualisers',
            subtitle: 'Records speaker output (shows GNOME\'s microphone indicator while active)',
            options: AUDIO_PROCESSING_OPTIONS,
            onChange: value => queueWrite({audio_processing: value}),
        });
        audioGroup.add(audioProcCombo.row);
        generalPage.add(audioGroup);

        const inputGroup = new Adw.PreferencesGroup({
            title: 'Mouse Interaction',
        });
        const disableMouseSwitch = makeSwitchRow({
            title: 'Disable Mouse Interaction',
            subtitle: 'Turns off cursor tracking, desktop clicks, and camera parallax',
            onChange: active => queueWrite({disable_mouse: active}),
        });
        inputGroup.add(disableMouseSwitch.row);
        generalPage.add(inputGroup);

        const rendererGroup = new Adw.PreferencesGroup({
            title: 'Renderer',
            description: 'Leave the engine path empty to auto-detect ~/.local/opt/linux-wallpaperengine or PATH. Extra arguments are appended to linux-wallpaperengine.',
        });
        const backendCombo = makeComboRow({
            title: 'Backend',
            subtitle: 'Automatic uses this extension on GNOME Wayland and layer-shell elsewhere',
            options: BACKEND_OPTIONS,
            onChange: value => queueWrite({backend: value}),
        });
        rendererGroup.add(backendCombo.row);

        const engineRow = new Adw.EntryRow({
            title: 'Engine Executable Path',
            show_apply_button: true,
        });
        const clearEngineButton = new Gtk.Button({
            icon_name: 'edit-clear-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Use auto-detected engine',
            css_classes: ['flat'],
            visible: false,
        });
        const browseEngineButton = new Gtk.Button({
            icon_name: 'document-open-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Choose linux-wallpaperengine executable',
            css_classes: ['flat'],
        });
        engineRow.add_suffix(clearEngineButton);
        engineRow.add_suffix(browseEngineButton);

        engineRow.connect('notify::text', () => {
            clearEngineButton.visible = engineRow.text.trim().length > 0;
        });
        engineRow.connect('apply', () => {
            const trimmed = engineRow.text.trim();
            lastEngineText = trimmed;
            queueWrite({engine: trimmed || null});
            showToast(trimmed ? 'Engine path saved' : 'Using auto-detected engine');
        });
        clearEngineButton.connect('clicked', () => {
            syncing = true;
            engineRow.text = '';
            lastEngineText = '';
            clearEngineButton.visible = false;
            syncing = false;
            queueWrite({engine: null});
            showToast('Using auto-detected engine');
        });
        browseEngineButton.connect('clicked', () => {
            const dialog = new Gtk.FileDialog({
                title: 'Select linux-wallpaperengine Executable',
            });
            const currentPath = engineRow.text.trim();
            const defaultDir = GLib.build_filenamev([
                GLib.get_home_dir(), '.local', 'opt', 'linux-wallpaperengine',
            ]);
            const startFile = currentPath
                ? Gio.File.new_for_path(currentPath).get_parent()
                : Gio.File.new_for_path(defaultDir);
            if (startFile?.query_exists(null))
                dialog.set_initial_folder(startFile);

            dialog.open(window, cancellable, (d, res) => {
                let file;
                try {
                    file = d.open_finish(res);
                } catch {
                    return; // dismissed or cancelled
                }
                const path = file?.get_path();
                if (!path)
                    return;
                syncing = true;
                engineRow.text = path;
                lastEngineText = path;
                clearEngineButton.visible = true;
                syncing = false;
                queueWrite({engine: path});
                showToast('Engine path saved');
            });
        });
        rendererGroup.add(engineRow);

        const extraArgsRow = new Adw.EntryRow({
            title: 'Extra Engine Arguments',
            show_apply_button: true,
        });
        extraArgsRow.connect('notify::text', () => {
            extraArgsRow.remove_css_class('error');
        });
        extraArgsRow.connect('apply', () => {
            try {
                const parsed = parseExtraArgs(extraArgsRow.text);
                extraArgsRow.remove_css_class('error');
                const formatted = formatExtraArgs(parsed);
                syncing = true;
                extraArgsRow.text = formatted;
                lastExtraArgsText = formatted;
                syncing = false;
                queueWrite({extra_args: parsed});
                showToast('Extra arguments saved');
            } catch (e) {
                extraArgsRow.add_css_class('error');
                showToast(e.message);
            }
        });
        rendererGroup.add(extraArgsRow);
        generalPage.add(rendererGroup);

        const maintenanceGroup = new Adw.PreferencesGroup({
            title: 'Service &amp; Maintenance',
        });

        const restartRow = new Adw.ActionRow({
            title: 'Restart Wallpaper Service',
            subtitle: 'Reloads gwe.service (useful after monitor or resolution changes)',
        });
        const restartButton = new Gtk.Button({
            label: 'Restart',
            valign: Gtk.Align.CENTER,
        });
        restartButton.connect('clicked', async () => {
            restartButton.sensitive = false;
            try {
                await runWwe(['restart'], cancellable);
                if (!cancellable.is_cancelled())
                    showToast('Wallpaper service restarted');
            } catch (e) {
                if (!cancellable.is_cancelled())
                    showToast(`Restart failed: ${e.message}`);
            } finally {
                if (!cancellable.is_cancelled())
                    restartButton.sensitive = true;
            }
        });
        restartRow.add_suffix(restartButton);
        maintenanceGroup.add(restartRow);

        const configRow = new Adw.ActionRow({
            title: 'Configuration File',
            subtitle: CONFIG_PATH,
            subtitle_selectable: true,
            use_markup: false,
        });
        const openConfigButton = new Gtk.Button({
            icon_name: 'document-open-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Open configuration file',
        });
        openConfigButton.connect('clicked', () => {
            const cfgFile = Gio.File.new_for_path(CONFIG_PATH);
            const target = cfgFile.query_exists(null) ? cfgFile : cfgFile.get_parent();
            if (target?.query_exists(null))
                Gio.AppInfo.launch_default_for_uri_async(target.get_uri(), null, null, null);
            else
                showToast('Configuration file has not been created yet');
        });
        configRow.add_suffix(openConfigButton);
        maintenanceGroup.add(configRow);

        const resetRow = new Adw.ActionRow({
            title: 'Reset Settings to Defaults',
            subtitle: 'Restores all settings while keeping your current wallpaper',
        });
        const resetButton = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        resetButton.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({
                heading: 'Reset settings to defaults?',
                body: 'All settings will be restored to their default values. Your current wallpaper selection will be kept.',
            });
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('reset', 'Reset');
            dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.choose(window, cancellable, (d, res) => {
                let response;
                try {
                    response = d.choose_finish(res);
                } catch {
                    return;
                }
                if (response !== 'reset')
                    return;
                applyConfig(DEFAULT_SETTINGS, true);
                queueWrite(DEFAULT_SETTINGS);
                showToast('Settings reset to defaults');
            });
        });
        resetRow.add_suffix(resetButton);
        maintenanceGroup.add(resetRow);
        generalPage.add(maintenanceGroup);

        window.add(generalPage);

        // Load & watch config
        const interactiveGroups = [
            sourceGroup, displayGroup, graphicsGroup, effectsGroup,
            audioGroup, inputGroup, rendererGroup, maintenanceGroup,
        ];

        const setControlsSensitive = sensitive => {
            for (const group of interactiveGroups)
                group.sensitive = sensitive;
        };

        const applyConfig = (cfg, forceEntries = false) => {
            syncing = true;
            try {
                if (cfg.source !== undefined)
                    followSwitch.setValue(cfg.source === 'wallpaper-engine');
                scalingCombo.setValue(cfg.scaling ?? DEFAULT_SETTINGS.scaling);
                fpsRow.value = Number(cfg.fps ?? DEFAULT_SETTINGS.fps);
                pauseCombo.setValue(cfg.pause ?? DEFAULT_SETTINGS.pause);
                pauseOverviewSwitch.setValue(!Boolean(cfg.overview_wallpaper ?? DEFAULT_SETTINGS.overview_wallpaper));
                lockscreenWallpaperSwitch.setValue(Boolean(cfg.lockscreen_wallpaper ?? DEFAULT_SETTINGS.lockscreen_wallpaper));
                overrideWallpaperSwitch.setValue(Boolean(cfg.override_wallpaper ?? DEFAULT_SETTINGS.override_wallpaper));
                gpuCombo.setValue(cfg.gpu ?? DEFAULT_SETTINGS.gpu);
                videoPlayerCombo.setValue(cfg.video_player ?? DEFAULT_SETTINGS.video_player);

                silentSwitch.setValue(Boolean(cfg.silent ?? DEFAULT_SETTINGS.silent));
                const vol = Math.max(0, Math.min(100, Math.round(Number(cfg.volume ?? DEFAULT_SETTINGS.volume))));
                volumeScale.set_value(vol);
                volumeLabel.label = `${vol}%`;
                automuteSwitch.setValue(Boolean(cfg.automute ?? DEFAULT_SETTINGS.automute));
                audioProcCombo.setValue(normalizeAudioProcessing(cfg.audio_processing));
                disableMouseSwitch.setValue(Boolean(cfg.disable_mouse ?? DEFAULT_SETTINGS.disable_mouse));
                parallaxSwitch.setValue(!Boolean(cfg.disable_parallax ?? DEFAULT_SETTINGS.disable_parallax));
                particlesSwitch.setValue(!Boolean(cfg.disable_particles ?? DEFAULT_SETTINGS.disable_particles));

                backendCombo.setValue(cfg.backend ?? DEFAULT_SETTINGS.backend);

                const engineText = cfg.engine ? String(cfg.engine) : '';
                if (forceEntries || engineRow.text === lastEngineText) {
                    engineRow.text = engineText;
                    lastEngineText = engineText;
                    clearEngineButton.visible = engineText.length > 0;
                }

                const extraText = formatExtraArgs(cfg.extra_args);
                if (forceEntries || extraArgsRow.text === lastExtraArgsText) {
                    extraArgsRow.text = extraText;
                    lastExtraArgsText = extraText;
                    extraArgsRow.remove_css_class('error');
                }
            } finally {
                syncing = false;
            }
        };

        const loadConfig = async () => {
            try {
                const stdout = await runWwe(['config'], cancellable);
                if (cancellable.is_cancelled())
                    return;
                const cfg = JSON.parse(stdout);
                errorGroup.visible = false;
                setControlsSensitive(true);
                applyConfig(cfg);
            } catch (e) {
                if (cancellable.is_cancelled())
                    return;
                console.error(`[gwe] ${e.message}`);
                errorRow.subtitle = `${e.message}. Make sure gwe is installed (install.sh).`;
                errorGroup.visible = true;
                setControlsSensitive(false);
            }
        };

        let configMonitor = null;
        let configMonitorId = 0;
        try {
            const configFile = Gio.File.new_for_path(CONFIG_PATH);
            configMonitor = configFile.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
            configMonitorId = configMonitor.connect('changed', () => {
                if (writing || pendingWrites.size > 0 || volumeTimeoutId || fpsTimeoutId)
                    return;
                if (reloadTimeoutId)
                    GLib.Source.remove(reloadTimeoutId);
                reloadTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RELOAD_DEBOUNCE_MS, () => {
                    reloadTimeoutId = 0;
                    if (!writing && pendingWrites.size === 0)
                        loadConfig();
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch {
            // Live reload is optional if the config directory cannot be monitored yet.
        }

        window.connect('close-request', () => {
            if (reloadTimeoutId) {
                GLib.Source.remove(reloadTimeoutId);
                reloadTimeoutId = 0;
            }
            if (volumeTimeoutId) {
                GLib.Source.remove(volumeTimeoutId);
                volumeTimeoutId = 0;
                if (pendingVolume !== null) {
                    for (const [k, v] of Object.entries(pendingVolume))
                        pendingWrites.set(k, v);
                    pendingVolume = null;
                }
            }
            if (fpsTimeoutId) {
                GLib.Source.remove(fpsTimeoutId);
                fpsTimeoutId = 0;
                if (pendingFps !== null) {
                    pendingWrites.set('fps', pendingFps);
                    pendingFps = null;
                }
            }
            if (pendingWrites.size > 0)
                flushWrites(false);

            if (configMonitor) {
                configMonitor.disconnect(configMonitorId);
                configMonitor.cancel();
                configMonitor = null;
            }
            cancellable.cancel();
            return false;
        });

        const installGroup = new Adw.PreferencesGroup({
            title: 'Setup & Uninstall',
            description: 'Install, repair or completely remove GWE backend and service',
        });
        const setupRow = new Adw.ActionRow({
            title: 'Setup / Repair GWE',
            subtitle: 'Install dependencies, build engine if needed, and enable gwe.service',
        });
        const setupBtn = new Gtk.Button({
            label: 'Run Setup',
            valign: Gtk.Align.CENTER,
        });
        setupBtn.connect('clicked', () => runTerminalScript(setupScript));
        setupRow.add_suffix(setupBtn);
        installGroup.add(setupRow);

        const uninstallRow = new Adw.ActionRow({
            title: 'Uninstall GWE',
            subtitle: 'Stop service and remove GWE binary, service and extension',
        });
        const uninstallBtn = new Gtk.Button({
            label: 'Uninstall',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        uninstallBtn.connect('clicked', () => runTerminalScript(uninstallScript));
        uninstallRow.add_suffix(uninstallBtn);
        installGroup.add(uninstallRow);
        generalPage.add(installGroup);

        loadConfig();
    }
}
