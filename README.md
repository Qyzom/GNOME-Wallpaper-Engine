# GNOME Wallpaper Engine (GWE)

Небольшой форк **wayland-wallpaperengine** преимущественно для личного использования: точечные фиксы, адаптация под свой сетап и периодические мерджи с оригинальным репозиторием.

## Быстрый старт

```bash
git clone https://github.com/Qyzom/GNOME-Wallpaper-Engine.git
cd GNOME-Wallpaper-Engine
./install.sh
```

После установки перезайдите в сессию GNOME (Wayland) и выберите обои в настройках расширения **GNOME Wallpaper Engine** (или через CLI `gwe set <id>`).

## Управление

```bash
gwe list                  # список обоев
gwe set <id|path>         # установить обои
gwe random --type scene   # случайные обои
gwe config fps=30         # изменить настройки
gwe status | restart      # управление сервисом
gwe doctor                # диагностика
```

Удаление: `./uninstall.sh` (или через кнопку в настройках расширения).

## Roadmap

- [ ] Переписать Python-бэкенд (`bin/gwe`) на Rust
- [ ] Оптимизировать движок рендеринга и потребление ресурсов
- [ ] Добавить новые настройки и параметры отображения
- [ ] Упростить и разбить монолитные части расширения

## Лицензия

[GPL-3.0](LICENSE)
