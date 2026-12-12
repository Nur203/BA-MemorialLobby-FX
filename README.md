# ba-memoriallobby-fx

Interactive Blue Archive Memorial Lobby WebGL FX engine for Wallpaper Engine.

## Overview & Tech Stack

| Layer | Technology |
| :--- | :--- |
| Framework | Vue `3.5.13` |
| Build Tool | Vite `6.2.4` (`@vitejs/plugin-vue` `5.2.3`) |
| Spine Runtime | Spine WebGL `4.2` (`public/js/spine-webgl-4.2.js`) |
| Graphics | WebGL2 / WebGL1, Canvas2D |
| Audio | Web Audio API (BGM) + HTMLAudio (Voice) |
| Typography | `@fontsource/noto-sans` `5.3.0` |

---

## Features

- **Interactions**:
  - `pat1` / `pat2`: Headpat drag-delta bone offset with alternating `pat1`/`pat2` support and smooth decay release.
  - `look`: Click-to-look (immediately orients eye bone toward clicked cursor anchored to rest bone screen position) + seamless drag tracking + smooth release.
  - `cheek`: 1D outward pinch vector relative to `look`/parent bone (`maxPull = 55`) with damped harmonic spring bounce-back (`stiffness: 220`, `damping: 14`).
  - `talk`: Cycles `Talk_XX` (`_M` on track `1`, `_A` on track `2`), triggers Spine audio events & lip-sync, and locks touch until complete.
- **Animation System**:
  - Top-level `start` (`Start_Idle_01`), `additionalanim` (concurrent `slot > 0` overlays), and `idle` (track `0` base + optional ambient overlays with `delay` & `repeatDelay` in seconds or `[lo, hi]`).
  - `idle_r`: Automatic idle reaction (`15000ms` default or custom `delayMs: [lo, hi]`), single `main` or weighted `pool` (no-repeat-last), dynamic `idleRTrackIndex`.
  - Per-character overrides keyed by `sid` (`CHxxxx`) falling back to generic `default`.
- **Audio & Subtitles**:
  - Web Audio API looping BGM (with pointer/key autoplay unlock) + HTMLAudio voice lines; independent `bgmVolume` and `voiceVolume`.
  - 2-line typewriter visual novel subtitles (`append`, `reset`, `charSpeedMs`), synced to voice duration and pause-aware timers.
- **Visual FX**:
  - Configurable SoftMask FBO pass (`info.json` `softMask`, skipped cleanly if slots are absent).
  - 5 toggleable Unity URP post-process effects (`ChromaticAberration`, `ColorAdjustments`, `DepthOfField`, `LiftGammaGain`, `PaniniProjection`) + MSAA + intro ramp.
  - Camera-lagged 3-phase (`beforeZoom`, `duringZoom`, `afterZoom`) WebGL Bokeh & Glitter layers.
  - BA Click/Trail Canvas2D FX (`src/vendor/ba-click-fx/ba-click-fx.canvas2d.js`).
- **Tooling**:
  - Live Hitbox & Subtitle Editor (drag, resize, rotate, `localStorage` persistence, JSON bounds export).
  - Wallpaper Engine bridge (`window.wallpaperPropertyListener`: `applyUserProperties`, `applyGeneralProperties` FPS cap, & `setPaused`).
  - DEV-only inspectors (Lobby DevTools, Bokeh/Glitter mask painters, Isolate Anim).

---

## Quick Start & Scripts

```bash
npm install
npm run dev
```

| Script | Command | Purpose |
| :--- | :--- | :--- |
| `predev` | `node scripts/init-char.mjs --auto` | Auto-generates missing `info.json` / `playRule.json` / `subtitles.json` before `dev` |
| `dev` | `vite` | Start local dev server with DEV tools enabled |
| `sync:project` | `node scripts/sync-project-json.mjs` | Sync `wallpaper.defaults.json` into `project.json` & `public/project.json` |
| `validate:dist` | `node scripts/validate-dist.mjs` | Validate `dist/` HTML refs, `project.json` keys, & Spine assets (`--strict`) |
| `sync:engine` | `node scripts/sync-engine.mjs` | Sync built `dist/` engine files into local Wallpaper Engine projects |
| `build` | `node scripts/sync-project-json.mjs && vite build && node scripts/validate-dist.mjs` | Sync WE properties, build `dist/`, and validate bundle |
| `preview` | `vite preview` | Preview production `dist/` build locally |
| `inspect:skel` | `node scripts/inspect-skel.mjs` | Parse binary `.skel` and print bones, constraints, anims, & slots |
| `init-char` | `node scripts/init-char.mjs` | Generate/update character JSON configs from `.skel` & assets |

---

## Adding a New Character

### 1. Required `public/` Assets

> Note: Copyrighted character assets (`.skel`, `.atlas`, `_home*.png`, `bgm/`, `voice/`, `effects/`) are gitignored and must be supplied locally.

```text
public/
├── <SID>_home.skel
├── <SID>_home.atlas
├── <SID>_home.png                # (+ _2.png, etc. if multi-page)
├── bgm/
│   └── Track_<N>.ogg
├── voice/
│   └── <sid>_memoriallobby_<group>_<index>.ogg  # (fallback: voice/<region>/<SID>/)
├── effects/                      # Optional Unity post-process JSONs (fallback: effects/<SID>/)
│   ├── ChromaticAberration.json
│   ├── ColorAdjustments.json
│   ├── DepthOfField.json
│   ├── LiftGammaGain.json
│   └── PaniniProjection.json
└── masks/                        # Optional 160x90 phase masks (fallback: masks/<sid>/, masks/default/)
    ├── bokeh_{beforeZoom,duringZoom,afterZoom}.png
    └── glitter_{beforeZoom,duringZoom,afterZoom}.png
```

> Runtime & CLI resolve assets flat-first (`public/voice/`, `public/effects/`, `public/masks/`) with automatic backward-compatible fallback to legacy nested paths (`voice/<region>/<SID>/`, `effects/<SID>/`, `masks/<sid>/`, `masks/default/`).

### 2. CLI Workflow

```bash
# Inspect skeleton bones, slots, and animations
npm run inspect:skel -- public/<SID>_home.skel

# Preview generated configs without writing
npm run init-char -- --dry-run

# Generate/update public/info.json, public/playRule.json, & public/subtitles.json
npm run init-char

# Auto-runs init-char --auto before starting Vite dev server
npm run dev
```

**`init-char.mjs` flags**:
- `--dry-run`: Print summary without writing files.
- `--force`: Overwrite existing preserved fields (`scale`, `cameraBone`, `panBone`, `maskCameraTrack`, `*Bounds`, `additionalanim`, `idle` overlays, `idle_r`, subtitle text).
- `--auto`: Skip if `.skel` is missing or all three JSONs exist; otherwise generate only missing JSON(s) (used by `predev`).
- `[skelPath|SID]`: Target a specific `.skel` file or character ID (defaults to first `.skel` in `public/`).

### 3. Config Schemas

#### `public/info.json`
Normalized `*Bounds` format: `[halfW, halfH, offsetX, offsetY, angleRad]`.

```json
{
  "default": {
    "sid": "CH0326",
    "resourceId": "CH0326",
    "bgm": "Track_228.ogg",
    "postProcessFiles": ["./effects/ChromaticAberration.json"],
    "cameraBone": "00_Main_Camera",
    "panBone": "BG",
    "scale": 1,
    "bones": {
      "look": "Touch_Eye_Key",
      "pat1": "Touch_Point_Key",
      "talk": "Chest_Root",
      "cheek": "cheek_01"
    },
    "pat1Bounds": [0.0983, 0.0841, 0.0208, -0.0697, 0.2391],
    "talkBounds": [0.0939, 0.2511, -0.0176, 0.1726, 0.4541],
    "cheekBounds": [0.0189, 0.038, 0.0162, -0.0055, 0]
  }
}
```
Optional fields: `voice` (redirect folder), `slotOverrides`, `softMask` (`false` or `{ bgMaskSlot, chaMaskSlot, bgLightPrefix, chaLightPrefix }`), `extraScenes`.

#### `public/playRule.json`
Standard slot mapping: `_M` -> `slot: 1`, `_A` -> `slot: 2`. Character-specific overrides belong under `"<SID>"`, keeping `"default"` generic.

```json
{
  "default": {
    "start": [{ "name": "Start_Idle_01", "slot": 0, "loop": false }],
    "additionalanim": [],
    "idle": [{ "name": "Idle_01", "slot": 0, "loop": true }],
    "idle_r": { "main": [{ "name": "Idle_01_R", "slot": 3, "loop": false }] },
    "pat": {
      "main": [
        { "name": "Pat_01_M", "slot": 1, "loop": false },
        { "name": "Pat_02_M", "slot": 2, "loop": true }
      ],
      "after": [
        { "name": "PatEnd_01_M", "slot": 1, "loop": false },
        { "name": "PatEnd_01_A", "slot": 2, "loop": false }
      ]
    },
    "look": {
      "main": [{ "name": "Look_01_M", "slot": 2, "loop": false }],
      "after": [
        { "name": "LookEnd_01_M", "slot": 1, "loop": false },
        { "name": "LookEnd_01_A", "slot": 2, "loop": false }
      ]
    }
  },
  "CH0326": {
    "additionalanim": [{ "name": "leaf_01_R", "slot": 4, "loop": true }],
    "idle": [
      { "name": "Idle_01", "slot": 0, "loop": true },
      { "name": "frog_01_R", "slot": 6, "loop": true, "delay": 1, "repeatDelay": 4 }
    ],
    "cheek": {
      "main": [
        { "name": "Pinch_01", "slot": 2, "loop": false },
        { "name": "Pinch_02", "slot": 2, "loop": true }
      ],
      "after": [
        { "name": "PinchEnd_01_M", "slot": 1, "loop": false },
        { "name": "PinchEnd_01_A", "slot": 2, "loop": false }
      ]
    }
  }
}
```

#### `public/subtitles.json`

```json
{
  "default": [
    {
      "anim": "Talk_01",
      "file": "ch0326_memoriallobby_1_1.ogg",
      "subtitle": "Safe!"
    },
    {
      "anim": "Talk_01",
      "file": "ch0326_memoriallobby_1_2.ogg",
      "subtitle": "Fufu... And the kite's peace has been preserved!",
      "append": true
    }
  ]
}
```

---

## Hitbox Editor & DEV Tools

### Hotkeys

| Hotkey | Scope | Action |
| :--- | :--- | :--- |
| `Alt + H` | DEV | Toggle Hitbox & Subtitle Edit Mode (or **Hitbox Edit** pill / WE `edit_mode`; **Copy Bounds** exports `*Bounds` JSON) |
| `Alt + B` | DEV | Toggle Lobby DevTools (`DevBonePicker.vue`, opens by default in DEV or via **Lobby DevTools** pill; Bones/Slots/Anims/Subtitles tabs, Isolate Anim, **Copy info.json**, **Copy subtitles.json**) |
| `B` | DEV | Toggle `BokehLayer` debug & mask painter HUD (`Shift+Click` small layer, `Ctrl+Wheel` zoom, **Export PNG**, **Copy Mask to All Phases**, **Copy bokeh.json**) |
| `G` | DEV | Toggle `GlitterLayer` debug & mask painter HUD (**Export PNG**, **Copy Mask to All Phases**, **Copy glitter.json**) |

### Hitbox Edit Controls & Persistence
- **Move**: Drag hitbox or subtitle box.
- **Resize**: Drag corner handle or scroll mouse wheel on hitbox.
- **Rotate**: Drag top handle or `Shift + Wheel` on hitbox.
- **Persistence**: Auto-saved to `localStorage` under `ba_l2d_layout_<sid>`.
- **Export / Reset**: Click **Copy Bounds** to copy normalized `*Bounds` JSON for `public/info.json`, or **Reset** to clear saved layout.

---

## Wallpaper Engine Deployment

1. Configure default property values in `wallpaper.defaults.json` and metadata (`title`, `description`, `preview`) in `project.template.json`.
2. Build the distribution bundle:
   ```bash
   npm run build
   ```
   (`sync:project` updates `project.json` and `public/project.json`, then Vite outputs `dist/`).
3. In Wallpaper Engine, open/import `dist/index.html` (`type: "web"`).
4. Optional strict validation & multi-project engine sync:
   ```bash
   # Fail on warnings ([NAME] placeholders, missing bridge props, or missing postProcessFiles)
   npm run validate:dist -- --strict

   # Sync built engine files to local WE projects (falls back to WE_PROJECTS_DIR in env/.env.local)
   npm run sync:engine -- --target "<we_projects_dir>" --dry-run
   npm run sync:engine -- --target "<we_projects_dir>" --only "folderA,folderB" --merge-props
   ```
   - `sync:engine` flags: `--target <dir>` (or `WE_PROJECTS_DIR` in env / `.env.local`), `--dry-run`, `--only <csv>` (subfolder filter), `--merge-props` (add missing `project.template.json` properties without overwriting existing values/metadata).

### Supported `project.json` / `wallpaperPropertyListener` Properties

| Category | Property Key | Type | Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| Interaction | `debug_mode` | `bool` | `false` | Show hitbox debug overlay |
| Interaction | `edit_mode` | `bool` | `false` | Enable Hitbox & Subtitle Edit Mode |
| Interaction | `ba_click_fx` | `bool` | `true` | Enable BA click/trail Canvas2D FX (optional `ba_click_fx_click`, `ba_click_fx_trail`) |
| Audio | `bgm_volume` | `slider` (`0-100`) | `10` | Scaled to `0..1` |
| Audio | `voice_volume` | `slider` (`0-100`) | `30` | Scaled to `0..1` |
| Framing | `l2d_scale` | `slider` (`0.5-2`) | `0.8` | Character zoom scale |
| Framing | `l2d_offset_x` | `slider` (`-1000..1000`) | `0` | Horizontal offset |
| Framing | `l2d_offset_y` | `slider` (`-1000..1000`) | `50` | Vertical offset |
| Subtitles | `subtitle_show` | `bool` | `true` | Show/hide subtitles |
| Subtitles | `subtitle_size` | `slider` (`12-48`) | `30` | Font size in px |
| Subtitles | `subtitle_color` | `color` (`"r g b"`) | `"0.96 0.96 0.97"` | Normalized RGB (`0-1`) |
| Subtitles | `subtitle_pos_x` / `subtitle_pos_y` | `number` | `4.5` / `11` | Optional listener keys (`%`) |
| Ambient FX | `bokeh_show` | `bool` | `true` | Toggle bokeh layer |
| Ambient FX | `bokeh_opacity` | `slider` (`0-1`) | `1` | Bokeh layer opacity |
| Ambient FX | `glitter_show` | `bool` | `true` | Toggle glitter layer |
| Ambient FX | `glitter_opacity` | `slider` (`0-1`) | `1` | Glitter layer opacity |
| Post-Process | `pp_chromatic_aberration` | `bool` | `true` | Toggle Chromatic Aberration |
| Post-Process | `pp_color_adjustments` | `bool` | `true` | Toggle Color Adjustments |
| Post-Process | `pp_depth_of_field` | `bool` | `true` | Toggle Depth of Field |
| Post-Process | `pp_lift_gamma_gain` | `bool` | `true` | Toggle Lift Gamma Gain |
| Post-Process | `pp_panini_projection` | `bool` | `false` | Toggle Panini Projection |
| Performance | `applyGeneralProperties({ fps })` | callback | — | Global WE FPS cap (`1–240` FPS; `0`/unset = uncapped) |
| Lifecycle | `setPaused(isPaused)` | callback | — | Suspends render loop, BGM, voice, idle timers, & subtitles |

---

## Project Architecture

```text
├── public/
│   ├── js/spine-webgl-4.2.js      # Spine WebGL 4.2 runtime
│   ├── info.json                  # Character metadata, bones, bounds, softMask, effects
│   ├── playRule.json              # Generic default & per-SID animation rules
│   ├── subtitles.json             # Voice-synced subtitle entries
│   ├── bokeh.json / glitter.json  # Per-SID ambient particle configs
│   ├── project.json               # Synced Wallpaper Engine manifest
│   └── <SID>_home.*, bgm/, voice/, effects/, masks/
├── scripts/
│   ├── init-char.mjs              # Character config generator from .skel & assets
│   ├── inspect-skel.mjs           # Binary .skel inspector
│   ├── sync-engine.mjs            # Sync dist/ engine files into local WE projects
│   ├── sync-project-json.mjs      # Sync wallpaper.defaults.json -> project.json
│   └── validate-dist.mjs          # Validate dist/ HTML, project.json, & Spine assets
├── src/
│   ├── App.vue                    # Loads info.json & mounts SpineCanvas
│   ├── SpineCanvas.vue            # WebGL loop, asset loading, & subsystem wiring
│   ├── components/
│   │   ├── BokehLayer.vue         # 3-phase masked WebGL bokeh renderer
│   │   ├── BokehDebugHud.vue      # Bokeh dev HUD & mask painter
│   │   ├── GlitterLayer.vue       # 3-phase masked WebGL glitter renderer & dev HUD
│   │   └── DevBonePicker.vue      # Dev bone/slot/animation/subtitle inspector
│   ├── composables/
│   │   ├── useBaClickFx.js        # Canvas2D BA click/trail FX wrapper
│   │   ├── useDevTools.js         # Dev-only controls, hotkeys, & Isolate Anim
│   │   ├── useHitboxEditor.js     # Hitbox & subtitle editor + localStorage
│   │   ├── useSubtitles.js        # 2-line typewriter subtitle engine
│   │   └── useWallpaperBridge.js  # Wallpaper Engine property & pause bridge
│   └── js/
│       ├── main.js                # Spine runtime loader & Vue app mount
│       ├── CharacterObject.js     # Skeleton, anim state machine, slot FX, audio
│       ├── touchPhysics.js        # Hit-testing, click-to-look, pinch, spring physics
│       ├── spineUtils.js          # Shared bone/slot/physics/hitbox helpers
│       ├── softMaskRenderer.js    # Half-res FBO soft-edge stencil masking
│       ├── unityPostProcess.js    # WebGL2/1 Unity URP post-processing pipeline
│       ├── cameraMaskLag.js       # Camera/pan bone lag tracker for masks
│       ├── bokehMask.js           # 160x90 phase mask store
│       ├── bokehWebGL.js          # Batched WebGL bokeh circle renderer
│       └── effectUtils.js         # Math, color parsing, & cached XHR/image loaders
├── project.template.json          # Wallpaper Engine manifest template
├── wallpaper.defaults.json        # Default WE property values
└── package.json
```

---

## Credits & Disclaimer

- **Original Blueprint / Foundation**: [Sonogami-Rinne/InteractiveBlueArchiveMemorialLobby](https://github.com/Sonogami-Rinne/InteractiveBlueArchiveMemorialLobby)
- **Click Effect (`ba-click-fx`)**: [CialloKing/ba-click-fx](https://github.com/CialloKing/ba-click-fx)
- **Asset Disclaimer**: All *Blue Archive* character assets, audio, and Spine data belong to **Nexon Games** and **Yostar**. This project is for non-commercial fan/educational use only; unpacked game assets are not redistributed as original work.
