# BA-MemorialLobby-FX

Interactive Blue Archive Memorial Lobby WebGL FX engine built with Vue 3, Vite, and Spine 4.2, designed for browser playback and Wallpaper Engine.

## Features

- **WebGL Bokeh & Glitter FX Layers**: Mask-based and manual particle placement with `ringCenter`, `ringFalloff`, and `edgeSoftness` controls.
- **Dev Inspector HUD**: Live tweaking overlay toggled with `[B]` (Bokeh) and `[G]` (Glitter) hotkeys in the Schale Navy theme.
- **Pause-Synced Talk**: Voice, facial animation, and subtitles stay synchronized across browser tab switches and Wallpaper Engine pause states.
- **Wallpaper Engine Integration**: Syncs user properties via `wallpaper.defaults.json` and `project.json`.

## Quick Start

```sh
npm install
npm run dev
npm run build
npm run preview
```

**Wallpaper Engine Import**: After `npm run build`, import `dist/index.html` (or the `dist/` folder) into Wallpaper Engine as a Web wallpaper.

## Config Layout

- `public/info.json` — Character resource IDs, BGM, post-process effects, camera/mask tracking, and interaction bounds.
- `public/bokeh.json` — Bokeh layer parameters and manual/mask emitters.
- `public/glitter.json` — Glitter layer parameters and manual/mask emitters.
- `public/masks/` — Phase-specific mask textures (`beforeZoom`, `duringZoom`, `afterZoom`).

## Credits & Blueprint

- **Original Blueprint / Foundation**: [Sonogami-Rinne/InteractiveBlueArchiveMemorialLobby](https://github.com/Sonogami-Rinne/InteractiveBlueArchiveMemorialLobby)
- **Click Effect (`ba-click-fx`)**: [CialloKing/ba-click-fx](https://github.com/CialloKing/ba-click-fx)
- **Asset Disclaimer**: All *Blue Archive* character assets, audio, and Spine data belong to **Nexon Games** and **Yostar**. This project is for non-commercial fan/educational use only; unpacked game assets are not redistributed as original work.
