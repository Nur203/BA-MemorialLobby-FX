<script setup>
import { ref, reactive, watch, onMounted, onUnmounted } from "vue";
import { clamp, loadImageCached, parseColorRgb } from "../js/effectUtils.js";
import { createWebGLBokehRenderer } from "../js/bokehWebGL.js";
import {
  MASK_W,
  MASK_H,
  PHASES,
  createBokehMaskStore,
} from "../js/bokehMask.js";
import { saveDevFile, onDevJsonUpdate } from "../composables/useDevTools.js";
import BokehDebugHud from "./BokehDebugHud.vue";

const props = defineProps({
  elapsedTime: { type: Number, default: 0 },
  characterSid: { type: [String, Number], default: "default" },
  characterInfo: { type: Object, default: () => ({}) },
  effectConfig: { type: Object, default: () => ({}) },
  userConfig: { type: Object, default: () => ({}) },
  fadeOutAmount: { type: Number, default: 0 },
  maskOffset: { type: Object, default: () => ({ x: 0, y: 0, scale: 1 }) },
  debugMode: { type: Boolean, default: false },
  paused: { type: Boolean, default: false },
});

const emit = defineEmits(["update:debugScale"]);

const IS_DEV = import.meta.env.DEV;

const BOKEH_LAYER_CONFIG = {
  seed: 2026,
  crossLayerMinDist: 0.75,
  timeline: {
    zoomStart: 4.5,
    zoomEnd: 15.5,
  },

  large: {
    enabled: true,
    minDepth: 0.25,
    maxDepth: 0.55,
    beforeZoom: {
      count: 10,
      minRadius: 120,
      maxRadius: 180,
      minSpacingRatio: 0.75,
      shape: "gradient",
      opacity: 1,
      edgeSoftness: 1,
      randomness: 1.0,
      duration: 6.5,
      corners: [0, 1, 2, 3],
    },
    duringZoom: {
      count: 12,
      minRadius: 120,
      maxRadius: 180,
      minSpacingRatio: 0.55,
      shape: "gradient",
      opacity: 1,
      edgeSoftness: 1,
      randomness: 0.5,
      duration: 10.0,
      corners: [0, 1, 2, 3],
    },
    afterZoom: {
      count: 4,
      minRadius: 120,
      maxRadius: 180,
      minSpacingRatio: 0.45,
      shape: "gradient",
      opacity: 1,
      edgeSoftness: 1,
      randomness: 0.5,
      duration: 7.0,
      corners: [0, 1, 2, 3],
    },
  },

  small: {
    enabled: true,
    minDepth: 0.6,
    maxDepth: 0.95,
    beforeZoom: {
      count: 8,
      minRadius: 120,
      maxRadius: 180,
      minSpacingRatio: 0.85,
      shape: "gradient",
      opacity: 1,
      edgeSoftness: 1,
      randomness: 1.0,
      duration: 5.0,
      corners: [0, 1, 2, 3],
    },
    duringZoom: {
      count: 8,
      minRadius: 120,
      maxRadius: 180,
      minSpacingRatio: 0.65,
      shape: "gradient",
      opacity: 1,
      edgeSoftness: 1,
      randomness: 1.0,
      duration: 4.5,
      corners: [0, 1, 2, 3],
    },
    afterZoom: {
      count: 8,
      minRadius: 120,
      maxRadius: 180,
      minSpacingRatio: 0.55,
      shape: "gradient",
      opacity: 1,
      edgeSoftness: 1,
      randomness: 0.8,
      duration: 5.5,
      corners: [0, 1, 2, 3],
    },
  },
};

const DEFAULT_MANUAL_PHASE = "duringZoom";
const DEFAULT_CROSS_LAYER_MIN_DIST = 0.75;
const MANUAL_STORAGE_PREFIX = "ba_bokeh_manual_v1_";

const bokehCanvasRef = ref(null);
const debugCanvasRef = ref(null);

const debugState = reactive({
  open: IS_DEV ? props.debugMode : false,
  viewScale: 1.0,
  activeMaskPhase: "beforeZoom",
  brushMode: "paint",
  brushSize: 14,
  seed: BOKEH_LAYER_CONFIG.seed,
  phaseLock: "auto",
  manualTime: 0,
  freezeParticles: false,
  showMaskOverlay: true,
  showClearanceRings: true,
  statusMsg: "",
  manualMode: null,
  manualPoints: [],
  crossLayerMinDist: BOKEH_LAYER_CONFIG.crossLayerMinDist,
  phaseSpacing: {
    large: { beforeZoom: null, duringZoom: null, afterZoom: null },
    small: { beforeZoom: null, duringZoom: null, afterZoom: null },
  },
  phaseShape: {
    large: { beforeZoom: null, duringZoom: null, afterZoom: null },
    small: { beforeZoom: null, duringZoom: null, afterZoom: null },
  },
  sizeScale: {
    large: { beforeZoom: 1, duringZoom: 1, afterZoom: 1 },
    small: { beforeZoom: 1, duringZoom: 1, afterZoom: 1 },
  },
  opacityScale: {
    large: { beforeZoom: 1, duringZoom: 1, afterZoom: 1 },
    small: { beforeZoom: 1, duringZoom: 1, afterZoom: 1 },
  },
});

const validPointCounts = reactive({
  beforeZoom: 0,
  duringZoom: 0,
  afterZoom: 0,
});

const pointerCursor = reactive({
  visible: false,
  x: 0,
  y: 0,
  isDrawing: false,
  activeMode: "paint",
});

const maskStore = createBokehMaskStore({
  isDev: IS_DEV,
  loadImageCached,
  clamp,
});

const syncValidPointCounts = () => {
  for (const phase of PHASES) {
    validPointCounts[phase] = maskStore.validMaskPoints[phase].length;
  }
};

let gl = null;
let bokehRenderer = null;
let isContextLost = false;
let debugCtx = null;
let wasClearedWhenDisabled = false;
let lastTime = 0;
let renderScale = 1;
let viewW = window.innerWidth;
let viewH = window.innerHeight;
const getRefScale = () => clamp(Math.min(viewW / 1920, viewH / 1080), 0.5, 2.0);

const bokehPools = {
  large: { beforeZoom: [], duringZoom: [], afterZoom: [] },
  small: { beforeZoom: [], duringZoom: [], afterZoom: [] },
};

const manualPointsByLayerPhase = {
  large: { beforeZoom: [], duringZoom: [], afterZoom: [] },
  small: { beforeZoom: [], duringZoom: [], afterZoom: [] },
};

const bokehWeights = {
  beforeZoom: 1,
  duringZoom: 0,
  afterZoom: 0,
};

const normalizeShape = (val) => (val === "gradient" ? "gradient" : "solid");

const getUserBokehOpacity = (fallback = 1.0) => {
  const raw =
    props.userConfig?.bokehOpacity ??
    props.userConfig?.bokeh_opacity ??
    fallback;
  const num = Number(raw);
  return Number.isNaN(num) ? fallback : num;
};

let statusTimer = null;
const flashStatus = (msg) => {
  if (!IS_DEV) return;
  clearTimeout(statusTimer);
  debugState.statusMsg = msg;
  statusTimer = setTimeout(() => {
    debugState.statusMsg = "";
  }, 2400);
};

// ============================================================================
// DEBUG ZOOM OUT & HUD TOGGLE (EKSKLUSIF DEV MODE)
// ============================================================================
const setDebugViewScale = (val) => {
  if (!IS_DEV) {
    debugState.viewScale = 1.0;
    return;
  }
  debugState.viewScale = clamp(Number(val) || 1, 0.35, 1.0);
  emit("update:debugScale", debugState.viewScale);
};

const toggleDebugOpen = (nextState) => {
  if (!IS_DEV) {
    debugState.open = false;
    debugState.viewScale = 1.0;
    return;
  }
  debugState.open = Boolean(nextState);
  if (!debugState.open) {
    debugState.manualMode = null;
    setDebugViewScale(1.0);
  }
};

// ============================================================================
// SISTEM SPAWN MASK (.PNG STATIS + KUAS DEV & EXPORT PNG)
// ============================================================================
const getProjectedBokehCircle = (normX, normY, radius, depth, phaseKey, out) => {
  const baseScale = 0.8;
  const userZoom = (props.userConfig?.l2dScale || baseScale) / baseScale;
  const phaseZoomBoost =
    phaseKey === "afterZoom" ? 0.25 : phaseKey === "duringZoom" ? 0.15 : 0;
  const zoomDelta = clamp(userZoom + phaseZoomBoost, 0.65, 3.5) - 1.0;

  const zoomScale = clamp(1.0 + zoomDelta * (1.1 - depth) * 0.85, 0.85, 2.6);
  const posSpread = 1.0 + zoomDelta * (1.05 - depth) * 0.25;
  const fx = clamp(0.5 + (normX - 0.5) * posSpread, 0.002, 0.998);
  const fy = clamp(0.5 + (normY - 0.5) * posSpread, 0.002, 0.998);
  const r = radius * zoomScale;

  if (out) {
    out.fx = fx;
    out.fy = fy;
    out.r = r;
    return out;
  }
  return { fx, fy, r };
};

const isMaskCheckCenterOnly = () => {
  return (
    (props.effectConfig?.spawnConfig ?? props.characterInfo?.bokehSpawnConfig)
      ?.maskCheckCenterOnly ?? true
  );
};

const findBestFittingRadiusAtPoint = (
  phaseKey,
  normX,
  normY,
  targetRadius,
  minAllowedRadius,
  depth,
  screenW,
  screenH,
) => {
  if (isMaskCheckCenterOnly()) {
    return maskStore.isSamplePointAllowedByMask(phaseKey, normX, normY)
      ? targetRadius
      : 0;
  }

  const projFull = getProjectedBokehCircle(
    normX,
    normY,
    targetRadius,
    depth,
    phaseKey,
  );
  if (
    maskStore.isCircleStrictlyInsideMask(
      phaseKey,
      projFull.fx,
      projFull.fy,
      projFull.r,
      screenW,
      screenH,
    )
  ) {
    return targetRadius;
  }

  if (targetRadius <= minAllowedRadius + 0.5) {
    return 0;
  }

  const projMin = getProjectedBokehCircle(
    normX,
    normY,
    minAllowedRadius,
    depth,
    phaseKey,
  );
  if (
    !maskStore.isCircleStrictlyInsideMask(
      phaseKey,
      projMin.fx,
      projMin.fy,
      projMin.r,
      screenW,
      screenH,
    )
  ) {
    return 0;
  }

  let lo = minAllowedRadius;
  let hi = targetRadius;
  for (let step = 0; step < 5; step++) {
    const mid = (lo + hi) * 0.5;
    const projMid = getProjectedBokehCircle(normX, normY, mid, depth, phaseKey);
    if (
      maskStore.isCircleStrictlyInsideMask(
        phaseKey,
        projMid.fx,
        projMid.fy,
        projMid.r,
        screenW,
        screenH,
      )
    ) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
};

const selectMaskPhase = (phase) => {
  if (!IS_DEV) return;
  debugState.activeMaskPhase = phase;
  debugState.phaseLock = phase;
};

const clearActiveMaskToBlack = () => {
  if (!IS_DEV) return;
  const phase = debugState.activeMaskPhase;
  validPointCounts[phase] = maskStore.clearPhaseToBlack(phase);
  saveMasksToLocalStorage();
  rebuildAllBokehPools();
  flashStatus(`Mask [${phase}] cleared`);
};

const resetActiveMaskToDefault = () => {
  if (!IS_DEV) return;
  const phase = debugState.activeMaskPhase;
  validPointCounts[phase] = maskStore.fillDefaultCornerMaskForPhase(phase);
  saveMasksToLocalStorage();
  rebuildAllBokehPools();
  flashStatus(`Mask [${phase}] reset to default`);
};

const copyActiveMaskToAllPhases = () => {
  if (!IS_DEV) return;
  const srcPhase = debugState.activeMaskPhase;
  maskStore.copyPhaseToAll(srcPhase);
  syncValidPointCounts();
  saveMasksToLocalStorage();
  rebuildAllBokehPools();
  flashStatus(`Mask [${srcPhase}] copied to all phases`);
};

const saveMasksToLocalStorage = () => {
  maskStore.saveToLocalStorage(props.characterSid);
};

const syncManualPointBuckets = () => {
  for (const layerKey of ["large", "small"]) {
    for (const phaseKey of PHASES) {
      manualPointsByLayerPhase[layerKey][phaseKey].length = 0;
    }
  }
  for (const pt of debugState.manualPoints) {
    manualPointsByLayerPhase[pt.layer][pt.phase].push(pt);
  }
};

const normalizeManualPoints = (raw) => {
  if (!Array.isArray(raw)) return [];
  const validPhases = new Set(PHASES);
  return raw
    .filter((pt) => {
      if (!pt) return false;
      const phase = pt.phase || DEFAULT_MANUAL_PHASE;
      return (
        validPhases.has(phase) &&
        Number.isFinite(Number(pt.x)) &&
        Number.isFinite(Number(pt.y))
      );
    })
    .map((pt) => ({
      phase: pt.phase || DEFAULT_MANUAL_PHASE,
      layer: pt.layer === "small" ? "small" : "large",
      x: clamp(Number(pt.x), 0, 1),
      y: clamp(Number(pt.y), 0, 1),
    }));
};

const saveManualPointsToLocalStorage = () => {
  if (!IS_DEV) return;
  try {
    localStorage.setItem(
      `${MANUAL_STORAGE_PREFIX}${props.characterSid}`,
      JSON.stringify(debugState.manualPoints),
    );
  } catch (_) {}
};

const loadManualPointsForCharacter = () => {
  let saved = null;
  if (IS_DEV) {
    try {
      const raw = localStorage.getItem(
        `${MANUAL_STORAGE_PREFIX}${props.characterSid}`,
      );
      if (raw) saved = JSON.parse(raw);
    } catch (_) {}
  }
  const src =
    IS_DEV && Array.isArray(saved)
      ? saved
      : (props.effectConfig?.manualPositions ??
        props.characterInfo?.bokehManualPositions);
  debugState.manualPoints = normalizeManualPoints(src);
  syncManualPointBuckets();
};

const setManualMode = (mode) => {
  if (!IS_DEV) return;
  debugState.manualMode = debugState.manualMode === mode ? null : mode;
  if (debugState.manualMode) {
    debugState.phaseLock = debugState.activeMaskPhase;
  }
};

const clearManualPoints = () => {
  if (!IS_DEV) return;
  const phase = debugState.activeMaskPhase;
  debugState.manualPoints = debugState.manualPoints.filter(
    (pt) => pt.phase !== phase,
  );
  syncManualPointBuckets();
  saveManualPointsToLocalStorage();
  rebuildAllBokehPools();
  flashStatus(`Manual bokeh (${phase}) cleared`);
};

const loadMasksForCharacter = async (isStale) => {
  const sid =
    props.characterSid && props.characterSid !== "default"
      ? props.characterSid
      : props.characterInfo?.sid || "default";
  await maskStore.loadForCharacter({
    sid,
    masks: props.effectConfig?.masks || props.characterInfo?.bokehMasks || {},
    fallbackMask:
      props.effectConfig?.mask ?? props.characterInfo?.bokehMask ?? null,
    isStale,
  });
  if (isStale?.()) return;
  syncValidPointCounts();
};

const paintAtClientPos = (clientX, clientY, mode) => {
  if (!IS_DEV) return;
  const canvas = debugCanvasRef.value;
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const screenNx = (clientX - rect.left) / Math.max(1, rect.width);
  const screenNy = (clientY - rect.top) / Math.max(1, rect.height);

  const vs = debugState.viewScale;
  const camX = props.maskOffset?.x ?? 0;
  const camY = props.maskOffset?.y ?? 0;
  const camScale = Math.max(0.05, props.maskOffset?.scale ?? 1);

  const unzoomedX = 0.5 + (screenNx - 0.5) / vs;
  const unzoomedY = 0.5 + (screenNy - 0.5) / vs;

  const nx = clamp(0.5 + (unzoomedX - 0.5 - camX) / camScale, 0, 1);
  const ny = clamp(0.5 + (unzoomedY - 0.5 - camY) / camScale, 0, 1);

  const phase = debugState.activeMaskPhase;
  validPointCounts[phase] = maskStore.paintCircle(
    phase,
    nx,
    ny,
    debugState.brushSize,
    mode,
  );
};

const onDebugPointerDown = (e) => {
  if (!IS_DEV || !debugState.open) return;
  e.preventDefault();
  if (debugState.manualMode) {
    const canvas = debugCanvasRef.value;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const vs = debugState.viewScale;
    const camX = props.maskOffset?.x ?? 0;
    const camY = props.maskOffset?.y ?? 0;
    const camScale = Math.max(0.05, props.maskOffset?.scale ?? 1);
    const phase = debugState.activeMaskPhase;
    const layer = e.shiftKey ? "small" : "large";
    const cfg = getMergedPhaseConfig(layer, phase);
    const midDepth = (cfg.minDepth + cfg.maxDepth) * 0.5;

    if (debugState.manualMode === "place") {
      const screenNx = (e.clientX - rect.left) / Math.max(1, rect.width);
      const screenNy = (e.clientY - rect.top) / Math.max(1, rect.height);
      const worldNx = 0.5 + (screenNx - 0.5) / vs;
      const worldNy = 0.5 + (screenNy - 0.5) / vs;
      const fx = 0.5 + (worldNx - 0.5 - camX) / camScale;
      const fy = 0.5 + (worldNy - 0.5 - camY) / camScale;
      const userZoom = (props.userConfig?.l2dScale || 0.8) / 0.8;
      const phaseZoomBoost =
        phase === "afterZoom" ? 0.25 : phase === "duringZoom" ? 0.15 : 0;
      const zoomDelta = clamp(userZoom + phaseZoomBoost, 0.65, 3.5) - 1.0;
      const posSpread = 1.0 + zoomDelta * (1.05 - midDepth) * 0.25;
      debugState.manualPoints.push({
        phase,
        layer,
        x: clamp(0.5 + (fx - 0.5) / posSpread, 0.002, 0.998),
        y: clamp(0.5 + (fy - 0.5) / posSpread, 0.002, 0.998),
      });
      syncManualPointBuckets();
      saveManualPointsToLocalStorage();
      rebuildAllBokehPools();
    } else if (debugState.manualMode === "delete") {
      let bestIdx = -1;
      let bestDist = 28;
      let layerIdx = 0;
      const pool = bokehPools[layer][phase] || [];
      for (let i = 0; i < debugState.manualPoints.length; i++) {
        const pt = debugState.manualPoints[i];
        if (pt.phase !== phase || pt.layer !== layer) continue;
        const depth = pool[layerIdx]?.depth ?? midDepth;
        layerIdx++;
        const proj = getProjectedBokehCircle(
          pt.x,
          pt.y,
          1,
          depth,
          phase,
        );
        const wx = 0.5 + (proj.fx - 0.5) * camScale + camX;
        const wy = 0.5 + (proj.fy - 0.5) * camScale + camY;
        const px = rect.left + (0.5 + (wx - 0.5) * vs) * rect.width;
        const py = rect.top + (0.5 + (wy - 0.5) * vs) * rect.height;
        const dist = Math.hypot(e.clientX - px, e.clientY - py);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      if (bestIdx !== -1) {
        debugState.manualPoints.splice(bestIdx, 1);
        syncManualPointBuckets();
        saveManualPointsToLocalStorage();
        rebuildAllBokehPools();
      }
    }
    return;
  }
  const mode = e.button === 2 ? "erase" : debugState.brushMode;
  pointerCursor.isDrawing = true;
  pointerCursor.activeMode = mode;
  pointerCursor.x = e.clientX;
  pointerCursor.y = e.clientY;
  paintAtClientPos(e.clientX, e.clientY, mode);
};

const onDebugPointerMove = (e) => {
  if (!IS_DEV) return;
  pointerCursor.visible = true;
  pointerCursor.x = e.clientX;
  pointerCursor.y = e.clientY;
  if (pointerCursor.isDrawing) {
    paintAtClientPos(e.clientX, e.clientY, pointerCursor.activeMode);
  }
};

const onDebugPointerUp = () => {
  if (!IS_DEV || !pointerCursor.isDrawing) return;
  pointerCursor.isDrawing = false;
  saveMasksToLocalStorage();
  rebuildAllBokehPools();
};

const onDebugWheel = (e) => {
  if (!IS_DEV || !debugState.open) return;
  e.preventDefault();
  if (e.ctrlKey) {
    const zoomStep = e.deltaY < 0 ? 0.05 : -0.05;
    setDebugViewScale(debugState.viewScale + zoomStep);
    return;
  }
  const step = e.deltaY < 0 ? 2 : -2;
  debugState.brushSize = clamp(debugState.brushSize + step, 3, 45);
};

const exportActiveMaskPng = () => {
  if (!IS_DEV) return;
  const phase = debugState.activeMaskPhase;
  maskStore.exportPhasePng(phase);
  flashStatus(`Exported bokeh_${phase}.png`);
};

const saveActiveMaskPng = async () => {
  if (!IS_DEV) return;
  const phase = debugState.activeMaskPhase;
  const dataUrl = maskStore.maskBuffers[phase].canvas.toDataURL("image/png");
  const result = await saveDevFile(`masks/bokeh_${phase}.png`, { dataUrl });
  flashStatus(result.ok ? `Saved masks/bokeh_${phase}.png` : `Save failed: ${result.error}`);
};

const saveAllMasksPng = async () => {
  if (!IS_DEV) return;
  for (const phase of PHASES) {
    const dataUrl = maskStore.maskBuffers[phase].canvas.toDataURL("image/png");
    const result = await saveDevFile(`masks/bokeh_${phase}.png`, { dataUrl });
    if (!result.ok) {
      flashStatus(`Save failed (${phase}): ${result.error}`);
      return;
    }
  }
  flashStatus("Saved all 3 bokeh masks");
};

const getActiveLayerPhaseSpacingValue = (layerKey, phaseKey) => {
  return getMergedPhaseConfig(layerKey, phaseKey).minSpacingRatio;
};

const onLayerPhaseSpacingInput = (layerKey, val) => {
  if (!IS_DEV) return;
  const phase = debugState.activeMaskPhase;
  debugState.phaseSpacing[layerKey][phase] = clamp(
    Number(val) || 0.55,
    0.1,
    2.0,
  );
  rebuildAllBokehPools();
};

const resetLayerPhaseSpacing = (layerKey) => {
  if (!IS_DEV) return;
  const phase = debugState.activeMaskPhase;
  debugState.phaseSpacing[layerKey][phase] = null;
  rebuildAllBokehPools();
  flashStatus(`Spacing ${layerKey} [${phase}] reset`);
};

const getActiveLayerPhaseShapeValue = (layerKey, phaseKey) => {
  return getMergedPhaseConfig(layerKey, phaseKey).shape;
};

const setLayerPhaseShape = (layerKey, nextShape) => {
  if (!IS_DEV) return;
  const phase = debugState.activeMaskPhase;
  debugState.phaseShape[layerKey][phase] = normalizeShape(nextShape);
  flashStatus(
    `Shape ${layerKey} [${phase}]: ${debugState.phaseShape[layerKey][phase]}`,
  );
};

const getConfiguredScale = (kind, layerKey, phaseKey) => {
  const charKey =
    kind === "sizeScale" ? "bokehSizeScale" : "bokehOpacityScale";
  const rawLayer = (props.effectConfig?.[kind] ??
    props.characterInfo?.[charKey])?.[layerKey];
  return rawLayer && typeof rawLayer === "object"
    ? rawLayer?.[phaseKey]
    : rawLayer;
};

const getBokehSizeScale = (layerKey, phaseKey) => {
  const v = IS_DEV
    ? debugState.sizeScale[layerKey][phaseKey]
    : getConfiguredScale("sizeScale", layerKey, phaseKey);
  return clamp(
    v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))
      ? Number(v)
      : 1,
    0.25,
    3,
  );
};

const getBokehOpacityScale = (layerKey, phaseKey) => {
  const v = IS_DEV
    ? debugState.opacityScale[layerKey][phaseKey]
    : getConfiguredScale("opacityScale", layerKey, phaseKey);
  return clamp(
    v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))
      ? Number(v)
      : 1,
    0,
    3,
  );
};

const getConfiguredCrossLayerMinDist = () => {
  const raw =
    props.effectConfig?.crossLayerMinDist ??
    props.characterInfo?.bokehCrossLayerMinDist;
  return clamp(
    raw !== null && raw !== undefined && raw !== "" && Number.isFinite(Number(raw))
      ? Number(raw)
      : DEFAULT_CROSS_LAYER_MIN_DIST,
    0,
    1.5,
  );
};

const getCrossLayerMinDist = () =>
  IS_DEV ? debugState.crossLayerMinDist : getConfiguredCrossLayerMinDist();

const setCrossLayerMinDist = (val) => {
  if (!IS_DEV) return;
  debugState.crossLayerMinDist = clamp(
    val !== null && val !== undefined && val !== "" && Number.isFinite(Number(val))
      ? Number(val)
      : DEFAULT_CROSS_LAYER_MIN_DIST,
    0,
    1.5,
  );
  rebuildAllBokehPools();
};

const syncDebugScaleConfig = () => {
  debugState.crossLayerMinDist = getConfiguredCrossLayerMinDist();
  for (const layerKey of ["large", "small"]) {
    for (const phaseKey of PHASES) {
      const sz = getConfiguredScale("sizeScale", layerKey, phaseKey);
      debugState.sizeScale[layerKey][phaseKey] = clamp(
        sz !== null &&
          sz !== undefined &&
          sz !== "" &&
          Number.isFinite(Number(sz))
          ? Number(sz)
          : 1,
        0.25,
        3,
      );
      const op = getConfiguredScale("opacityScale", layerKey, phaseKey);
      debugState.opacityScale[layerKey][phaseKey] = clamp(
        op !== null &&
          op !== undefined &&
          op !== "" &&
          Number.isFinite(Number(op))
          ? Number(op)
          : 1,
        0,
        3,
      );
    }
  }
};

const setDebugSizeScale = (layerKey, val) => {
  if (!IS_DEV) return;
  const phase = debugState.activeMaskPhase;
  debugState.sizeScale[layerKey][phase] = clamp(
    val !== null &&
      val !== undefined &&
      val !== "" &&
      Number.isFinite(Number(val))
      ? Number(val)
      : 1,
    0.25,
    3,
  );
  rebuildAllBokehPools();
};

const setDebugOpacityScale = (layerKey, val) => {
  if (!IS_DEV) return;
  const phase = debugState.activeMaskPhase;
  debugState.opacityScale[layerKey][phase] = clamp(
    val !== null &&
      val !== undefined &&
      val !== "" &&
      Number.isFinite(Number(val))
      ? Number(val)
      : 1,
    0,
    3,
  );
};

const resetActivePhaseScales = () => {
  if (!IS_DEV) return;
  const phase = debugState.activeMaskPhase;
  for (const layerKey of ["large", "small"]) {
    debugState.sizeScale[layerKey][phase] = 1;
    debugState.opacityScale[layerKey][phase] = 1;
  }
  rebuildAllBokehPools();
  flashStatus(`Scale & opacity [${phase}] reset`);
};

const buildBokehJsonSnippet = () => ({
    seed: debugState.seed,
    crossLayerMinDist: Number(getCrossLayerMinDist().toFixed(2)),
    ringCenter: getMergedPhaseConfig("large", "beforeZoom").ringCenter,
    ringFalloff: getMergedPhaseConfig("large", "beforeZoom").ringFalloff,
    timeline: getBokehTimelineConfig(),
    masks: {
      beforeZoom: "./masks/bokeh_beforeZoom.png",
      duringZoom: "./masks/bokeh_duringZoom.png",
      afterZoom: "./masks/bokeh_afterZoom.png",
    },
    layers: {
      large: {
        beforeZoom: {
          minSpacingRatio: getMergedPhaseConfig("large", "beforeZoom")
            .minSpacingRatio,
          shape: getMergedPhaseConfig("large", "beforeZoom").shape,
          edgeSoftness: getMergedPhaseConfig("large", "beforeZoom").edgeSoftness,
        },
        duringZoom: {
          minSpacingRatio: getMergedPhaseConfig("large", "duringZoom")
            .minSpacingRatio,
          shape: getMergedPhaseConfig("large", "duringZoom").shape,
          edgeSoftness: getMergedPhaseConfig("large", "duringZoom").edgeSoftness,
        },
        afterZoom: {
          minSpacingRatio: getMergedPhaseConfig("large", "afterZoom")
            .minSpacingRatio,
          shape: getMergedPhaseConfig("large", "afterZoom").shape,
          edgeSoftness: getMergedPhaseConfig("large", "afterZoom").edgeSoftness,
        },
      },
      small: {
        beforeZoom: {
          minSpacingRatio: getMergedPhaseConfig("small", "beforeZoom")
            .minSpacingRatio,
          shape: getMergedPhaseConfig("small", "beforeZoom").shape,
          edgeSoftness: getMergedPhaseConfig("small", "beforeZoom").edgeSoftness,
        },
        duringZoom: {
          minSpacingRatio: getMergedPhaseConfig("small", "duringZoom")
            .minSpacingRatio,
          shape: getMergedPhaseConfig("small", "duringZoom").shape,
          edgeSoftness: getMergedPhaseConfig("small", "duringZoom").edgeSoftness,
        },
        afterZoom: {
          minSpacingRatio: getMergedPhaseConfig("small", "afterZoom")
            .minSpacingRatio,
          shape: getMergedPhaseConfig("small", "afterZoom").shape,
          edgeSoftness: getMergedPhaseConfig("small", "afterZoom").edgeSoftness,
        },
      },
    },
    manualPositions: debugState.manualPoints.map(({ phase, layer, x, y }) => ({
      phase,
      layer,
      x: Number(x.toFixed(4)),
      y: Number(y.toFixed(4)),
    })),
    sizeScale: {
      large: {
        beforeZoom: Number(getBokehSizeScale("large", "beforeZoom").toFixed(2)),
        duringZoom: Number(getBokehSizeScale("large", "duringZoom").toFixed(2)),
        afterZoom: Number(getBokehSizeScale("large", "afterZoom").toFixed(2)),
      },
      small: {
        beforeZoom: Number(getBokehSizeScale("small", "beforeZoom").toFixed(2)),
        duringZoom: Number(getBokehSizeScale("small", "duringZoom").toFixed(2)),
        afterZoom: Number(getBokehSizeScale("small", "afterZoom").toFixed(2)),
      },
    },
    opacityScale: {
      large: {
        beforeZoom: Number(
          getBokehOpacityScale("large", "beforeZoom").toFixed(2),
        ),
        duringZoom: Number(
          getBokehOpacityScale("large", "duringZoom").toFixed(2),
        ),
        afterZoom: Number(
          getBokehOpacityScale("large", "afterZoom").toFixed(2),
        ),
      },
      small: {
        beforeZoom: Number(
          getBokehOpacityScale("small", "beforeZoom").toFixed(2),
        ),
        duringZoom: Number(
          getBokehOpacityScale("small", "duringZoom").toFixed(2),
        ),
        afterZoom: Number(
          getBokehOpacityScale("small", "afterZoom").toFixed(2),
        ),
      },
    },
  });

const copyBokehJsonConfig = async () => {
  if (!IS_DEV) return;
  const text = JSON.stringify(buildBokehJsonSnippet(), null, 2);
  try {
    await navigator.clipboard.writeText(text);
    flashStatus("Copied bokeh.json config");
  } catch (_) {
    flashStatus("Clipboard copy failed");
  }
};

const saveBokehJsonConfig = async () => {
  if (!IS_DEV) return;
  const sid = String(props.characterSid || "default");
  let existing = {};
  try {
    const res = await fetch("./bokeh.json", { cache: "no-store" });
    if (res.ok) existing = await res.json();
  } catch (_) {}
  const targetKey = existing[sid] ? sid : "default";
  const merged = { ...existing, [targetKey]: buildBokehJsonSnippet() };
  const result = await saveDevFile("bokeh.json", { content: merged });
  flashStatus(result.ok ? "Saved public/bokeh.json" : `Save failed: ${result.error}`);
};

// ============================================================================
// RANDOMIZER DETERMINISTIK & PARTICLE POOL
// ============================================================================
const createSeededRandom = (seedVal) => {
  let t = seedVal >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
};

const rerollSeed = () => {
  if (!IS_DEV) return;
  debugState.seed = Math.floor(Math.random() * 99999) + 1;
  rebuildAllBokehPools();
  flashStatus(`Seed: ${debugState.seed}`);
};

const stepSeed = (deltaStep) => {
  if (!IS_DEV) return;
  debugState.seed = Math.max(1, Number(debugState.seed || 1) + deltaStep);
  rebuildAllBokehPools();
};

const EMPTY_OBJ = Object.freeze({});
const LAYER_KEYS = ["large", "small"];
const reusableTimeline = { zoomStart: 4.5, zoomEnd: 15.5 };
const reusableProj = { fx: 0, fy: 0, r: 0 };

const fillBokehTimelineConfig = (out) => {
  const charTimeline =
    props.effectConfig?.timeline || props.characterInfo?.bokehTimeline || EMPTY_OBJ;
  const zoomStart = Math.max(
    0,
    Number(charTimeline.zoomStart ?? BOKEH_LAYER_CONFIG.timeline.zoomStart) ||
      0,
  );
  const zoomEnd = Math.max(
    zoomStart,
    Number(charTimeline.zoomEnd ?? BOKEH_LAYER_CONFIG.timeline.zoomEnd) ||
      zoomStart,
  );
  out.zoomStart = zoomStart;
  out.zoomEnd = zoomEnd;
  return out;
};

const getBokehTimelineConfig = () =>
  fillBokehTimelineConfig({ zoomStart: 4.5, zoomEnd: 15.5 });

const fillMergedPhaseConfig = (target, layerKey, phaseKey) => {
  const baseLayer = BOKEH_LAYER_CONFIG[layerKey];
  const basePhase = baseLayer[phaseKey];
  const charLayer =
    (props.effectConfig?.layers || props.characterInfo?.bokehLayers)?.[
      layerKey
    ] || EMPTY_OBJ;
  const charPhase = charLayer[phaseKey] || EMPTY_OBJ;
  const debugSpacingOverride = IS_DEV
    ? debugState.phaseSpacing?.[layerKey]?.[phaseKey]
    : null;
  const debugShapeOverride = IS_DEV
    ? debugState.phaseShape?.[layerKey]?.[phaseKey]
    : null;

  const globalOpacity = getUserBokehOpacity(1.0);
  const globalRand = props.userConfig?.bokehRandomness ?? 1.0;
  const rawShape =
    debugShapeOverride ??
    charPhase.shape ??
    charLayer.shape ??
    basePhase.shape ??
    baseLayer.shape ??
    "solid";

  const rawCenter =
    charPhase.ringCenter ??
    charLayer.ringCenter ??
    props.effectConfig?.ringCenter ??
    props.characterInfo?.bokehRingCenter;
  const ringCenter = clamp(
    rawCenter !== undefined &&
      rawCenter !== null &&
      rawCenter !== "" &&
      Number.isFinite(Number(rawCenter))
      ? Number(rawCenter)
      : 0.22,
    0,
    1,
  );
  const rawFalloff =
    charPhase.ringFalloff ??
    charLayer.ringFalloff ??
    props.effectConfig?.ringFalloff ??
    props.characterInfo?.bokehRingFalloff;
  const ringFalloff = clamp(
    rawFalloff !== undefined &&
      rawFalloff !== null &&
      rawFalloff !== "" &&
      Number.isFinite(Number(rawFalloff))
      ? Number(rawFalloff)
      : 1.0,
    0.2,
    6.0,
  );

  target.enabled =
    (charLayer.enabled ?? baseLayer.enabled) && (charPhase.enabled ?? true);
  target.shape = normalizeShape(rawShape);
  target.ringCenter = ringCenter;
  target.ringFalloff = ringFalloff;
  target.minSpacingRatio = clamp(
    debugSpacingOverride ??
      charPhase.minSpacingRatio ??
      charLayer.minSpacingRatio ??
      basePhase.minSpacingRatio ??
      baseLayer.minSpacingRatio ??
      0.55,
    0.1,
    2.5,
  );
  target.edgeSoftness = clamp(
    charPhase.edgeSoftness ??
      charLayer.edgeSoftness ??
      basePhase.edgeSoftness ??
      baseLayer.edgeSoftness ??
      0.2,
    0.01,
    0.85,
  );
  target.minDepth = clamp(charLayer.minDepth ?? baseLayer.minDepth ?? 0.3, 0.1, 1.0);
  target.maxDepth = clamp(charLayer.maxDepth ?? baseLayer.maxDepth ?? 0.9, 0.1, 1.0);
  target.count = Math.max(0, Math.round(charPhase.count ?? basePhase.count));
  target.minRadius = charPhase.minRadius ?? basePhase.minRadius;
  target.maxRadius = charPhase.maxRadius ?? basePhase.maxRadius;
  target.opacity =
    (charPhase.opacity ?? basePhase.opacity) *
    globalOpacity *
    (props.effectConfig?.opacity ?? props.characterInfo?.bokehOpacity ?? 1.0);
  target.randomness = clamp(
    (charPhase.randomness ?? basePhase.randomness) *
      globalRand *
      (props.effectConfig?.randomness ??
        props.characterInfo?.bokehRandomness ??
        1.0),
    0,
    2,
  );
  target.duration = Math.max(1.5, charPhase.duration ?? basePhase.duration);
  return target;
};

const getMergedPhaseConfig = (layerKey, phaseKey) =>
  fillMergedPhaseConfig({}, layerKey, phaseKey);

const randomizeSingleBokeh = (
  p,
  cfg,
  isInitial = false,
  phaseKey = "beforeZoom",
  layerKey = "large",
) => {
  p.alphaFactor = 1;
  p.cycle = (p.cycle || 0) + 1;
  const phaseHash =
    phaseKey === "duringZoom" ? 31 : phaseKey === "afterZoom" ? 73 : 11;
  const layerHash = layerKey === "small" ? 53 : 17;
  const seedVal =
    Number(debugState.seed || 2026) +
    phaseHash * 1009 +
    layerHash * 433 +
    (p.slotIndex ?? 0) * 271 +
    p.cycle * 7919;
  const rng = createSeededRandom(seedVal);
  const rand = cfg.randomness;

  const midRadius = (cfg.minRadius + cfg.maxRadius) * 0.5;
  const halfSpan = (cfg.maxRadius - cfg.minRadius) * 0.5;
  const radiusVal =
    midRadius + (rng() * 2 - 1) * halfSpan * Math.min(rand, 1.5);

  const sizeScale = getBokehSizeScale(layerKey, phaseKey);
  const radiusScale = renderScale * sizeScale * getRefScale();
  const strictMinRadius = Math.max(4, cfg.minRadius) * radiusScale;
  const strictMaxRadius = Math.max(
    strictMinRadius,
    cfg.maxRadius * radiusScale,
  );
  const targetRadius = clamp(
    radiusVal * radiusScale,
    strictMinRadius,
    strictMaxRadius,
  );
  p.targetRadius = targetRadius;
  const minAllowedRadius = strictMinRadius;

  p.depth = cfg.minDepth + rng() * Math.max(0.01, cfg.maxDepth - cfg.minDepth);
  const driftSpeed = (0.002 + rng() * 0.0035) * (1.15 - p.depth * 0.5);
  const driftAngle = rng() * Math.PI * 2;
  p.vx = Math.cos(driftAngle) * driftSpeed;
  p.vy = Math.sin(driftAngle) * driftSpeed - 0.001;

  const phasePoints = maskStore.validMaskPoints[phaseKey] || [];
  if (phasePoints.length === 0) {
    p.hidden = true;
    p.normX = -1;
    p.normY = -1;
    p.radius = targetRadius;
    p.duration = cfg.duration;
    p.life = 0;
    return p;
  }

  const screenW = Math.max(1, viewW * renderScale);
  const screenH = Math.max(1, viewH * renderScale);

  const neighbors = [];
  const sameLayerPool = bokehPools[layerKey]?.[phaseKey] || [];
  for (const other of sameLayerPool) {
    if (other && other !== p && !other.hidden && other.normX >= 0) {
      neighbors.push(other);
    }
  }

  const crossLayerMinDist = layerKey === "small" ? getCrossLayerMinDist() : 0;
  const largeObstacles = [];
  if (crossLayerMinDist > 0) {
    const largePool = bokehPools.large?.[phaseKey] || [];
    for (const other of largePool) {
      if (other && !other.hidden && other.normX >= 0) {
        largeObstacles.push({
          x: other.normX * screenW,
          y: other.normY * screenH,
          r: other.radius,
        });
      }
    }
  }

  const spacingRatio = cfg.minSpacingRatio;
  const sampleStep = Math.max(1, Math.floor(phasePoints.length / 260));
  const startOffset = Math.floor(rng() * sampleStep);
  const validCandidates = [];

  for (let i = startOffset; i < phasePoints.length; i += sampleStep) {
    const pt = phasePoints[i];
    const candX = clamp(
      pt.normX + ((rng() - 0.5) / MASK_W) * 0.75,
      0.002,
      0.998,
    );
    const candY = clamp(
      pt.normY + ((rng() - 0.5) / MASK_H) * 0.75,
      0.002,
      0.998,
    );

    const fittedR = findBestFittingRadiusAtPoint(
      phaseKey,
      candX,
      candY,
      targetRadius,
      minAllowedRadius,
      p.depth,
      screenW,
      screenH,
    );

    if (fittedR <= 0) continue;

    const cx = candX * screenW;
    const cy = candY * screenH;
    let minClearance = Infinity;
    let nearestDist = Infinity;
    if (neighbors.length > 0) {
      for (const other of neighbors) {
        const ox = other.normX * screenW;
        const oy = other.normY * screenH;
        const dist = Math.hypot(cx - ox, cy - oy);
        if (dist < nearestDist) nearestDist = dist;
        const minRequiredDist = (fittedR + other.radius) * spacingRatio;
        const clearance = dist - minRequiredDist;
        if (clearance < minClearance) minClearance = clearance;
      }
    }

    let crossLayerBlocked = false;
    let crossLayerClearance = Infinity;
    if (largeObstacles.length > 0) {
      for (const lo of largeObstacles) {
        const dist = Math.hypot(cx - lo.x, cy - lo.y);
        const minReq = (fittedR + lo.r) * crossLayerMinDist;
        const clearance = dist - minReq;
        if (clearance < crossLayerClearance) crossLayerClearance = clearance;
        if (dist < minReq) crossLayerBlocked = true;
      }
    }

    const score =
      (neighbors.length === 0 ? 1000 : minClearance) +
      fittedR * 0.15 +
      (rng() - 0.5) * 18 * renderScale;

    validCandidates.push({
      normX: candX,
      normY: candY,
      radius: fittedR,
      minClearance,
      nearestDist,
      crossLayerBlocked,
      crossLayerClearance,
      score,
    });
  }

  if (validCandidates.length === 0) {
    p.hidden = true;
    p.normX = -1;
    p.normY = -1;
    p.radius = targetRadius;
    p.duration = cfg.duration;
    p.life = isInitial ? rng() * cfg.duration : 0;
    return p;
  }

  const spaciousNonOverlapping = validCandidates.filter(
    (c) => !c.crossLayerBlocked && c.minClearance >= 0,
  );
  const nonOverlapping =
    spaciousNonOverlapping.length > 0
      ? spaciousNonOverlapping
      : validCandidates.filter((c) => !c.crossLayerBlocked);
  const spaciousCandidates = validCandidates.filter((c) => c.minClearance >= 0);
  const poolToPick =
    nonOverlapping.length > 0
      ? nonOverlapping
      : spaciousCandidates.length > 0
        ? spaciousCandidates
        : validCandidates;

  if (nonOverlapping.length === 0 && largeObstacles.length > 0) {
    poolToPick.sort(
      (a, b) =>
        b.crossLayerClearance - a.crossLayerClearance || b.score - a.score,
    );
  } else {
    poolToPick.sort((a, b) => b.score - a.score);
  }
  const topK = Math.min(4, poolToPick.length);
  const chosen = poolToPick[Math.floor(rng() * topK)];

  p.hidden = false;
  p.normX = chosen.normX;
  p.normY = chosen.normY;
  p.radius = chosen.radius;

  const alphaJitter = 1 + (rng() * 2 - 1) * 0.3 * Math.min(rand, 1.5);
  p.alphaFactor = clamp(alphaJitter, 0.3, 1.45);

  const durJitter = 1 + (rng() * 2 - 1) * 0.3 * Math.min(rand, 1.5);
  p.duration = Math.max(1.5, cfg.duration * clamp(durJitter, 0.5, 1.65));
  p.life = isInitial ? rng() * p.duration : 0;

  return p;
};

const initManualBokeh = (
  p,
  pt,
  cfg,
  idx,
  usedManualCount,
  phaseKey,
  layerKey,
  preserveLife = false,
) => {
  p.slotIndex = idx;
  p.cycle = p.cycle || 1;
  const phaseHash =
    phaseKey === "duringZoom" ? 31 : phaseKey === "afterZoom" ? 73 : 11;
  const layerHash = layerKey === "small" ? 53 : 17;
  const seedVal =
    Number(debugState.seed || 2026) +
    phaseHash * 1009 +
    layerHash * 433 +
    idx * 271 +
    p.cycle * 7919;
  const rng = createSeededRandom(seedVal);
  const rand = cfg.randomness;

  const midRadius = (cfg.minRadius + cfg.maxRadius) * 0.5;
  const halfSpan = (cfg.maxRadius - cfg.minRadius) * 0.5;
  const radiusVal =
    midRadius + (rng() * 2 - 1) * halfSpan * Math.min(rand, 1.5);
  const sizeScale = getBokehSizeScale(layerKey, phaseKey);
  const radiusScale = renderScale * sizeScale * getRefScale();
  const strictMinRadius = Math.max(4, cfg.minRadius) * radiusScale;
  const strictMaxRadius = Math.max(
    strictMinRadius,
    cfg.maxRadius * radiusScale,
  );
  const targetRadius = clamp(
    radiusVal * radiusScale,
    strictMinRadius,
    strictMaxRadius,
  );

  p.isManual = true;
  p.hidden = false;
  p.normX = pt.x;
  p.normY = pt.y;
  p.depth = (cfg.minDepth + cfg.maxDepth) * 0.5;
  p.targetRadius = targetRadius;
  p.radius = targetRadius;
  p.vx = 0;
  p.vy = 0;

  const alphaJitter = 1 + (rng() * 2 - 1) * 0.3 * Math.min(rand, 1.5);
  p.alphaFactor = clamp(alphaJitter, 0.3, 1.45);
  const durJitter = 1 + (rng() * 2 - 1) * 0.3 * Math.min(rand, 1.5);
  const dur = Math.max(1.5, cfg.duration * clamp(durJitter, 0.5, 1.65));
  p.duration = dur;
  if (!preserveLife) {
    p.life = ((idx + 0.5) / Math.max(1, usedManualCount)) * dur;
  }
  return p;
};

const syncLayerPhasePool = (layerKey, phaseKey, cfg) => {
  const pool = bokehPools[layerKey][phaseKey];
  const pts = manualPointsByLayerPhase[layerKey][phaseKey];
  const targetCount = cfg.count;
  const usedManualCount = Math.min(targetCount, pts.length);

  while (pool.length < targetCount) {
    const idx = pool.length;
    if (idx < usedManualCount) {
      pool.push(
        initManualBokeh(
          {},
          pts[idx],
          cfg,
          idx,
          usedManualCount,
          phaseKey,
          layerKey,
          false,
        ),
      );
    } else {
      pool.push(
        randomizeSingleBokeh({ slotIndex: idx }, cfg, true, phaseKey, layerKey),
      );
    }
  }
  if (pool.length > targetCount) {
    pool.length = targetCount;
  }
  for (let i = 0; i < pool.length; i++) {
    const p = pool[i];
    if (i < usedManualCount) {
      const pt = pts[i];
      if (!p.isManual || p.normX !== pt.x || p.normY !== pt.y) {
        initManualBokeh(
          p,
          pt,
          cfg,
          i,
          usedManualCount,
          phaseKey,
          layerKey,
          p.isManual,
        );
      }
    } else if (p.isManual) {
      p.isManual = false;
      p.slotIndex = i;
      randomizeSingleBokeh(p, cfg, true, phaseKey, layerKey);
    }
  }
};

const rebuildAllBokehPools = () => {
  const layers = ["large", "small"];
  for (const phaseKey of PHASES) {
    for (const layerKey of layers) {
      bokehPools[layerKey][phaseKey] = [];
    }
    for (const layerKey of layers) {
      const cfg = getMergedPhaseConfig(layerKey, phaseKey);
      syncLayerPhasePool(layerKey, phaseKey, cfg);
    }
  }
};

// ============================================================================
// RENDER LOOP (WEBGL BOKEH + 2D DEBUG OVERLAY HANYA SAAT DEV)
// ============================================================================
const drawDebugOverlay = (activePhase) => {
  if (!IS_DEV || !debugCtx || !debugCanvasRef.value) return;
  const canvas = debugCanvasRef.value;
  debugCtx.clearRect(0, 0, canvas.width, canvas.height);

  if (!debugState.open) return;

  const vs = debugState.viewScale;
  const camX = props.maskOffset?.x ?? 0;
  const camY = props.maskOffset?.y ?? 0;
  const camScale = props.maskOffset?.scale ?? 1;

  debugCtx.save();
  debugCtx.translate(canvas.width * 0.5, canvas.height * 0.5);
  debugCtx.scale(vs, vs);
  debugCtx.translate(-canvas.width * 0.5, -canvas.height * 0.5);

  if (debugState.showMaskOverlay) {
    const editingMaskCanvas =
      maskStore.maskBuffers[debugState.activeMaskPhase].canvas;
    const drawW = canvas.width * camScale;
    const drawH = canvas.height * camScale;
    const drawX = (canvas.width - drawW) * 0.5 + camX * canvas.width;
    const drawY = (canvas.height - drawH) * 0.5 + camY * canvas.height;

    debugCtx.save();
    debugCtx.globalAlpha = 0.28;
    debugCtx.imageSmoothingEnabled = true;
    debugCtx.drawImage(editingMaskCanvas, drawX, drawY, drawW, drawH);
    debugCtx.restore();
  }

  if (vs < 0.999) {
    debugCtx.save();
    debugCtx.strokeStyle = "#38bdf8";
    debugCtx.lineWidth = 2 / vs;
    debugCtx.setLineDash([10 / vs, 6 / vs]);
    debugCtx.strokeRect(0, 0, canvas.width, canvas.height);

    debugCtx.fillStyle = "#38bdf8";
    debugCtx.font = `bold ${12 / vs}px sans-serif`;
    debugCtx.fillText(
      `VIEWPORT BOUNDS (100%) — Zoom: ${Math.round(vs * 100)}%`,
      8,
      -8,
    );
    debugCtx.restore();
  }

  if (debugState.showClearanceRings) {
    for (const layerKey of ["large", "small"]) {
      const cfg = getMergedPhaseConfig(layerKey, activePhase);
      if (!cfg.enabled) continue;
      const pool = bokehPools[layerKey][activePhase] || [];
      const spacingRatio = cfg.minSpacingRatio;

      for (const p of pool) {
        if (p.hidden || p.normX < 0) continue;
        const proj = getProjectedBokehCircle(
          p.normX,
          p.normY,
          p.radius,
          p.depth,
          activePhase,
        );

        const worldNormX = 0.5 + (proj.fx - 0.5) * camScale + camX;
        const worldNormY = 0.5 + (proj.fy - 0.5) * camScale + camY;
        const cx = worldNormX * canvas.width;
        const cy = worldNormY * canvas.height;
        const r = (proj.r / renderScale) * camScale;

        debugCtx.strokeStyle =
          layerKey === "large"
            ? "rgba(56, 189, 248, 0.75)"
            : "rgba(250, 204, 21, 0.75)";
        debugCtx.lineWidth = 1.5 / vs;
        debugCtx.beginPath();
        debugCtx.arc(cx, cy, r, 0, Math.PI * 2);
        debugCtx.stroke();

        debugCtx.strokeStyle =
          layerKey === "large"
            ? "rgba(56, 189, 248, 0.35)"
            : "rgba(250, 204, 21, 0.35)";
        debugCtx.setLineDash([4, 4]);
        debugCtx.beginPath();
        debugCtx.arc(cx, cy, r * spacingRatio, 0, Math.PI * 2);
        debugCtx.stroke();
        debugCtx.setLineDash([]);

        debugCtx.fillStyle = "#ffffff";
        debugCtx.beginPath();
        debugCtx.arc(cx, cy, 2.5 / vs, 0, Math.PI * 2);
        debugCtx.fill();

        debugCtx.font = `${11 / vs}px monospace`;
        debugCtx.fillText(
          `${layerKey[0].toUpperCase()}#${p.slotIndex} (${Math.round(r)}px)`,
          cx + 6 / vs,
          cy - 4 / vs,
        );
      }
    }
  }

  debugCtx.restore();

  if (pointerCursor.visible) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    const cx = (pointerCursor.x - rect.left) * scaleX;
    const cy = (pointerCursor.y - rect.top) * scaleY;
    const brushPx =
      (debugState.brushSize / MASK_W) * canvas.width * camScale * vs;

    debugCtx.strokeStyle =
      debugState.brushMode === "paint" ? "#ff3b3b" : "#38bdf8";
    debugCtx.lineWidth = 2;
    debugCtx.beginPath();
    debugCtx.arc(cx, cy, brushPx, 0, Math.PI * 2);
    debugCtx.stroke();
  }
};

const reusablePhaseConfigs = {
  large: { beforeZoom: {}, duringZoom: {}, afterZoom: {} },
  small: { beforeZoom: {}, duringZoom: {}, afterZoom: {} },
};

const renderFrame = (now, externalDelta) => {
  if (props.paused) {
    lastTime = 0;
    return;
  }
  if (isContextLost || !gl || !bokehRenderer || gl.isContextLost?.()) return;

  const rawDelta = Number.isFinite(externalDelta)
    ? Math.min(externalDelta, 0.05)
    : lastTime
      ? Math.min((now - lastTime) / 1000, 0.05)
      : 0;
  lastTime = now;
  const delta = IS_DEV && debugState.freezeParticles ? 0 : rawDelta;

  const canvas = bokehCanvasRef.value;
  const w = canvas ? canvas.width : 0;
  const h = canvas ? canvas.height : 0;
  if (w <= 0 || h <= 0) return;

  const userShowFlag =
    props.userConfig?.bokehShow ??
    props.userConfig?.bokeh_show ??
    props.userConfig?.bokehshow ??
    true;
  const globalOpacity = getUserBokehOpacity(1.0);
  const isEnabled =
    userShowFlag !== false &&
    (props.effectConfig?.enabled ?? props.characterInfo?.bokeh) !== false &&
    globalOpacity > 0;

  if (!isEnabled) {
    if (!wasClearedWhenDisabled) {
      gl.clear(gl.COLOR_BUFFER_BIT);
      wasClearedWhenDisabled = true;
    }
    if (IS_DEV) drawDebugOverlay("beforeZoom");
    return;
  }

  const { zoomStart, zoomEnd } = fillBokehTimelineConfig(reusableTimeline);
  const phaseLock = IS_DEV ? debugState.phaseLock : "auto";
  const currentTime =
    phaseLock === "auto" ? props.elapsedTime : debugState.manualTime;

  let activePhase = "beforeZoom";
  if (phaseLock !== "auto") {
    activePhase = phaseLock;
  } else if (currentTime >= zoomEnd) {
    activePhase = "afterZoom";
  } else if (currentTime >= zoomStart) {
    activePhase = "duringZoom";
  }

  const fadeMultiplier = clamp(1 - (props.fadeOutAmount ?? 0), 0, 1);
  if (fadeMultiplier <= 0.002) {
    if (!wasClearedWhenDisabled) {
      gl.clear(gl.COLOR_BUFFER_BIT);
      wasClearedWhenDisabled = true;
    }
    if (IS_DEV) drawDebugOverlay(activePhase);
    return;
  }

  wasClearedWhenDisabled = false;
  gl.clear(gl.COLOR_BUFFER_BIT);

  const blendSpeed = phaseLock !== "auto" ? 1 : Math.min(1, rawDelta * 3.5);
  for (const key of PHASES) {
    const target = key === activePhase ? 1 : 0;
    bokehWeights[key] += (target - bokehWeights[key]) * blendSpeed;
  }

  const [normR, normG, normB] = cachedNormColor;
  const vs = IS_DEV && debugState.open ? debugState.viewScale : 1.0;

  const camX = props.maskOffset?.x ?? 0;
  const camY = props.maskOffset?.y ?? 0;
  const camScale = props.maskOffset?.scale ?? 1;

  for (const phaseKey of PHASES) {
    fillMergedPhaseConfig(reusablePhaseConfigs.large[phaseKey], "large", phaseKey);
    fillMergedPhaseConfig(reusablePhaseConfigs.small[phaseKey], "small", phaseKey);
  }
  const phaseConfigs = reusablePhaseConfigs;
  const centerOnly = isMaskCheckCenterOnly();

  bokehRenderer.begin();
  for (const layerKey of LAYER_KEYS) {
    for (const phaseKey of PHASES) {
      const cfg = phaseConfigs[layerKey][phaseKey];
      if (!cfg.enabled || cfg.opacity <= 0) continue;

      syncLayerPhasePool(layerKey, phaseKey, cfg);
      const phaseWeight = bokehWeights[phaseKey];
      const pool = bokehPools[layerKey][phaseKey];
      if (cfg.count <= 0 && pool.length <= 0) continue;

      if (phaseWeight <= 0.004 && phaseLock === "auto") {
        for (const p of pool) {
          p.life += delta;
          if (p.life >= p.duration) {
            if (p.isManual) {
              p.life %= p.duration;
            } else {
              randomizeSingleBokeh(p, cfg, false, phaseKey, layerKey);
            }
          }
        }
        continue;
      }

      const isGradientShape = cfg.shape === "gradient";
      const layerPhaseOpacityScale = getBokehOpacityScale(layerKey, phaseKey);

      for (const p of pool) {
        p.life += delta;

        if (!p.hidden && !p.isManual && delta > 0) {
          const nextNormX = p.normX + (p.vx || 0) * delta;
          const nextNormY = p.normY + (p.vy || 0) * delta;
          const nextProj = getProjectedBokehCircle(
            nextNormX,
            nextNormY,
            p.radius,
            p.depth,
            phaseKey,
            reusableProj,
          );

          const nextAllowed = centerOnly
            ? maskStore.isSamplePointAllowedByMask(
                phaseKey,
                nextNormX,
                nextNormY,
              )
            : maskStore.isCircleStrictlyInsideMask(
                phaseKey,
                nextProj.fx,
                nextProj.fy,
                nextProj.r,
                w,
                h,
              );
          if (nextAllowed) {
            p.normX = nextNormX;
            p.normY = nextNormY;
          } else {
            p.vx = -(p.vx || 0);
            p.vy = -(p.vy || 0);
          }
        }

        if (p.life >= p.duration) {
          if (p.isManual) {
            p.life %= p.duration;
          } else {
            randomizeSingleBokeh(p, cfg, false, phaseKey, layerKey);
          }
        }
        if (p.hidden || phaseWeight <= 0.004) continue;

        const progress = clamp(p.life / p.duration, 0, 1);
        const fadeCurve =
          IS_DEV && debugState.freezeParticles
            ? 0.95
            : Math.pow(Math.sin(Math.PI * progress), 1.4);
        const alpha =
          cfg.opacity *
          p.alphaFactor *
          fadeCurve *
          phaseWeight *
          fadeMultiplier *
          layerPhaseOpacityScale;
        if (alpha <= 0.001) continue;

        const proj = getProjectedBokehCircle(
          p.normX,
          p.normY,
          p.radius,
          p.depth,
          phaseKey,
          reusableProj,
        );

        const worldNormX = 0.5 + (proj.fx - 0.5) * camScale + camX;
        const worldNormY = 0.5 + (proj.fy - 0.5) * camScale + camY;

        const renderNormX = 0.5 + (worldNormX - 0.5) * vs;
        const renderNormY = 0.5 + (worldNormY - 0.5) * vs;
        const renderRadius = proj.r * camScale * vs;

        bokehRenderer.pushCircle(
          renderNormX * w,
          renderNormY * h,
          renderRadius,
          w,
          h,
          normR,
          normG,
          normB,
          alpha,
          cfg.edgeSoftness,
          isGradientShape,
          cfg.ringCenter,
          cfg.ringFalloff,
        );
      }
    }
  }
  bokehRenderer.flush();

  if (IS_DEV) drawDebugOverlay(activePhase);
};

// ============================================================================
// LIFECYCLE & WATCHERS
// ============================================================================
const handleKeyDown = (e) => {
  if (!IS_DEV) return;
  const tag = e.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === "b" || e.key === "B") {
    toggleDebugOpen(!debugState.open);
  }
};

const handleResize = () => {
  renderScale = 0.5;
  viewW = window.innerWidth;
  viewH = window.innerHeight;
  const canvas = bokehCanvasRef.value;
  if (canvas) {
    canvas.width = Math.max(1, Math.round(viewW * renderScale));
    canvas.height = Math.max(1, Math.round(viewH * renderScale));
    if (gl && !gl.isContextLost?.()) gl.viewport(0, 0, canvas.width, canvas.height);
  }
  if (IS_DEV && debugCanvasRef.value) {
    debugCanvasRef.value.width = Math.round(viewW);
    debugCanvasRef.value.height = Math.round(viewH);
    debugCtx = debugCanvasRef.value.getContext("2d");
  }
};

watch(
  () => props.debugMode,
  (val) => {
    toggleDebugOpen(IS_DEV ? val : false);
  },
);

let cachedNormColor = [248 / 255, 244 / 255, 238 / 255];
const syncBokehColor = () => {
  const [r, g, b] = parseColorRgb(
    props.effectConfig?.color ?? props.characterInfo?.bokehColor,
    [248, 244, 238],
  );
  cachedNormColor = [r / 255, g / 255, b / 255];
};
watch(
  () => [props.effectConfig?.color, props.characterInfo?.bokehColor],
  syncBokehColor,
  { immediate: true },
);

let loadToken = 0;
let isUnmounted = false;
let unsubDevBokeh = null;

watch(
  () => [props.characterSid, props.characterInfo, props.effectConfig],
  async () => {
    const token = ++loadToken;
    debugState.seed =
      Number(
        props.effectConfig?.seed ??
          props.characterInfo?.bokehSeed ??
          BOKEH_LAYER_CONFIG.seed,
      ) || 2026;
    for (const layerKey of ["large", "small"]) {
      for (const phaseKey of PHASES) {
        debugState.phaseSpacing[layerKey][phaseKey] = null;
        debugState.phaseShape[layerKey][phaseKey] = null;
      }
    }
    const isStale = () => isUnmounted || token !== loadToken;
    await loadMasksForCharacter(isStale);
    if (isStale()) return;
    loadManualPointsForCharacter();
    syncDebugScaleConfig();
    rebuildAllBokehPools();
  },
  { immediate: false },
);

watch(
  () => props.userConfig?.bokehRandomness,
  () => {
    rebuildAllBokehPools();
  },
);

const initBokehWebGL = (canvas) => {
  const glConfig = {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    powerPreference: "high-performance",
  };
  gl =
    canvas.getContext("webgl2", glConfig) ||
    canvas.getContext("webgl", glConfig);
  if (!gl || gl.isContextLost?.()) return false;
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0, 0, 0, 0);
  bokehRenderer = createWebGLBokehRenderer(gl);
  return Boolean(bokehRenderer);
};

const handleBokehContextLost = (e) => {
  e.preventDefault();
  isContextLost = true;
  lastTime = 0;
  if (bokehRenderer) {
    bokehRenderer.dispose();
    bokehRenderer = null;
  }
};

const handleBokehContextRestored = () => {
  if (isUnmounted) return;
  const canvas = bokehCanvasRef.value;
  if (!canvas) return;
  handleResize();
  if (initBokehWebGL(canvas)) {
    isContextLost = false;
    wasClearedWhenDisabled = false;
    lastTime = 0;
  }
};

onMounted(async () => {
  handleResize();
  const canvas = bokehCanvasRef.value;
  if (!canvas) return;
  canvas.addEventListener("webglcontextlost", handleBokehContextLost);
  canvas.addEventListener("webglcontextrestored", handleBokehContextRestored);
  if (!initBokehWebGL(canvas)) return;

  debugState.seed =
    Number(
      props.effectConfig?.seed ??
        props.characterInfo?.bokehSeed ??
        BOKEH_LAYER_CONFIG.seed,
    ) || 2026;
  const token = ++loadToken;
  const isStale = () => isUnmounted || token !== loadToken;
  window.addEventListener("resize", handleResize);
  await loadMasksForCharacter(isStale);
  if (isUnmounted) return;
  if (token === loadToken) {
    loadManualPointsForCharacter();
    syncDebugScaleConfig();
    rebuildAllBokehPools();
  }

  if (IS_DEV) {
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("pointerup", onDebugPointerUp);
    unsubDevBokeh = onDevJsonUpdate("bokeh.json", () => {
      debugState.crossLayerMinDist = null;
      syncBokehColor();
      syncDebugScaleConfig();
      rebuildAllBokehPools();
      flashStatus("Hot-reloaded bokeh.json");
    });
  }

  lastTime = 0;
});

onUnmounted(() => {
  isUnmounted = true;
  loadToken += 1;
  if (IS_DEV) {
    window.removeEventListener("keydown", handleKeyDown);
    window.removeEventListener("pointerup", onDebugPointerUp);
    unsubDevBokeh?.();
    unsubDevBokeh = null;
  }
  window.removeEventListener("resize", handleResize);
  const canvas = bokehCanvasRef.value;
  if (canvas) {
    canvas.removeEventListener("webglcontextlost", handleBokehContextLost);
    canvas.removeEventListener("webglcontextrestored", handleBokehContextRestored);
  }
  clearTimeout(statusTimer);
  if (bokehRenderer) {
    bokehRenderer.dispose();
    bokehRenderer = null;
  }
  if (gl) {
    if (!gl.isContextLost?.()) {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
    gl = null;
  }
});

defineExpose({
  tick: (now, delta) => renderFrame(now, delta),
});
</script>

<template>
  <div class="bokeh-layer-root">
    <canvas ref="bokehCanvasRef" class="bokeh-canvas"></canvas>

    <canvas
      v-if="IS_DEV"
      ref="debugCanvasRef"
      class="bokeh-debug-canvas"
      :class="{ 'is-interactive': debugState.open }"
      @pointerdown="onDebugPointerDown"
      @pointermove="onDebugPointerMove"
      @pointerleave="pointerCursor.visible = false"
      @wheel="onDebugWheel"
      @contextmenu.prevent
    ></canvas>

    <BokehDebugHud
      v-if="IS_DEV && debugState.open"
      :debug-state="debugState"
      :valid-point-counts="validPointCounts"
      :elapsed-time="elapsedTime"
      :get-layer-spacing="getActiveLayerPhaseSpacingValue"
      :get-layer-shape="getActiveLayerPhaseShapeValue"
      @close="toggleDebugOpen(false)"
      @set-view-scale="setDebugViewScale"
      @select-phase="selectMaskPhase"
      @spacing-input="onLayerPhaseSpacingInput"
      @set-shape="setLayerPhaseShape"
      @reset-spacing="resetLayerPhaseSpacing"
      @copy-mask-all="copyActiveMaskToAllPhases"
      @reset-mask-default="resetActiveMaskToDefault"
      @clear-mask="clearActiveMaskToBlack"
      @export-mask="exportActiveMaskPng"
      @save-mask="saveActiveMaskPng"
      @save-all-masks="saveAllMasksPng"
      @set-manual-mode="setManualMode"
      @clear-manual="clearManualPoints"
      @set-cross-layer-min-dist="setCrossLayerMinDist"
      @rebuild-pools="rebuildAllBokehPools"
      @step-seed="stepSeed"
      @reroll-seed="rerollSeed"
      @copy-json="copyBokehJsonConfig"
      @save-json="saveBokehJsonConfig"
      @set-size-scale="setDebugSizeScale"
      @set-opacity-scale="setDebugOpacityScale"
      @reset-phase-scales="resetActivePhaseScales"
    />
  </div>
</template>

<style scoped>
.bokeh-layer-root {
  position: fixed;
  inset: 0;
  z-index: 2;
  pointer-events: none;
}

.bokeh-canvas,
.bokeh-debug-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}

.bokeh-canvas {
  mix-blend-mode: screen;
}

.bokeh-debug-canvas.is-interactive {
  pointer-events: auto;
  cursor: none;
}
</style>
