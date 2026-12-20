# GNOME Wallpaper Engine (GWE)

Live wallpapers and Steam Wallpaper Engine items (`scene`, `web`, `video`) on GNOME (Wayland) and wlroots/KWin compositors, powered by `linux-wallpaperengine` and `mpv`.

## Quick Start

```bash
git clone https://github.com/Qyzom/GNOME-Wallpaper-Engine.git
cd GNOME-Wallpaper-Engine
./install.sh
```

Or install directly with a single command:

```bash
curl -fsSL https://raw.githubusercontent.com/Qyzom/GNOME-Wallpaper-Engine/main/install.sh | bash
```

After installation, log out and back into your GNOME (Wayland) session, then pick a wallpaper in the **GNOME Wallpaper Engine** extension preferences or via the CLI (`gwe set <id>`).

## Usage

```bash
gwe list                  # list downloaded Steam Workshop wallpapers
gwe set <id|path>         # apply a wallpaper (workshop ID, folder, or video file)
gwe random --type scene   # switch to a random wallpaper
gwe config fps=30         # update configuration
gwe properties            # list properties of the current wallpaper
gwe status | restart      # manage gwe.service
gwe doctor                # run environment diagnostics
```

## Uninstall

Run `./uninstall.sh` (add `--purge` to also remove configuration, cache, and the built engine), or use the **Uninstall** button in the extension preferences.

## License

[GPL-3.0](LICENSE)
