#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Remove GNOME Wallpaper Engine.
#
#   ./uninstall.sh           keep your settings and the linux-wallpaperengine build
#   ./uninstall.sh --purge   remove those too
set -uo pipefail

UUID="gwe@qyzom.github.io"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}"
STATE="${XDG_STATE_HOME:-$HOME/.local/state}"

systemctl --user disable --now gwe.service 2>/dev/null
rm -f "$CONFIG/systemd/user/gwe.service"
systemctl --user daemon-reload

# Restore GNOME's original static wallpaper if override_wallpaper had replaced it
# (the system gsettings: Miniconda's, if first in PATH, does not change the desktop)
GSETTINGS=/usr/bin/gsettings
[[ -x "$GSETTINGS" ]] || GSETTINGS=$(command -v gsettings)
if [[ -f "$STATE/gwe/wallpaper-backup.json" && -n "$GSETTINGS" ]] && command -v python3 >/dev/null; then
    python3 - "$STATE/gwe/wallpaper-backup.json" "$GSETTINGS" <<'PY' 2>/dev/null || true
import json, subprocess, sys
from pathlib import Path
p = Path(sys.argv[1])
data = json.loads(p.read_text())
for k in ("picture-uri", "picture-uri-dark", "picture-options"):
    if k in data and isinstance(data[k], str):
        subprocess.run([sys.argv[2], "set", "org.gnome.desktop.background", k, data[k]],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
p.unlink(missing_ok=True)
PY
    rm -f "$CACHE/gwe"/override-*.png 2>/dev/null || true
fi

gnome-extensions disable "$UUID" 2>/dev/null
rm -rf "$DATA/gnome-shell/extensions/$UUID"
rm -f "$HOME/.local/bin/gwe"

if [[ "${1:-}" == "--purge" ]]; then
    rm -rf "$CONFIG/gwe" \
        "$CACHE/gwe" \
        "$STATE/gwe" \
        "$DATA/gwe" \
        "$HOME/.local/opt/linux-wallpaperengine"
fi
echo "GNOME Wallpaper Engine removed."
