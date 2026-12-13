# Accessibility

GNOME Wallpaper Engine changes your desktop background. It should never get in the way of using your computer, including with assistive technology.

## What we do

- **Nothing to interact with by default.** The wallpaper window is hidden, click-through and never takes keyboard focus, so screen readers, keyboard navigation and focus order are unaffected.
- **Motion can be stopped.** By default the wallpaper pauses whenever an application is focused (`wwe config pause=focus`). `wwe stop` turns it off completely, and `wwe set` with a static image or a calm wallpaper reduces motion. Animated wallpapers can be a problem for people sensitive to motion or flashing; Wallpaper Engine content is made by third parties and is not reviewed for flashing.
- **Sound only when you ask for it.** Wallpaper audio plays only while the desktop is focused and can be muted (`wwe config silent=true`).
- **Everything works from the command line.** Every setting in the preferences window is also available through `wwe`, which works with any terminal and screen reader.
- **The window is ordinary GTK/Libadwaita.** Wallpapers and settings are labelled rows and buttons reachable with Tab and the arrow keys, and the window search finds both a wallpaper and a setting by name.

## Known limitations

- Wallpaper thumbnails in the Wallpapers tab are decorative; each row also has the wallpaper title and type as text.
- GNOME's "reduce animation" setting is not yet used to pause animated wallpapers automatically.

## Reporting barriers

If something in this project gets in your way, please [open an issue](https://github.com/Qyzom/GNOME-Wallpaper-Engine/issues/new/choose) and describe your setup (assistive technology, GNOME version) and what happened.
