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

## Directory Structure (`public/`)

```text
public/
├── <resourceId>_home.skel
├── <resourceId>_home.atlas
├── <resourceId>_home*.png
├── <extraScene>.skel / .atlas / .png   # Optional; stem matches info.json extraScenes key
├── bgm/
│   └── <file>                          # Exact match to info.json bgm
├── voice/
│   └── jp/
│       └── <resourceId>/               # Or info.json `voice` redirect folder
│           └── <lowercase>.ogg         # MUST be lowercase .ogg
├── effects/
│   └── <resourceId>/*.json             # Optional post-process configs
├── masks/
│   └── <key>/*.png                     # Optional beforeZoom / duringZoom / afterZoom masks
├── info.json
├── playRule.json
├── subtitles.json
├── bokeh.json
└── glitter.json
```

## Asset Placement Rules

| Asset Type | Target Path | Rules |
| :--- | :--- | :--- |
| **Spine (Main)** | `public/<resourceId>_home.{skel,atlas,png}` (`*_2.png`, etc.) | Get BA assets and place directly in `public/`; stem must match `<resourceId>_home`. |
| **Spine (Extra Scene)** | `public/<extraScene>.{skel,atlas,png}` | Optional; filename stem must match the key in `info.json` `extraScenes`. |
| **BGM** | `public/bgm/<file>` | Exact filename match to `info.json` `bgm`. |
| **Voice** | `public/voice/jp/<resourceId>/<lowercase>.ogg` (or `info.json` `voice` redirect folder) | Filenames **MUST** be lowercase `.ogg`. |
| **Masks & Effects** | `public/masks/<key>/*.png`, `public/effects/<resourceId>/*.json` | Referenced by `bokeh.json`, `glitter.json`, and `info.json` `postProcessFiles`. |

## Config Reference

- **`public/info.json`**:
  - Core fields: `sid`, `resourceId`, `voice` (optional voice folder redirect), `bgm`, `scale`, `extraScenes` (`{ "<scene>": { "zIndex": 0 } }`), `cameraBone` / `panBone`, `maskCameraTrack`.
  - `bones`: `pat1`, `pat2`, `look`, `talk`, `cheek`, `camera`, `pan` (hitbox keys accept a bone name string or `{ "hitbox": "...", "control": "..." }`).
  - `*Bounds`: `pat1Bounds`, `pat2Bounds`, `talkBounds`, `cheekBounds` (`[w, h, offsetX, offsetY, angle]`).
  - `postProcessFiles`: array of effect JSON paths under `./effects/`.
  - `slotOverrides`: per-slot visibility/attachment overrides.
  - `redirect`: `bone`, `audioPath`, `audioName` remapping tables.
- **`public/playRule.json`**:
  - Rules per character key: `home`, `pat` / `pat1`, `pat2`, `look`, `cheek` (legacy `chin`), `idle_r`.
  - **MUST** append `{ "name": "None", "slot": <n> }` after `loop: false` entries in `after` so the Spine track clears cleanly.
  - Set `"pat2": null` when a character only has a single pat variation.
- **`public/subtitles.json`**:
  - Array per character key: `{ "anim", "file", "subtitle", "append?" }` (`append: true` continues on the previous line).
- **`public/bokeh.json`**:
  - `seed`, `ringCenter`, `ringFalloff`, `color`, `timeline` (`zoomStart`, `zoomEnd`), `masks` (`beforeZoom`, `duringZoom`, `afterZoom`), `layers` (`large`, `small`), `manualPositions`.
- **`public/glitter.json`**:
  - `seed`, `timeline` (`zoomStart`, `zoomEnd`), `masks`, `layers` (`beforeZoom`, `duringZoom`, `afterZoom`: `enabled`, `count`, `minSize`, `maxSize`, `opacity`, `speed`, `twinkleSpeed`).

## Workflow (Add Character & Build)

1. Get BA assets and place them in `public/` (Spine in `public/`, BGM in `public/bgm/`, lowercase `.ogg` voice files in `public/voice/jp/<resourceId>/`).
2. Register entries in `public/info.json`, `public/playRule.json`, `public/subtitles.json`, `public/bokeh.json`, and `public/glitter.json`.
3. Run `npm run dev` to preview locally.
4. Enable **Edit Mode** to drag, resize, and rotate hitboxes and position subtitles, then click **`Copy info.json`** and paste the updated bounds into `public/info.json`.
5. Run `npm run build` and load `dist/index.html` into Wallpaper Engine as a Web wallpaper.

## Credits & Blueprint

- **Original Blueprint / Foundation**: [Sonogami-Rinne/InteractiveBlueArchiveMemorialLobby](https://github.com/Sonogami-Rinne/InteractiveBlueArchiveMemorialLobby)
- **Click Effect (`ba-click-fx`)**: [CialloKing/ba-click-fx](https://github.com/CialloKing/ba-click-fx)
- **Asset Disclaimer**: All *Blue Archive* character assets, audio, and Spine data belong to **Nexon Games** and **Yostar**. This project is for non-commercial fan/educational use only; unpacked game assets are not redistributed as original work.
