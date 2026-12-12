import { clamp } from "../js/effectUtils.js";

const parseWeColor = (weColorStr, defaultColor) => {
  if (!weColorStr || typeof weColorStr !== "string") return defaultColor;
  const parts = weColorStr.trim().split(/\s+/).map(Number);
  if (parts.length >= 3 && parts.every((n) => !Number.isNaN(n))) {
    const [r, g, b] = parts.map((v) => Math.round(clamp(v, 0, 1) * 255));
    return `rgb(${r}, ${g}, ${b})`;
  }
  return weColorStr;
};

const earlyQueue = [];
const earlyListener = {
  applyUserProperties: (properties) => earlyQueue.push(["applyUserProperties", properties]),
  applyGeneralProperties: (properties) => earlyQueue.push(["applyGeneralProperties", properties]),
  setPaused: (isPaused) => earlyQueue.push(["setPaused", isPaused]),
};
if (typeof window !== "undefined" && !window.wallpaperPropertyListener) {
  window.wallpaperPropertyListener = earlyListener;
}

export function useWallpaperBridge(deps) {
  const {
    userConfig,
    DEFAULT_USER_CONFIG,
    defaultSubtitlePos,
    getActiveCharacter,
    ensureBaClickFx,
    syncPostProcessToggles,
    applyEditModeState,
    setWpPaused,
    syncPauseState,
    setTargetFps,
  } = deps;

  const wpListener = {
    applyUserProperties: function (properties) {
      if (properties.ba_click_fx?.value !== undefined) {
        userConfig.baClickFx = Boolean(properties.ba_click_fx.value);
        ensureBaClickFx();
      }
      if (properties.ba_click_fx_click?.value !== undefined)
        userConfig.baClickFxClick = Boolean(properties.ba_click_fx_click.value);
      if (properties.ba_click_fx_trail?.value !== undefined)
        userConfig.baClickFxTrail = Boolean(properties.ba_click_fx_trail.value);
      if (properties.edit_mode?.value !== undefined) {
        applyEditModeState(properties.edit_mode.value);
      }
      if (properties.debug_mode?.value !== undefined) {
        userConfig.debugShowDragArea = properties.debug_mode.value;
      }
      if (properties.bgm_volume?.value !== undefined) {
        userConfig.bgmVolume = properties.bgm_volume.value / 100;
      }
      if (properties.voice_volume?.value !== undefined) {
        userConfig.voiceVolume = properties.voice_volume.value / 100;
      }
      if (properties.l2d_scale?.value !== undefined) {
        userConfig.l2dScale = properties.l2d_scale.value;
      }
      if (properties.l2d_offset_x?.value !== undefined) {
        userConfig.l2dOffsetX = properties.l2d_offset_x.value;
      }
      if (properties.l2d_offset_y?.value !== undefined) {
        userConfig.l2dOffsetY = properties.l2d_offset_y.value;
      }
      if (properties.subtitle_show?.value !== undefined) {
        userConfig.subtitleShow = properties.subtitle_show.value;
      }
      if (properties.subtitle_size?.value !== undefined) {
        userConfig.subtitleSize = properties.subtitle_size.value;
      }
      if (properties.subtitle_pos_x?.value !== undefined) {
        const posX = properties.subtitle_pos_x.value;
        defaultSubtitlePos.posX = posX;
        userConfig.subtitlePosX = posX;
      }
      if (properties.subtitle_pos_y?.value !== undefined) {
        const posY = properties.subtitle_pos_y.value;
        defaultSubtitlePos.posY = posY;
        userConfig.subtitlePosY = posY;
      }
      if (properties.subtitle_color?.value !== undefined) {
        userConfig.subtitleColor = parseWeColor(
          properties.subtitle_color.value,
          DEFAULT_USER_CONFIG.subtitleColor,
        );
      }
      if (properties.bokeh_show?.value !== undefined) {
        userConfig.bokehShow = properties.bokeh_show.value;
      }
      if (properties.bokeh_opacity?.value !== undefined) {
        const val = Number(properties.bokeh_opacity.value);
        if (!Number.isNaN(val)) {
          userConfig.bokehOpacity = val;
          userConfig.bokeh_opacity = val;
        }
      }
      if (properties.glitter_show?.value !== undefined) {
        userConfig.glitterShow = properties.glitter_show.value;
      }
      if (properties.glitter_opacity?.value !== undefined) {
        userConfig.glitterOpacity = properties.glitter_opacity.value;
      }
      const ppPropMap = {
        pp_chromatic_aberration: "ppChromaticAberration",
        pp_color_adjustments: "ppColorAdjustments",
        pp_depth_of_field: "ppDepthOfField",
        pp_lift_gamma_gain: "ppLiftGammaGain",
        pp_panini_projection: "ppPaniniProjection",
      };
      let ppChanged = false;
      for (const [propKey, cfgKey] of Object.entries(ppPropMap)) {
        if (properties[propKey]?.value !== undefined) {
          userConfig[cfgKey] = Boolean(properties[propKey].value);
          ppChanged = true;
        }
      }
      if (ppChanged) syncPostProcessToggles();
      const activeCharacter = getActiveCharacter();
      if (activeCharacter) {
        activeCharacter.updateTransformAndBounds({ preserveSubtitle: true });
        activeCharacter.updateAudioVolumes();
      }
    },
    applyGeneralProperties: function (properties) {
      if (!properties || !("fps" in properties)) return;
      const rawVal =
        properties.fps && typeof properties.fps === "object"
          ? properties.fps.value
          : properties.fps;
      const rawFps = Number(rawVal);
      setTargetFps?.(
        Number.isFinite(rawFps) && rawFps > 0 ? clamp(Math.round(rawFps), 1, 240) : 0,
      );
    },
    setPaused: function (isPaused) {
      setWpPaused(Boolean(isPaused));
      syncPauseState();
    },
  };

  const attachWallpaperBridge = () => {
    window.wallpaperPropertyListener = wpListener;
    if (earlyQueue.length > 0) {
      for (const [method, arg] of earlyQueue.splice(0, earlyQueue.length)) {
        wpListener[method]?.(arg);
      }
    }
  };

  const detachWallpaperBridge = () => {
    if (window.wallpaperPropertyListener === wpListener) {
      delete window.wallpaperPropertyListener;
    }
  };

  return {
    attachWallpaperBridge,
    detachWallpaperBridge,
  };
}
