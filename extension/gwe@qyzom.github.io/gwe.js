// GNOME Wallpaper Engine - shared gwe CLI & config path helpers
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Imported by both the GNOME Shell extension and prefs.js, so this module must
// stay free of Shell/Clutter/St/Meta and GTK/Adwaita imports.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const CONFIG_PATH = GLib.build_filenamev([
    GLib.get_user_config_dir(),
    'gwe',
    'config.json',
]);

export function wweBinary() {
    return GLib.find_program_in_path('gwe') ??
        GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'gwe']);
}

export function runWwe(args, cancellable = null) {
    return new Promise((resolve, reject) => {
        let proc;
        try {
            proc = Gio.Subprocess.new(
                [wweBinary(), ...args],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );
        } catch (e) {
            reject(e);
            return;
        }
        proc.communicate_utf8_async(null, cancellable, (p, res) => {
            try {
                const [, stdout, stderr] = p.communicate_utf8_finish(res);
                if (p.get_successful())
                    resolve(stdout);
                else
                    reject(new Error(stderr.trim() || `gwe ${args.join(' ')} failed`));
            } catch (e) {
                reject(e);
            }
        });
    });
}
