# AGENTS.md

## This repository is the stable implementation

Canonical, working GNOME Wallpaper Engine stack:

- `bin/wwe` — Python controller for `linux-wallpaperengine`.
- `systemd/wwe.service` — per-user service that starts the renderer at login.
- `extension/wayland-wallpaperengine@bhuwanjoshi-01.github.io/` — GNOME Shell extension.
- `~/.config/wwe/config.json` — user wallpaper choice; never reset it.

Keep the extension UUID `wayland-wallpaperengine@bhuwanjoshi-01.github.io`. `main` is the only branch: do not create backup, experimental or "next" branches in this repository.

## Do not reintroduce the Rust GWE

The Rust `gwe` backend and the `gwe@qyzom.github.io` extension were removed. On the target two-monitor setup they pushed `gnome-shell` to ~100% CPU and froze the desktop. Do not restore, port or merge that stack here, and do not rename the extension UUID, settings schema or service unit.

## Working rules

- Keep rendering in the external renderer process; never render inside the shell.
- Avoid full `global.stage` scans and other repeated shell-tree walks at startup or on renderer updates.
- Keep shell interaction small and defensive: validate actors and sources before assigning.
- Preserve the user's existing settings and wallpaper selection.
- Keep documentation minimal: `README.md`, `LICENSE`, `AGENTS.md`.

## Verification

- `node --check` every JavaScript file under `extension/`.
- `bash -n install.sh uninstall.sh scripts/*.sh`.
- `glib-compile-schemas --strict` if schemas change.
- After login on the real machine: wallpaper is visible on both monitors, `wwe.service` is active, and `gnome-shell` CPU stays low.
- The known "second monitor blank until workspace switch after boot" issue may only be changed with an explicit test on both monitors; do not apply speculative shell-wide rescans.
