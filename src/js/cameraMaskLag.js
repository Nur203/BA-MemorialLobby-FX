import { clamp } from "./effectUtils.js";
import { findBoneCaseInsensitive } from "./spineUtils.js";

const EMPTY_OBJ = Object.freeze({});
const reusableMaskPhaseRule = {
  pan: true,
  zoom: true,
  absoluteZoom: false,
  zoomMultiplier: 1.0,
};

const DEFAULT_MASK_PHASE_RULES = {
  beforeZoom: {
    pan: true,
    zoom: true,
    absoluteZoom: false,
    zoomMultiplier: 1.0,
  },
  duringZoom: {
    pan: true,
    zoom: true,
    absoluteZoom: false,
    zoomMultiplier: 1.0,
  },
  afterZoom: {
    pan: true,
    zoom: false,
    absoluteZoom: false,
    zoomMultiplier: 1.0,
  },
};

const resolveCameraBone = (skeleton, charInfo = {}) => {
  if (!skeleton) return null;

  const explicitName = charInfo?.cameraBone || charInfo?.bones?.camera;
  const explicitBone = findBoneCaseInsensitive(skeleton, explicitName);
  if (explicitBone) return explicitBone;

  const camBoneData = skeleton.data.bones.find((b) => /camera/i.test(b.name));
  return camBoneData ? skeleton.findBone(camBoneData.name) : null;
};

const resolvePanBone = (skeleton, camBone, charInfo = {}) => {
  if (!skeleton) return camBone || null;

  const explicitPan = charInfo?.panBone || charInfo?.bones?.pan;
  const explicitBone = findBoneCaseInsensitive(skeleton, explicitPan);
  if (explicitBone) return explicitBone;

  for (const name of ["01_All_Layer", "All_Layer"]) {
    const found = skeleton.findBone(name);
    if (found) return found;
  }
  if (camBone) return camBone;
  return (
    skeleton.bones?.find((b) => /all_layer|camera/i.test(b.data.name)) || null
  );
};

const resolveMaskPhaseRule = (trackCfg = EMPTY_OBJ, phaseName = "beforeZoom") => {
  const defaults =
    DEFAULT_MASK_PHASE_RULES[phaseName] || DEFAULT_MASK_PHASE_RULES.beforeZoom;
  const raw = trackCfg?.[phaseName];

  if (typeof raw === "boolean") {
    reusableMaskPhaseRule.pan = raw;
    reusableMaskPhaseRule.zoom = raw;
    reusableMaskPhaseRule.absoluteZoom = false;
    reusableMaskPhaseRule.zoomMultiplier = 1.0;
    return reusableMaskPhaseRule;
  }

  if (raw && typeof raw === "object") {
    const mult = Number(raw.zoomMultiplier);
    reusableMaskPhaseRule.pan = raw.pan ?? defaults.pan;
    reusableMaskPhaseRule.zoom = raw.zoom ?? defaults.zoom;
    reusableMaskPhaseRule.absoluteZoom = Boolean(
      raw.absoluteZoom ?? defaults.absoluteZoom,
    );
    reusableMaskPhaseRule.zoomMultiplier = Number.isFinite(mult)
      ? mult
      : defaults.zoomMultiplier;
    return reusableMaskPhaseRule;
  }

  if (
    phaseName === "duringZoom" &&
    typeof trackCfg?.disableDuringZoom === "boolean"
  ) {
    const enabled = !trackCfg.disableDuringZoom;
    reusableMaskPhaseRule.pan = enabled;
    reusableMaskPhaseRule.zoom = enabled;
    reusableMaskPhaseRule.absoluteZoom = false;
    reusableMaskPhaseRule.zoomMultiplier = 1.0;
    return reusableMaskPhaseRule;
  }

  reusableMaskPhaseRule.pan = defaults.pan;
  reusableMaskPhaseRule.zoom = defaults.zoom;
  reusableMaskPhaseRule.absoluteZoom = defaults.absoluteZoom;
  reusableMaskPhaseRule.zoomMultiplier = defaults.zoomMultiplier;
  return reusableMaskPhaseRule;
};

export function createCameraMaskLag(getDeps) {
  const cameraMaskTracker = {
    initialized: false,
    skeletonRef: null,
    camBone: null,
    panBone: null,
    cameraBoneName: "",
    panBoneName: "",
    anchorPanX: 0,
    anchorPanY: 0,
    anchorScaleX: 1,
    anchorScaleY: 1,
    prevPanX: 0,
    prevPanY: 0,
    prevScaleX: 1,
    prevScaleY: 1,
    cutSettleFrames: 0,
  };

  const reset = () => {
    cameraMaskTracker.initialized = false;
    cameraMaskTracker.skeletonRef = null;
    cameraMaskTracker.camBone = null;
    cameraMaskTracker.panBone = null;
    cameraMaskTracker.cameraBoneName = "";
    cameraMaskTracker.panBoneName = "";
    cameraMaskTracker.anchorPanX = 0;
    cameraMaskTracker.anchorPanY = 0;
    cameraMaskTracker.anchorScaleX = 1;
    cameraMaskTracker.anchorScaleY = 1;
    cameraMaskTracker.prevPanX = 0;
    cameraMaskTracker.prevPanY = 0;
    cameraMaskTracker.prevScaleX = 1;
    cameraMaskTracker.prevScaleY = 1;
    cameraMaskTracker.cutSettleFrames = 0;
    getDeps().setMaskLagOffset(0, 0, 1);
  };

  const update = (delta, charInfo = EMPTY_OBJ) => {
    const deps = getDeps();
    const activeCharacter = deps.getActiveCharacter();
    const spineObj = activeCharacter?.spineStudent;
    if (!spineObj?.skeleton) return;

    if (cameraMaskTracker.skeletonRef !== spineObj.skeleton) {
      cameraMaskTracker.skeletonRef = spineObj.skeleton;
      cameraMaskTracker.camBone = resolveCameraBone(spineObj.skeleton, charInfo);
      cameraMaskTracker.panBone = resolvePanBone(
        spineObj.skeleton,
        cameraMaskTracker.camBone,
        charInfo,
      );
    }
    const camBone = cameraMaskTracker.camBone;
    const panBone = cameraMaskTracker.panBone;
    if (!panBone) {
      deps.setMaskLagOffset(0, 0, 1);
      return;
    }

    const scaleBone = camBone || panBone;
    const cameraBoneName = scaleBone.data.name;
    const px = panBone.worldX;
    const py = panBone.worldY;
    const sx = Math.hypot(scaleBone.a, scaleBone.c) || 1;
    const sy = Math.hypot(scaleBone.b, scaleBone.d) || 1;
    if (!Number.isFinite(px) || !Number.isFinite(py)) return;

    if (
      !cameraMaskTracker.initialized ||
      cameraMaskTracker.cameraBoneName !== cameraBoneName ||
      cameraMaskTracker.panBoneName !== panBone.data.name
    ) {
      cameraMaskTracker.cameraBoneName = cameraBoneName;
      cameraMaskTracker.panBoneName = panBone.data.name;
      cameraMaskTracker.anchorPanX = px;
      cameraMaskTracker.anchorPanY = py;
      cameraMaskTracker.anchorScaleX = sx;
      cameraMaskTracker.anchorScaleY = sy;
      cameraMaskTracker.prevPanX = px;
      cameraMaskTracker.prevPanY = py;
      cameraMaskTracker.prevScaleX = sx;
      cameraMaskTracker.prevScaleY = sy;
      cameraMaskTracker.cutSettleFrames = 2;
      deps.setMaskLagOffset(0, 0, 1);
      cameraMaskTracker.initialized = true;
      return;
    }

    const trackCfg = charInfo?.maskCameraTrack || EMPTY_OBJ;
    if (activeCharacter?.hasStartedIdle && trackCfg.resetOnIdle === true) {
      deps.setMaskLagOffset(0, 0, 1);
      return;
    }

    const timelineCfg =
      deps.getBokehTimeline?.() || charInfo?.bokehTimeline || EMPTY_OBJ;
    const zoomStart = Number(timelineCfg.zoomStart ?? 4.5);
    const zoomEnd = Number(timelineCfg.zoomEnd ?? 15.5);
    const elapsed = deps.getBokehElapsedTime?.() ?? 0;

    const track0Name = activeCharacter?.hasStartedIdle
      ? ""
      : spineObj.state?.getCurrent(0)?.animation?.name || "";
    const isIdleAnim =
      Boolean(activeCharacter?.hasStartedIdle) ||
      (track0Name.includes("Idle") && !track0Name.includes("Start"));

    const phaseName =
      isIdleAnim || elapsed >= zoomEnd
        ? "afterZoom"
        : elapsed >= zoomStart
          ? "duringZoom"
          : "beforeZoom";

    const phaseRule = resolveMaskPhaseRule(trackCfg, phaseName);

    if (
      (!phaseRule.pan && !phaseRule.zoom) ||
      (isIdleAnim && trackCfg.resetOnIdle === true)
    ) {
      cameraMaskTracker.anchorPanX = px;
      cameraMaskTracker.anchorPanY = py;
      cameraMaskTracker.anchorScaleX = sx;
      cameraMaskTracker.anchorScaleY = sy;
      cameraMaskTracker.prevPanX = px;
      cameraMaskTracker.prevPanY = py;
      cameraMaskTracker.prevScaleX = sx;
      cameraMaskTracker.prevScaleY = sy;
      cameraMaskTracker.cutSettleFrames = 0;
      deps.setMaskLagOffset(0, 0, 1);
      return;
    }

    const skelData = spineObj.skeleton.data;
    const isCompactHeader =
      skelData.width > 100 &&
      skelData.height > 100 &&
      skelData.width <= 2560 &&
      skelData.height <= 1600;
    const baseWidth = isCompactHeader ? skelData.width : 2560;
    const baseHeight = isCompactHeader ? skelData.height : 1600;
    const customScale = deps.getL2dScale();

    const canvas = deps.getCanvas();
    const { width: viewportW, height: viewportH } = deps.getViewportSize();
    const renderScale = deps.getRenderScale();
    const canvasW = canvas ? canvas.width : viewportW * renderScale;
    const canvasH = canvas ? canvas.height : viewportH * renderScale;
    if (canvasW <= 0 || canvasH <= 0) return;

    let orthoWidth = baseWidth / customScale;
    let orthoHeight = baseHeight / customScale;
    const wr = canvasW / baseWidth;
    const hr = canvasH / baseHeight;
    if (wr < hr) {
      orthoWidth = orthoHeight * (canvasW / canvasH);
    } else if (wr > hr) {
      orthoHeight = orthoWidth * (canvasH / canvasW);
    }

    const panJump = Math.hypot(
      px - cameraMaskTracker.prevPanX,
      py - cameraMaskTracker.prevPanY,
    );
    const scaleJump = Math.max(
      Math.abs(sx - cameraMaskTracker.prevScaleX),
      Math.abs(sy - cameraMaskTracker.prevScaleY),
    );

    const panCutThreshold = Number(charInfo?.cameraCutThreshold?.position ?? 90);
    const scaleCutThreshold = Number(charInfo?.cameraCutThreshold?.scale ?? 0.12);

    const isCut = panJump >= panCutThreshold || scaleJump >= scaleCutThreshold;

    if (isCut) {
      cameraMaskTracker.anchorPanX = px;
      cameraMaskTracker.anchorPanY = py;
      cameraMaskTracker.anchorScaleX = sx;
      cameraMaskTracker.anchorScaleY = sy;
      cameraMaskTracker.cutSettleFrames = 2;
      deps.setMaskLagOffset(0, 0, 1);
    } else if (cameraMaskTracker.cutSettleFrames > 0) {
      cameraMaskTracker.anchorPanX = px;
      cameraMaskTracker.anchorPanY = py;
      cameraMaskTracker.anchorScaleX = sx;
      cameraMaskTracker.anchorScaleY = sy;
      cameraMaskTracker.cutSettleFrames -= 1;
      deps.setMaskLagOffset(0, 0, 1);
    } else {
      let nextX = 0;
      let nextY = 0;
      let nextScale = 1;

      if (phaseRule.pan) {
        nextX = (px - cameraMaskTracker.anchorPanX) / Math.max(1, orthoWidth);
        nextY = -(py - cameraMaskTracker.anchorPanY) / Math.max(1, orthoHeight);
      } else {
        cameraMaskTracker.anchorPanX = px;
        cameraMaskTracker.anchorPanY = py;
      }

      if (phaseRule.zoom) {
        let baseZoom = 1;
        if (phaseRule.absoluteZoom) {
          baseZoom = (sx + sy) * 0.5;
        } else {
          const worldScaleX = sx / Math.max(0.01, cameraMaskTracker.anchorScaleX);
          const worldScaleY = sy / Math.max(0.01, cameraMaskTracker.anchorScaleY);
          baseZoom = (worldScaleX + worldScaleY) * 0.5;
        }
        const scaledZoom = 1 + (baseZoom - 1) * phaseRule.zoomMultiplier;
        nextScale = clamp(scaledZoom, 0.4, 3.5);
      } else {
        cameraMaskTracker.anchorScaleX = sx;
        cameraMaskTracker.anchorScaleY = sy;
      }

      deps.setMaskLagOffset(nextX, nextY, nextScale);
    }

    cameraMaskTracker.prevPanX = px;
    cameraMaskTracker.prevPanY = py;
    cameraMaskTracker.prevScaleX = sx;
    cameraMaskTracker.prevScaleY = sy;
  };

  return {
    update,
    reset,
    getState: () => cameraMaskTracker,
  };
}
