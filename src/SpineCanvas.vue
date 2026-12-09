<script setup>
import { ref, reactive, computed, onMounted, onUnmounted, watch } from "vue";
import { createUnityPostProcessController } from "./js/unityPostProcess.js";
import BAClickFX from "./vendor/ba-click-fx/ba-click-fx.canvas2d.js";
import { clamp, loadFileBuffer, loadJsonCached } from "./js/effectUtils.js";
import BokehLayer from "./components/BokehLayer.vue";
import GlitterLayer from "./components/GlitterLayer.vue";

const props = defineProps(["currentPlay"]);

const IS_DEV = import.meta.env.DEV;

const canvasRef = ref(null);
const bokehLayerRef = ref(null);
const glitterLayerRef = ref(null);
let gl = null;
let shader = null;
const MASK_SOFTNESS = 0.35;
let softMask = null;
let batcher = null;
let skeletonRenderer = null;
let assetManager = null;
let animationFrameId = null;
let lastFrameTime = 0;
let renderScale = 1;
let postController = null;
const syncPostProcessToggles = () => {
  postController?.setEffectToggles?.({
    chromaticAberration: userConfig.ppChromaticAberration,
    colorAdjustments: userConfig.ppColorAdjustments,
    depthOfField: userConfig.ppDepthOfField,
    liftGammaGain: userConfig.ppLiftGammaGain,
    paniniProjection: userConfig.ppPaniniProjection,
  });
};
let baClickFx = null;
const baFxCanvasRef = ref(null);
const baClickFxPointer = { active: new Set() };
const destroyBaClickFx = () => {
  baClickFx?.destroy();
  baClickFx = null;
  baClickFxPointer.active.clear();
};
const syncBaClickFx = () => {
  const enabled =
    userConfig.baClickFx && !userConfig.editMode && !isEffectivelyPaused();
  baClickFx?.setPaused(!enabled, { clear: !enabled });
};
const createBaClickFx = () => {
  destroyBaClickFx();
  const canvas = baFxCanvasRef.value;
  if (!canvas || !userConfig.baClickFx) return;
  baClickFx = new BAClickFX({ target: canvas, autoLoop: false });
  baClickFx.resize(window.innerWidth, window.innerHeight, 1);
};
const handleBaClickResize = () =>
  baClickFx?.resize(window.innerWidth, window.innerHeight, 1);
const handleBaClickPointerDown = (event) => {
  if (
    !baClickFx ||
    !userConfig.baClickFx ||
    userConfig.editMode ||
    isEffectivelyPaused()
  )
    return;
  if (!userConfig.baClickFxClick && !userConfig.baClickFxTrail) return;
  if (!userConfig.baClickFxTrail) {
    if (userConfig.baClickFxClick) {
      baClickFx.boom(event.clientX, event.clientY);
      baClickFx.drawNow();
    }
    return;
  }
  baClickFx.pointerDown({
    x: event.clientX,
    y: event.clientY,
    pointerId: event.pointerId,
  });
  baClickFx.drawNow();
  baClickFxPointer.active.add(event.pointerId);
};
const handleBaClickPointerMove = (event) => {
  if (
    !baClickFx ||
    !userConfig.baClickFxTrail ||
    !baClickFxPointer.active.has(event.pointerId)
  )
    return;
  baClickFx.pointerMove({
    x: event.clientX,
    y: event.clientY,
    pointerId: event.pointerId,
  });
};
const handleBaClickPointerUp = (event) => {
  if (
    !baClickFx ||
    !userConfig.baClickFxTrail ||
    !baClickFxPointer.active.has(event.pointerId)
  )
    return;
  baClickFx.pointerUp(event.pointerId);
  baClickFxPointer.active.delete(event.pointerId);
};

// State yang dikirim ke BokehLayer.vue & GlitterLayer.vue
const bokehElapsedTime = ref(0);
const bokehDebugScale = ref(1);
const activeCharSid = ref("default");
const activeCharInfo = ref({});
const activeBokehConfig = ref({});
const activeGlitterConfig = ref({});

const spineAnimationDefaultMix = 0.2;
let isDragging = false;
let currentTouchBoneInfo = [];
let releasingTouchBone = null;
let appliedTouchOffset = { bone: null, dx: 0, dy: 0 };
let smoothedTouchOffset = { bone: null, dx: 0, dy: 0 };
const clearAppliedTouchOffset = () => {
  if (appliedTouchOffset.bone) {
    appliedTouchOffset.bone.x -= appliedTouchOffset.dx;
    appliedTouchOffset.bone.y -= appliedTouchOffset.dy;
    appliedTouchOffset.bone = null;
    appliedTouchOffset.dx = 0;
    appliedTouchOffset.dy = 0;
  }
};
let infoMap = null;
let bokehConfigMap = {};
let glitterConfigMap = {};
const resolveEffectConfig = (map, sid) =>
  map?.[sid] || map?.[String(sid)] || map?.default || {};
const syncActiveEffectConfigs = (sid) => {
  activeBokehConfig.value = resolveEffectConfig(bokehConfigMap, sid);
  activeGlitterConfig.value = resolveEffectConfig(glitterConfigMap, sid);
};
let disableTouchEvent = true;
let activeCharacter = null;
let characterLoadToken = 0;
let playRule = null;
let windowOriginalWidth = window.innerWidth;
let windowOriginalHeight = window.innerHeight;
const effectArea = ref(null);
const voiceRegion = "jp";
const IDLE_R_DELAY_MS = 15000;

const subtitleLines = ref([]);
let subtitleList = {};
let subtitleTimer = null;
let subtitleTypeInterval = null;
let subtitleTimerDeadline = 0;
let subtitleTimerRemainingMs = 0;
let subtitleTimerCallback = null;
let subtitleTimerPending = false;
let isTabHidden = document.hidden;
let isWpPaused = false;
let wasEffectivelyPaused = isTabHidden;
const isEffectivelyPaused = () => isTabHidden || isWpPaused;
const isPaused = ref(isEffectivelyPaused());
let currentTalkAnim = "";
let talkSessionCounter = 0;
let activeSubtitleSession = {
  sessionId: 0,
  animName: "",
  lastFile: "",
  lastTriggerAt: 0,
  linesHistory: [],
};

const DEFAULT_USER_CONFIG = {
  editMode: false,
  debugShowDragArea: false,
  bgmVolume: 0.1,
  voiceVolume: 0.3,
  l2dScale: 0.8,
  l2dOffsetX: 0,
  l2dOffsetY: 50,
  subtitleShow: true,
  subtitleSize: 24,
  subtitlePosX: 4.5,
  subtitlePosY: 11,
  subtitleColor: "#ffffff",
  baClickFx: true,
  baClickFxClick: true,
  baClickFxTrail: true,
  bokehShow: true,
  bokehOpacity: 1.0,
  bokehRandomness: 1.0,
  glitterShow: true,
  glitterOpacity: 1.0,
  ppChromaticAberration: true,
  ppColorAdjustments: true,
  ppDepthOfField: true,
  ppLiftGammaGain: true,
  ppPaniniProjection: false,
};

const maskLagOffset = reactive({
  x: 0,
  y: 0,
  scale: 1,
});

const EMPTY_OBJ = Object.freeze({});
const reusableMaskPhaseRule = {
  pan: true,
  zoom: true,
  absoluteZoom: false,
  zoomMultiplier: 1.0,
};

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

const resetCameraMaskTracker = () => {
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
  maskLagOffset.x = 0;
  maskLagOffset.y = 0;
  maskLagOffset.scale = 1;
};

const resolveCameraBone = (skeleton, charInfo = {}) => {
  if (!skeleton) return null;

  const explicitName = charInfo?.cameraBone || charInfo?.bones?.camera;
  if (explicitName) {
    const exact = skeleton.findBone(explicitName);
    if (exact) return exact;
    const lower = explicitName.toLowerCase();
    const matched = skeleton.data.bones.find(
      (b) => b.name.toLowerCase() === lower,
    );
    if (matched) return skeleton.findBone(matched.name);
  }

  const camBoneData = skeleton.data.bones.find((b) => /camera/i.test(b.name));
  return camBoneData ? skeleton.findBone(camBoneData.name) : null;
};

const resolvePanBone = (skeleton, camBone, charInfo = {}) => {
  if (!skeleton) return camBone || null;

  const explicitPan = charInfo?.panBone || charInfo?.bones?.pan;
  if (explicitPan) {
    const exact = skeleton.findBone(explicitPan);
    if (exact) return exact;
    const lower = explicitPan.toLowerCase();
    const matched = skeleton.data.bones.find(
      (b) => b.name.toLowerCase() === lower,
    );
    if (matched) return skeleton.findBone(matched.name);
  }

  for (const name of ["01_All_Layer", "All_Layer"]) {
    const found = skeleton.findBone(name);
    if (found) return found;
  }
  if (camBone) return camBone;
  return (
    skeleton.bones?.find((b) => /all_layer|camera/i.test(b.data.name)) || null
  );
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

const updateCameraMaskLag = (delta, charInfo = EMPTY_OBJ) => {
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
    maskLagOffset.x = 0;
    maskLagOffset.y = 0;
    maskLagOffset.scale = 1;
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
    maskLagOffset.x = 0;
    maskLagOffset.y = 0;
    maskLagOffset.scale = 1;
    cameraMaskTracker.initialized = true;
    return;
  }

  // Evaluasi fase timeline & animasi aktif dari info.json
  const trackCfg = charInfo?.maskCameraTrack || EMPTY_OBJ;
  if (activeCharacter?.hasStartedIdle && trackCfg.resetOnIdle === true) {
    if (
      maskLagOffset.x !== 0 ||
      maskLagOffset.y !== 0 ||
      maskLagOffset.scale !== 1
    ) {
      maskLagOffset.x = 0;
      maskLagOffset.y = 0;
      maskLagOffset.scale = 1;
    }
    return;
  }

  const timelineCfg =
    activeBokehConfig.value?.timeline || charInfo?.bokehTimeline || EMPTY_OBJ;
  const zoomStart = Number(timelineCfg.zoomStart ?? 4.5);
  const zoomEnd = Number(timelineCfg.zoomEnd ?? 15.5);
  const elapsed = bokehElapsedTime.value;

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

  // Pada fase afterZoom / Idle, atau jika pan & zoom keduanya mati: kunci mask di tengah layar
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
    maskLagOffset.x = 0;
    maskLagOffset.y = 0;
    maskLagOffset.scale = 1;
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
  const customScale = userConfig.l2dScale || DEFAULT_USER_CONFIG.l2dScale;

  const canvas = canvasRef.value;
  const canvasW = canvas ? canvas.width : windowOriginalWidth * renderScale;
  const canvasH = canvas ? canvas.height : windowOriginalHeight * renderScale;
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
    // Saat CUT: reset mask ke tengah layar (0, 0) & kunci anchor dunia baru
    cameraMaskTracker.anchorPanX = px;
    cameraMaskTracker.anchorPanY = py;
    cameraMaskTracker.anchorScaleX = sx;
    cameraMaskTracker.anchorScaleY = sy;
    cameraMaskTracker.cutSettleFrames = 2;
    maskLagOffset.x = 0;
    maskLagOffset.y = 0;
    maskLagOffset.scale = 1;
  } else if (cameraMaskTracker.cutSettleFrames > 0) {
    cameraMaskTracker.anchorPanX = px;
    cameraMaskTracker.anchorPanY = py;
    cameraMaskTracker.anchorScaleX = sx;
    cameraMaskTracker.anchorScaleY = sy;
    cameraMaskTracker.cutSettleFrames -= 1;
    maskLagOffset.x = 0;
    maskLagOffset.y = 0;
    maskLagOffset.scale = 1;
  } else {
    // Saat SMOOTH PAN / SMOOTH ZOOM: ikuti aturan pan & zoom per fase
    if (phaseRule.pan) {
      maskLagOffset.x =
        (px - cameraMaskTracker.anchorPanX) / Math.max(1, orthoWidth);
      maskLagOffset.y =
        -(py - cameraMaskTracker.anchorPanY) / Math.max(1, orthoHeight);
    } else {
      cameraMaskTracker.anchorPanX = px;
      cameraMaskTracker.anchorPanY = py;
      maskLagOffset.x = 0;
      maskLagOffset.y = 0;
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
      maskLagOffset.scale = clamp(scaledZoom, 0.4, 3.5);
    } else {
      cameraMaskTracker.anchorScaleX = sx;
      cameraMaskTracker.anchorScaleY = sy;
      maskLagOffset.scale = 1;
    }
  }

  cameraMaskTracker.prevPanX = px;
  cameraMaskTracker.prevPanY = py;
  cameraMaskTracker.prevScaleX = sx;
  cameraMaskTracker.prevScaleY = sy;
};

const userConfig = reactive({
  ...DEFAULT_USER_CONFIG,
});

const defaultSubtitlePos = {
  posX: DEFAULT_USER_CONFIG.subtitlePosX,
  posY: DEFAULT_USER_CONFIG.subtitlePosY,
};

const editBoxes = ref([]);
const editStatusText = ref("");
let activeEditAction = null;

const STORAGE_PREFIX = "ba_l2d_layout_";

const effectFadeAmount = ref(0);
let fadeAnimRafId = null;

const setEffectFadeAmount = (targetVal, durationSec = 0.2) => {
  if (fadeAnimRafId !== null) {
    cancelAnimationFrame(fadeAnimRafId);
    fadeAnimRafId = null;
  }
  const clampedTarget = clamp(Number(targetVal) || 0, 0, 1);
  const durMs = Math.max(0, (Number(durationSec) || 0) * 1000);
  const startVal = effectFadeAmount.value;

  if (durMs <= 16 || Math.abs(clampedTarget - startVal) < 0.001) {
    effectFadeAmount.value = clampedTarget;
    return;
  }

  const startTime = performance.now();
  const step = (now) => {
    const progress = clamp((now - startTime) / durMs, 0, 1);
    effectFadeAmount.value = startVal + (clampedTarget - startVal) * progress;
    if (progress < 1) {
      fadeAnimRafId = requestAnimationFrame(step);
    } else {
      effectFadeAmount.value = clampedTarget;
      fadeAnimRafId = null;
    }
  };
  fadeAnimRafId = requestAnimationFrame(step);
};

const getCharacterInfo = (sid) => {
  if (!infoMap) return {};
  if (sid !== undefined && sid !== null && infoMap[sid]) {
    return infoMap[sid];
  }
  return infoMap["default"] || {};
};

const matchSlotPattern = (slotName, pattern) => {
  if (!pattern || typeof pattern !== "string") return false;
  if (!pattern.includes("*")) {
    return slotName === pattern;
  }
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`^${escaped.replace(/\*/g, ".*")}$`, "i");
  return regex.test(slotName);
};

const getStorageKey = (character = activeCharacter) => {
  if (!character) return null;
  return `${STORAGE_PREFIX}${character.sid || character.resourceId}`;
};

const loadSavedLayout = (character) => {
  const key = getStorageKey(character);
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
};

const saveCurrentLayout = () => {
  if (!activeCharacter) return;
  const key = getStorageKey(activeCharacter);
  if (!key) return;

  const boundsRatio = {};
  Object.entries(activeCharacter.touchBounds).forEach(([actionKey, b]) => {
    if (!b || actionKey === "look") return;
    boundsRatio[actionKey] = [
      Number((b[0] / windowOriginalWidth).toFixed(4)),
      Number((b[1] / windowOriginalHeight).toFixed(4)),
      Number(((b[2] || 0) / windowOriginalWidth).toFixed(4)),
      Number(((b[3] || 0) / windowOriginalHeight).toFixed(4)),
      Number((b[4] || 0).toFixed(4)),
    ];
  });

  const payload = {
    bounds: boundsRatio,
    subtitle: {
      posX: Number(userConfig.subtitlePosX.toFixed(2)),
      posY: Number(userConfig.subtitlePosY.toFixed(2)),
    },
  };

  try {
    localStorage.setItem(key, JSON.stringify(payload));
  } catch (_) {}
};

const resetCharacterLayout = () => {
  if (!activeCharacter) return;
  const key = getStorageKey(activeCharacter);
  if (key) {
    localStorage.removeItem(key);
  }
  userConfig.subtitlePosX = defaultSubtitlePos.posX;
  userConfig.subtitlePosY = defaultSubtitlePos.posY;
  activeCharacter.updateTransformAndBounds();
  syncEditBoxes();
  flashEditStatus("Hitbox & subtitle reset");
};

const copyBoundsConfig = async () => {
  if (!activeCharacter) return;
  const keyMap = {
    pat1: "pat1Bounds",
    pat2: "pat2Bounds",
    talk: "talkBounds",
    cheek: "cheekBounds",
  };
  const output = {};
  Object.entries(activeCharacter.touchBounds).forEach(([actionKey, b]) => {
    if (!b || actionKey === "look" || !activeCharacter.touchBoneMap[actionKey])
      return;
    const targetKey = keyMap[actionKey] || `${actionKey}Bounds`;
    output[targetKey] = [
      Number((b[0] / windowOriginalWidth).toFixed(4)),
      Number((b[1] / windowOriginalHeight).toFixed(4)),
      Number(((b[2] || 0) / windowOriginalWidth).toFixed(4)),
      Number(((b[3] || 0) / windowOriginalHeight).toFixed(4)),
      Number((b[4] || 0).toFixed(4)),
    ];
  });

  const jsonSnippet = JSON.stringify(output, null, 2);
  try {
    await navigator.clipboard.writeText(jsonSnippet);
    flashEditStatus("Copied info.json bounds!");
  } catch (_) {
    const textarea = document.createElement("textarea");
    textarea.value = jsonSnippet;
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    document.body.removeChild(textarea);
    flashEditStatus("Copied info.json bounds!");
  }
};

let statusTimer = null;
const flashEditStatus = (msg) => {
  clearTimeout(statusTimer);
  editStatusText.value = msg;
  statusTimer = setTimeout(() => {
    editStatusText.value = "";
  }, 2500);
};

const syncEditBoxes = () => {
  if (!userConfig.editMode || !activeCharacter) {
    editBoxes.value = [];
    return;
  }

  const colors = {
    pat1: "rgba(0, 220, 90, 0.35)",
    pat2: "rgba(0, 200, 170, 0.35)",
    talk: "rgba(255, 70, 70, 0.35)",
    cheek: "rgba(245, 200, 0, 0.35)",
  };
  const labels = {
    pat1: "PAT 1",
    pat2: "PAT 2",
    talk: "TALK",
    cheek: "CHEEK",
  };

  const list = [];
  Object.entries(activeCharacter.touchBoneMap).forEach(([key, value]) => {
    if (key === "look") return;
    const b = activeCharacter.touchBounds[key];
    if (!value || !b) return;
    list.push({
      key,
      label: `${labels[key] || key.toUpperCase()} (${value.bone.data.name})`,
      left: value.point.x - b[0] + (b[2] || 0),
      top: value.point.y - b[1] + (b[3] || 0),
      width: b[0] * 2,
      height: b[1] * 2,
      angle: b[4] || 0,
      color: colors[key] || "rgba(255, 255, 255, 0.3)",
    });
  });
  editBoxes.value = list;
};

const onEditPointerDown = (e, targetType, key, mode = "move") => {
  if (!userConfig.editMode || !activeCharacter) return;
  e.preventDefault();
  e.stopPropagation();

  if (targetType === "hitbox") {
    const value = activeCharacter.touchBoneMap[key];
    const b = activeCharacter.touchBounds[key];
    if (!value || !b) return;
    activeEditAction = {
      targetType,
      key,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      centerX: value.point.x + (b[2] || 0),
      centerY: value.point.y + (b[3] || 0),
      origHalfW: b[0],
      origHalfH: b[1],
      origOffX: b[2] || 0,
      origOffY: b[3] || 0,
      origAngle: b[4] || 0,
    };
  } else if (targetType === "subtitle" && mode === "move") {
    activeEditAction = {
      targetType,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      origPosX: userConfig.subtitlePosX,
      origPosY: userConfig.subtitlePosY,
    };
  }

  window.addEventListener("pointermove", onEditPointerMove);
  window.addEventListener("pointerup", onEditPointerUp);
};

const onEditPointerMove = (e) => {
  if (!activeEditAction || !activeCharacter) return;
  const dx = e.clientX - activeEditAction.startX;
  const dy = e.clientY - activeEditAction.startY;

  if (activeEditAction.targetType === "hitbox") {
    const b = activeCharacter.touchBounds[activeEditAction.key];
    if (!b) return;
    if (activeEditAction.mode === "move") {
      b[2] = activeEditAction.origOffX + dx;
      b[3] = activeEditAction.origOffY + dy;
    } else if (activeEditAction.mode === "resize") {
      const angle = activeEditAction.origAngle;
      const cos = Math.cos(-angle);
      const sin = Math.sin(-angle);
      const localDx = dx * cos - dy * sin;
      const localDy = dx * sin + dy * cos;
      b[0] = Math.max(12, activeEditAction.origHalfW + localDx / 2);
      b[1] = Math.max(12, activeEditAction.origHalfH + localDy / 2);
    } else if (activeEditAction.mode === "rotate") {
      let angle =
        Math.atan2(
          e.clientY - activeEditAction.centerY,
          e.clientX - activeEditAction.centerX,
        ) +
        Math.PI / 2;
      while (angle > Math.PI) angle -= Math.PI * 2;
      while (angle < -Math.PI) angle += Math.PI * 2;
      if (Math.abs(angle) < 0.03) angle = 0;
      b[4] = angle;
    }
    syncEditBoxes();
  } else if (
    activeEditAction.targetType === "subtitle" &&
    activeEditAction.mode === "move"
  ) {
    const nextX = activeEditAction.origPosX + (dx / windowOriginalWidth) * 100;
    const nextY = activeEditAction.origPosY - (dy / windowOriginalHeight) * 100;
    userConfig.subtitlePosX = clamp(nextX, 0, 90);
    userConfig.subtitlePosY = clamp(nextY, 0, 90);
  }
};

const onEditPointerUp = () => {
  if (activeEditAction) {
    saveCurrentLayout();
    activeEditAction = null;
  }
  window.removeEventListener("pointermove", onEditPointerMove);
  window.removeEventListener("pointerup", onEditPointerUp);
};

const onEditHitboxWheel = (e, key) => {
  if (!userConfig.editMode || !activeCharacter) return;
  e.preventDefault();
  const b = activeCharacter.touchBounds[key];
  if (!b) return;

  if (e.shiftKey) {
    const step = e.deltaY < 0 ? -0.05 : 0.05;
    let angle = (b[4] || 0) + step;
    while (angle > Math.PI) angle -= Math.PI * 2;
    while (angle < -Math.PI) angle += Math.PI * 2;
    if (Math.abs(angle) < 0.03) angle = 0;
    b[4] = angle;
  } else {
    const delta = e.deltaY < 0 ? 1.06 : 0.94;
    b[0] = Math.max(12, b[0] * delta);
    b[1] = Math.max(12, b[1] * delta);
  }
  syncEditBoxes();
  saveCurrentLayout();
};

const parseWeColor = (weColorStr) => {
  if (!weColorStr || typeof weColorStr !== "string")
    return DEFAULT_USER_CONFIG.subtitleColor;
  const parts = weColorStr.trim().split(/\s+/).map(Number);
  if (parts.length >= 3 && parts.every((n) => !Number.isNaN(n))) {
    const [r, g, b] = parts.map((v) => Math.round(clamp(v, 0, 1) * 255));
    return `rgb(${r}, ${g}, ${b})`;
  }
  return weColorStr;
};

const subtitleWrapperStyle = computed(() => ({
  left: `${userConfig.subtitlePosX}%`,
  bottom: `${userConfig.subtitlePosY}%`,
  maxWidth: `${Math.max(20, 100 - userConfig.subtitlePosX * 2)}vw`,
  minHeight: `${Math.ceil(userConfig.subtitleSize * 1.42 * 2 + 16)}px`,
}));

const subtitleTextStyle = computed(() => ({
  fontSize: `${userConfig.subtitleSize}px`,
  color: userConfig.subtitleColor,
}));

const displayedSubtitleLines = computed(() => {
  const activeLines = subtitleLines.value
    .map((line) => line.displayed)
    .filter(Boolean);
  if (userConfig.editMode && activeLines.length === 0) {
    return [
      "You waited for me, Sensei!",
      "I can't believe you really kept waiting for me here...",
    ];
  }
  return activeLines;
});

const clearSubtitleTimers = () => {
  if (subtitleTypeInterval !== null) {
    clearInterval(subtitleTypeInterval);
    subtitleTypeInterval = null;
  }
  if (subtitleTimer !== null) {
    clearTimeout(subtitleTimer);
    subtitleTimer = null;
  }
  subtitleTimerDeadline = 0;
  subtitleTimerRemainingMs = 0;
  subtitleTimerCallback = null;
  subtitleTimerPending = false;
};

const startSubtitleTimer = (delayMs, callback) => {
  if (subtitleTimer !== null) {
    clearTimeout(subtitleTimer);
    subtitleTimer = null;
  }
  subtitleTimerCallback = callback;
  const ms = Math.max(0, delayMs);
  if (isEffectivelyPaused()) {
    subtitleTimerRemainingMs = ms;
    subtitleTimerDeadline = 0;
    subtitleTimerPending = true;
    return;
  }
  subtitleTimerRemainingMs = 0;
  subtitleTimerPending = false;
  subtitleTimerDeadline = Date.now() + ms;
  subtitleTimer = setTimeout(() => {
    subtitleTimer = null;
    subtitleTimerDeadline = 0;
    subtitleTimerRemainingMs = 0;
    subtitleTimerPending = false;
    const cb = subtitleTimerCallback;
    subtitleTimerCallback = null;
    cb?.();
  }, ms);
};

const pauseSubtitleTimer = () => {
  if (subtitleTimer !== null) {
    clearTimeout(subtitleTimer);
    subtitleTimer = null;
    subtitleTimerRemainingMs = Math.max(0, subtitleTimerDeadline - Date.now());
    subtitleTimerDeadline = 0;
    subtitleTimerPending = true;
  }
};

const resumeSubtitleTimer = () => {
  if (
    subtitleTimer === null &&
    subtitleTimerCallback &&
    subtitleTimerPending
  ) {
    const cb = subtitleTimerCallback;
    const rem = subtitleTimerRemainingMs;
    subtitleTimerRemainingMs = 0;
    subtitleTimerPending = false;
    startSubtitleTimer(rem, cb);
  }
};

const syncPauseState = () => {
  const paused = isEffectivelyPaused();
  if (paused === wasEffectivelyPaused) return;
  wasEffectivelyPaused = paused;
  isPaused.value = paused;
  lastFrameTime = 0;
  postController?.setPaused?.(paused);
  if (paused) {
    activeCharacter?.pauseActiveVoice();
    if (activeCharacter?.bgmContext?.state === "running") {
      activeCharacter.bgmContext.suspend().catch(() => {});
    }
    if (activeCharacter) {
      clearTimeout(activeCharacter.idleRTimer);
      activeCharacter.idleRTimer = null;
    }
    pauseSubtitleTimer();
  } else {
    activeCharacter?.resumeActiveVoice();
    if (activeCharacter?.bgmContext?.state === "suspended") {
      activeCharacter.bgmContext.resume().catch(() => {});
    }
    if (
      activeCharacter?.hasStartedIdle &&
      !activeCharacter.isIdleRPlaying &&
      !currentTalkAnim &&
      !isDragging
    ) {
      activeCharacter.startIdleRTimer();
    }
    resumeSubtitleTimer();
  }
  syncBaClickFx();
};

const clearSubtitle = () => {
  clearSubtitleTimers();
  subtitleLines.value = [];
  activeSubtitleSession = {
    sessionId: 0,
    animName: "",
    lastFile: "",
    lastTriggerAt: 0,
    linesHistory: [],
  };
};

const formatSubtitleLine = (text) => {
  return String(text ?? "")
    .replace(/\\n/g, "\n")
    .replace(/\r\n?/g, "\n")
    .trim()
    .replace(/^[—-]\s*/, "");
};

const showSubtitle = (entryOrText, options = {}) => {
  if (!entryOrText) {
    clearSubtitle();
    return;
  }

  const entry =
    typeof entryOrText === "string" ? { subtitle: entryOrText } : entryOrText;
  const formattedText = formatSubtitleLine(entry?.subtitle);
  if (!formattedText) {
    clearSubtitle();
    return;
  }

  const sessionId =
    options.sessionId ?? activeSubtitleSession.sessionId ?? talkSessionCounter;
  const animName = (options.animName || entry.anim || "")
    .replace(/_[AM]$/i, "")
    .toLowerCase();
  const fileName = (options.fileName || entry.file || "").toLowerCase();
  const audioDurationMs =
    Number.isFinite(options.audioDurationMs) && options.audioDurationMs > 0
      ? options.audioDurationMs
      : null;
  const charSpeedMs = clamp(
    Number(entry.charSpeedMs) > 0 ? Number(entry.charSpeedMs) : 28,
    10,
    120,
  );

  const now = performance.now();
  if (
    fileName &&
    activeSubtitleSession.sessionId === sessionId &&
    activeSubtitleSession.lastFile === fileName &&
    now - activeSubtitleSession.lastTriggerAt < 500
  ) {
    return;
  }

  const isDifferentSession = sessionId !== activeSubtitleSession.sessionId;
  const isNewTalkAnim =
    Boolean(animName) &&
    Boolean(activeSubtitleSession.animName) &&
    animName !== activeSubtitleSession.animName;
  const isSameSession = !isDifferentSession && !isNewTalkAnim;

  if (
    isSameSession &&
    activeSubtitleSession.linesHistory.length === 1 &&
    activeSubtitleSession.linesHistory[0] === formattedText &&
    entry.append !== true
  ) {
    return;
  }

  const canAppend =
    !entry.reset &&
    isSameSession &&
    activeSubtitleSession.linesHistory.length === 1 &&
    (entry.append === true || Boolean(fileName) || Boolean(animName));

  clearSubtitleTimers();

  if (canAppend) {
    if (subtitleLines.value.length >= 1) {
      const line1 = subtitleLines.value[0];
      if (line1.displayed !== line1.full) {
        line1.displayed = line1.full;
      }
      if (subtitleLines.value.length === 1) {
        subtitleLines.value.push({
          full: formattedText,
          displayed: formattedText.slice(0, 1),
        });
      } else {
        subtitleLines.value[1].full = formattedText;
        subtitleLines.value[1].displayed = formattedText.slice(0, 1);
      }
    } else {
      const line1Full = activeSubtitleSession.linesHistory[0];
      subtitleLines.value.push(
        { full: line1Full, displayed: line1Full },
        { full: formattedText, displayed: formattedText.slice(0, 1) },
      );
    }
    const line1Full = subtitleLines.value[0].full;
    activeSubtitleSession = {
      sessionId,
      animName: animName || activeSubtitleSession.animName,
      lastFile: fileName || activeSubtitleSession.lastFile,
      lastTriggerAt: now,
      linesHistory: [line1Full, formattedText],
    };
  } else {
    subtitleLines.value = [
      { full: formattedText, displayed: formattedText.slice(0, 1) },
    ];
    activeSubtitleSession = {
      sessionId,
      animName,
      lastFile: fileName,
      lastTriggerAt: now,
      linesHistory: [formattedText],
    };
  }

  const targetLineIndex = subtitleLines.value.length - 1;
  let charIndex = 1;
  let typingElapsedMs = 0;

  const hideSessionId = sessionId;
  const scheduleAutoHide = () => {
    const holdMs = audioDurationMs
      ? Math.max(1500, audioDurationMs - typingElapsedMs + 800)
      : 4800;
    startSubtitleTimer(holdMs, () => {
      // Keep first line alive across append gap in same Talk session.
      if (
        currentTalkAnim ||
        (hideSessionId !== 0 &&
          activeSubtitleSession.sessionId === hideSessionId)
      ) {
        return;
      }
      subtitleLines.value = [];
    });
  };

  if (charIndex >= formattedText.length) {
    scheduleAutoHide();
    return;
  }

  subtitleTypeInterval = setInterval(() => {
    if (isEffectivelyPaused()) return;
    charIndex += 1;
    typingElapsedMs += charSpeedMs;
    const currentLines = subtitleLines.value;
    if (!currentLines[targetLineIndex]) {
      clearSubtitleTimers();
      return;
    }
    currentLines[targetLineIndex].displayed = formattedText.slice(0, charIndex);

    if (charIndex >= formattedText.length) {
      clearInterval(subtitleTypeInterval);
      subtitleTypeInterval = null;
      scheduleAutoHide();
    }
  }, charSpeedMs);
};

const findSubtitleEntry = ({ animName = "", fileName = "" }) => {
  const charSubs = Array.isArray(subtitleList)
    ? subtitleList
    : subtitleList?.[activeCharacter?.sid] ||
      subtitleList?.[activeCharacter?.resourceId] ||
      subtitleList?.["default"] ||
      [];

  const normalizedAnim = animName.replace(/_[AM]$/i, "").toLowerCase();
  const normalizedFile = fileName.toLowerCase();

  if (normalizedAnim && normalizedFile) {
    const exactMatch = charSubs.find(
      (item) =>
        item.anim?.replace(/_[AM]$/i, "").toLowerCase() === normalizedAnim &&
        item.file?.toLowerCase() === normalizedFile,
    );
    if (exactMatch) return exactMatch;
  }

  if (normalizedFile) {
    const fileMatch = charSubs.find(
      (item) => item.file?.toLowerCase() === normalizedFile,
    );
    if (fileMatch) return fileMatch;
  }

  if (normalizedAnim) {
    const animMatches = charSubs.filter(
      (item) =>
        item.anim?.replace(/_[AM]$/i, "").toLowerCase() === normalizedAnim,
    );
    if (animMatches.length === 1) return animMatches[0];
  }

  return null;
};

class CharacterObject {
  constructor(data) {
    this.resourceId = data.resourceId;
    this.sid = data.sid;
    this.spineStudent = null;
    this.spineScenes = {};
    this.sortedLayers = [];
    this.touchBoneMap = {};
    this.talkSentences = [];
    this.currentSentenceIndex = 0;
    this.touchBounds = {};
    this.bgmContext = null;
    this.bgmGainNode = null;
    this.bgmSourceNode = null;
    this.bgmBuffer = null;
    this.isBgmPlaying = false;
    if (this._unlockAudioHandler) {
      window.removeEventListener("pointerdown", this._unlockAudioHandler);
      window.removeEventListener("keydown", this._unlockAudioHandler);
      this._unlockAudioHandler = null;
    }
    this.voiceAudioMap = {};
    this.activeVoiceAudio = null;
    this.voicePausedBySystem = false;
    this.playRule = null;
    this.voiceRedirect = data.voice;
    this.currentPatType = "pat2";
    this.idleRTimer = null;
    this.scheduledEffects = [];
    this.activeFadeTransition = null;
    this.hasStartedIdle = false;
    this.isIdleRPlaying = false;
    this.lastIdleRPoolIndex = -1;
    this._destroyed = false;
  }
  rebuildSortedLayers() {
    const layers = [];
    if (this.spineScenes) {
      for (const scene of Object.values(this.spineScenes)) {
        if (scene) layers.push(scene);
      }
    }
    if (this.spineStudent) {
      layers.push(this.spineStudent);
    }
    layers.sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
    this.sortedLayers = layers;
  }
  destroy() {
    this._destroyed = true;
    clearTimeout(this.idleRTimer);
    this.idleRTimer = null;
    clearAppliedTouchOffset();
    releasingTouchBone = null;
    smoothedTouchOffset.bone = null;
    smoothedTouchOffset.dx = 0;
    smoothedTouchOffset.dy = 0;
    this.scheduledEffects = [];
    this.activeFadeTransition = null;
    currentTalkAnim = "";
    clearSubtitle();
    this.sortedLayers = [];
    if (this.spineStudent) {
      this.spineStudent.state?.clearListeners?.();
      this.spineStudent = null;
    }
    if (this.spineScenes) {
      Object.values(this.spineScenes).forEach((spineObject) => {
        spineObject?.state?.clearListeners?.();
      });
      this.spineScenes = {};
    }
    if (this.bgmSourceNode) {
      try {
        this.bgmSourceNode.stop();
      } catch (_) {}
      this.bgmSourceNode.disconnect();
      this.bgmSourceNode = null;
    }
    if (this.bgmContext && this.bgmContext.state !== "closed") {
      this.bgmContext.close().catch(() => {});
    }
    this.bgmContext = null;
    this.bgmGainNode = null;
    this.bgmBuffer = null;
    this.isBgmPlaying = false;
    if (this._unlockAudioHandler) {
      window.removeEventListener("pointerdown", this._unlockAudioHandler);
      window.removeEventListener("keydown", this._unlockAudioHandler);
      this._unlockAudioHandler = null;
    }
    Object.values(this.voiceAudioMap).forEach((audio) => {
      if (audio) {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      }
    });
    this.voiceAudioMap = {};
    this.activeVoiceAudio = null;
    this.voicePausedBySystem = false;
  }
  pauseActiveVoice() {
    if (this._destroyed) return;
    const audio = this.activeVoiceAudio;
    if (audio && !audio.paused && !audio.ended) {
      audio.pause();
      this.voicePausedBySystem = true;
    }
  }
  resumeActiveVoice() {
    if (this._destroyed) return;
    const audio = this.activeVoiceAudio;
    if (this.voicePausedBySystem && currentTalkAnim && audio && !audio.ended) {
      this.voicePausedBySystem = false;
      audio.play().catch(() => {});
    } else {
      this.voicePausedBySystem = false;
    }
  }
  playBgm() {
    if (!this.bgmBuffer || this.isBgmPlaying) return;
    if (!this.bgmContext) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.bgmContext = new AudioCtx();
    }

    this.bgmGainNode = this.bgmContext.createGain();
    this.bgmGainNode.gain.value = clamp(
      userConfig.bgmVolume ?? DEFAULT_USER_CONFIG.bgmVolume,
      0,
      1,
    );
    this.bgmGainNode.connect(this.bgmContext.destination);

    this.bgmSourceNode = this.bgmContext.createBufferSource();
    this.bgmSourceNode.buffer = this.bgmBuffer;
    this.bgmSourceNode.loop = true;
    this.bgmSourceNode.connect(this.bgmGainNode);
    this.bgmSourceNode.start(0);
    this.isBgmPlaying = true;

    if (isEffectivelyPaused()) {
      this.bgmContext.suspend().catch(() => {});
    } else if (this.bgmContext.state === "suspended") {
      this.bgmContext.resume().catch(() => {});
      if (this._unlockAudioHandler) {
        window.removeEventListener("pointerdown", this._unlockAudioHandler);
        window.removeEventListener("keydown", this._unlockAudioHandler);
      }
      this._unlockAudioHandler = () => {
        if (!isEffectivelyPaused() && this.bgmContext?.state === "suspended") {
          this.bgmContext.resume().catch(() => {});
        }
        window.removeEventListener("pointerdown", this._unlockAudioHandler);
        window.removeEventListener("keydown", this._unlockAudioHandler);
        this._unlockAudioHandler = null;
      };
      window.addEventListener("pointerdown", this._unlockAudioHandler);
      window.addEventListener("keydown", this._unlockAudioHandler);
    }
  }
  updateAudioVolumes() {
    if (this.bgmGainNode) {
      this.bgmGainNode.gain.value = clamp(
        userConfig.bgmVolume ?? DEFAULT_USER_CONFIG.bgmVolume,
        0,
        1,
      );
    }
    Object.values(this.voiceAudioMap).forEach((audio) => {
      if (audio) {
        audio.volume = clamp(
          userConfig.voiceVolume ?? DEFAULT_USER_CONFIG.voiceVolume,
          0,
          1,
        );
      }
    });
  }
  startIdleRTimer() {
    clearTimeout(this.idleRTimer);
    if (!this.hasStartedIdle || userConfig.editMode) return;

    const idleRule = this.playRule?.idle_r;
    let delayMs = IDLE_R_DELAY_MS;
    if (
      Array.isArray(idleRule?.delayMs) &&
      idleRule.delayMs.length === 2 &&
      typeof idleRule.delayMs[0] === "number" &&
      Number.isFinite(idleRule.delayMs[0]) &&
      typeof idleRule.delayMs[1] === "number" &&
      Number.isFinite(idleRule.delayMs[1])
    ) {
      const lo = Math.min(idleRule.delayMs[0], idleRule.delayMs[1]);
      const hi = Math.max(idleRule.delayMs[0], idleRule.delayMs[1]);
      delayMs = Math.round(lo + Math.random() * (hi - lo));
    }

    this.idleRTimer = setTimeout(() => {
      if (
        this._destroyed ||
        isDragging ||
        currentTouchBoneInfo.length > 0 ||
        disableTouchEvent ||
        userConfig.editMode ||
        isEffectivelyPaused()
      ) {
        return;
      }

      const rule = this.playRule?.idle_r;
      if (Array.isArray(rule?.pool) && rule.pool.length > 0) {
        const candidates = [];
        let totalWeight = 0;
        for (let i = 0; i < rule.pool.length; i++) {
          if (rule.pool.length > 1 && i === this.lastIdleRPoolIndex) continue;
          const entry = rule.pool[i];
          if (!entry?.main) continue;
          const weight = Number(entry.weight) > 0 ? Number(entry.weight) : 1;
          candidates.push({ index: i, main: entry.main, weight });
          totalWeight += weight;
        }
        if (candidates.length === 0) return;
        let r = Math.random() * totalWeight;
        let picked = candidates[candidates.length - 1];
        for (const c of candidates) {
          r -= c.weight;
          if (r <= 0) {
            picked = c;
            break;
          }
        }
        this.lastIdleRPoolIndex = picked.index;
        this._spinePlayAnimation(picked.main, "idle_r");
        this.isIdleRPlaying = true;
      } else if (rule?.main) {
        this._spinePlayAnimation(rule.main, "idle_r");
        this.isIdleRPlaying = true;
      }
    }, delayMs);
  }
  stopIdleR() {
    clearTimeout(this.idleRTimer);
    if (this.spineStudent) {
      if (this.isIdleRPlaying || this.spineStudent.state.getCurrent(3)) {
        this.spineStudent.state.setEmptyAnimation(3, 0.1);
      }
      this.isIdleRPlaying = false;
    }
  }
  async _spineObjectCreate(resourceName) {
    const skelPath = `./${resourceName}.skel`;
    const atlasPath = `./${resourceName}.atlas`;

    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        if (this._destroyed || !assetManager || !gl) {
          settled = true;
          resolve();
          return;
        }
        if (assetManager.isLoadingComplete()) {
          settled = true;
          if (assetManager.hasErrors && assetManager.hasErrors()) {
            const errors = assetManager.getErrors
              ? assetManager.getErrors()
              : {};
            reject(
              new Error(
                `Gagal memuat aset Spine ${resourceName}: ${JSON.stringify(errors)}`,
              ),
            );
          } else {
            resolve();
          }
        }
      };
      const onError = (path, msg) => {
        if (settled) return;
        settled = true;
        reject(new Error(`Gagal memuat aset Spine ${path}: ${msg}`));
      };

      assetManager.loadBinary(skelPath, finish, onError);
      assetManager.loadTextureAtlas(atlasPath, finish, onError);

      if (assetManager.isLoadingComplete()) {
        finish();
      }
    });

    if (this._destroyed || !assetManager || !gl) return null;

    const atlas = assetManager.get(atlasPath);
    const isPma = Boolean(atlas?.pages?.some((p) => p.pma));
    const isWebGL2 =
      typeof WebGL2RenderingContext !== "undefined" &&
      gl instanceof WebGL2RenderingContext;
    for (const page of atlas.pages) {
      if (page.texture && page.texture.texture) {
        const isPot =
          page.width > 0 &&
          page.height > 0 &&
          (page.width & (page.width - 1)) === 0 &&
          (page.height & (page.height - 1)) === 0;
        if (isWebGL2 || isPot) {
          gl.bindTexture(gl.TEXTURE_2D, page.texture.texture);
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(
            gl.TEXTURE_2D,
            gl.TEXTURE_MIN_FILTER,
            gl.LINEAR_MIPMAP_LINEAR,
          );
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        }
      }
    }
    const atlasLoader = new spine.AtlasAttachmentLoader(atlas);
    const skeletonBinary = new spine.SkeletonBinary(atlasLoader);
    const skeletonData = skeletonBinary.readSkeletonData(
      assetManager.get(skelPath),
    );
    const skeleton = new spine.Skeleton(skeletonData);
    const stateData = new spine.AnimationStateData(skeletonData);
    stateData.defaultMix = spineAnimationDefaultMix;
    const state = new spine.AnimationState(stateData);

    skeleton.setToSetupPose();
    if (spine.Physics) {
      skeleton.updateWorldTransform(spine.Physics.reset);
    } else {
      skeleton.updateWorldTransform();
    }

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    const vertices = [];

    for (let i = 0; i < skeleton.slots.length; i++) {
      const slot = skeleton.slots[i];
      if (!slot.bone.active) continue;
      const attachment = slot.getAttachment();
      if (!attachment) continue;

      let vertsLength = 0;
      if (attachment instanceof spine.RegionAttachment) {
        vertsLength = 8;
        attachment.computeWorldVertices(slot, vertices, 0, 2);
      } else if (attachment instanceof spine.MeshAttachment) {
        vertsLength = attachment.worldVerticesLength;
        attachment.computeWorldVertices(slot, 0, vertsLength, vertices, 0, 2);
      } else if (
        attachment instanceof spine.ClippingAttachment ||
        attachment instanceof spine.BoundingBoxAttachment
      ) {
        vertsLength = attachment.worldVerticesLength;
        attachment.computeWorldVertices(slot, 0, vertsLength, vertices, 0, 2);
      }

      for (let v = 0; v < vertsLength; v += 2) {
        const vx = vertices[v];
        const vy = vertices[v + 1];
        if (vx < minX) minX = vx;
        if (vy < minY) minY = vy;
        if (vx > maxX) maxX = vx;
        if (vy > maxY) maxY = vy;
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
      const offset = new spine.Vector2();
      const size = new spine.Vector2();
      skeleton.getBounds(offset, size, []);
      minX = offset.x;
      minY = offset.y;
      maxX = offset.x + size.x;
      maxY = offset.y + size.y;
    }

    const boundsWidth = maxX - minX;
    const boundsHeight = maxY - minY;

    const drawOrder = skeleton.drawOrder;
    const bgMaskIdx = drawOrder.findIndex(
      (s) => s.data.name === "BG_Clipping_area",
    );
    const chaMaskIdx = drawOrder.findIndex(
      (s) => s.data.name === "Cha_Clipping_area",
    );
    let stencilMask = null;
    if (bgMaskIdx >= 0 && chaMaskIdx >= 0) {
      let bgLightStart = -1;
      let bgLightEnd = -1;
      let chaLightStart = -1;
      let chaLightEnd = -1;
      for (let i = 0; i < bgMaskIdx; i++) {
        const name = drawOrder[i].data.name;
        if (name.startsWith("BG_Tank_Light_01_")) {
          if (bgLightStart < 0) bgLightStart = i;
          bgLightEnd = i;
        } else if (name.startsWith("light_")) {
          if (chaLightStart < 0) chaLightStart = i;
          chaLightEnd = i;
        }
      }
      if (
        bgLightStart >= 0 &&
        bgLightEnd >= bgLightStart &&
        chaLightStart >= 0 &&
        chaLightEnd >= chaLightStart
      ) {
        stencilMask = {
          bgMaskIdx,
          chaMaskIdx,
          bgLightStart,
          bgLightEnd,
          chaLightStart,
          chaLightEnd,
          scratchOrder: [],
        };
      }
    }

    const spineObject = {
      skeleton,
      state,
      isPma,
      stencilMask,
      bounds: {
        x: minX,
        y: minY,
        width: boundsWidth,
        height: boundsHeight,
      },
      mvp: new spine.Matrix4(),
      zIndex: 0,
      visible: true,
      beforeUpdateWorldTransforms: null,
      cssScale: 1,
      localCenterX: minX + boundsWidth / 2,
      localCenterY: minY + boundsHeight / 2,
    };
    this._spineResize(spineObject);
    return spineObject;
  }
  _spineResize(spineObject) {
    const canvas = canvasRef.value;
    const canvasW = canvas ? canvas.width : windowOriginalWidth * renderScale;
    const canvasH = canvas ? canvas.height : windowOriginalHeight * renderScale;
    if (canvasW <= 0 || canvasH <= 0) return;

    const customScale = userConfig.l2dScale || DEFAULT_USER_CONFIG.l2dScale;
    const l2dOffsetX = userConfig.l2dOffsetX ?? DEFAULT_USER_CONFIG.l2dOffsetX;
    const l2dOffsetY = userConfig.l2dOffsetY ?? DEFAULT_USER_CONFIG.l2dOffsetY;

    const skelData = spineObject.skeleton.data;
    const isCompactHeader =
      skelData.width > 100 &&
      skelData.height > 100 &&
      skelData.width <= 2560 &&
      skelData.height <= 1600;

    const baseWidth = isCompactHeader ? skelData.width : 2560;
    const baseHeight = isCompactHeader ? skelData.height : 1600;
    const localCenterX = isCompactHeader ? skelData.x + skelData.width / 2 : 0;
    const localCenterY = isCompactHeader
      ? skelData.y + skelData.height / 2
      : 800;

    const wr = canvasW / baseWidth;
    const hr = canvasH / baseHeight;
    let orthoWidth = baseWidth / customScale;
    let orthoHeight = baseHeight / customScale;

    if (wr < hr) {
      orthoWidth = orthoHeight * (canvasW / canvasH);
    } else if (wr > hr) {
      orthoHeight = orthoWidth * (canvasH / canvasW);
    }

    const cssScale = windowOriginalWidth / orthoWidth;
    const left = localCenterX - orthoWidth / 2 - l2dOffsetX / cssScale;
    const bottom = localCenterY - orthoHeight / 2 + l2dOffsetY / cssScale;

    spineObject.mvp.ortho2d(left, bottom, orthoWidth, orthoHeight);
    spineObject.cssScale = cssScale;
    spineObject.localCenterX = localCenterX;
    spineObject.localCenterY = localCenterY;
  }
  captureInitialBoneAnchors() {
    if (!this.spineStudent) return;

    const skeleton = this.spineStudent.skeleton;
    const state = this.spineStudent.state;

    skeleton.setToSetupPose();
    if (spine.Physics) {
      skeleton.updateWorldTransform(spine.Physics.reset);
    } else {
      skeleton.updateWorldTransform();
    }

    Object.values(this.touchBoneMap).forEach((entry) => {
      if (entry && entry.bone) {
        entry.initialWorldX = entry.bone.worldX;
        entry.initialWorldY = entry.bone.worldY;
        entry.initialWorldScale = Math.hypot(entry.bone.a, entry.bone.c) || 1;
      }
    });

    state.clearTracks();
  }
  updateTransformAndBounds(options = {}) {
    if (!this.spineStudent) return;
    const { preserveSubtitle = false } = options;
    const currentInfo = getCharacterInfo(this.sid);

    this._spineResize(this.spineStudent);

    const scenes = currentInfo.extraScenes || {};
    Object.keys(scenes).forEach((key) => {
      if (this.spineScenes[key]) {
        this._spineResize(this.spineScenes[key]);
      }
    });

    const saved = loadSavedLayout(this);
    const savedBounds = saved?.bounds || {};

    if (!preserveSubtitle && saved?.subtitle) {
      userConfig.subtitlePosX = saved.subtitle.posX ?? userConfig.subtitlePosX;
      userConfig.subtitlePosY = saved.subtitle.posY ?? userConfig.subtitlePosY;
    }

    const resolveBounds = (actionKey, fallbackRaw) => {
      const source = savedBounds[actionKey] || fallbackRaw;
      return boundsTransform(source ? [...source] : null);
    };

    const rawPat1Bounds =
      currentInfo["pat1Bounds"] || currentInfo["patBounds"] || null;
    const rawPat2Bounds = currentInfo["pat2Bounds"] || null;
    const rawLookBounds = currentInfo["lookBounds"] || null;
    const rawTalkBounds =
      currentInfo["talkBounds"] ||
      (this.touchBoneMap.talk ? [0.06, 0.08, 0, 0.06, 0] : null);
    const rawCheekBounds =
      currentInfo["cheekBounds"] || currentInfo["chinBounds"] || null;

    this.touchBounds = {
      pat1: resolveBounds("pat1", rawPat1Bounds),
      pat2: resolveBounds("pat2", rawPat2Bounds),
      look: resolveBounds("look", rawLookBounds),
      talk: resolveBounds("talk", rawTalkBounds),
      cheek: resolveBounds("cheek", rawCheekBounds),
    };

    const l2dOffsetX = userConfig.l2dOffsetX ?? DEFAULT_USER_CONFIG.l2dOffsetX;
    const l2dOffsetY = userConfig.l2dOffsetY ?? DEFAULT_USER_CONFIG.l2dOffsetY;

    Object.values(this.touchBoneMap).forEach((entry) => {
      if (entry && entry.bone) {
        entry.point = {
          x:
            windowOriginalWidth / 2 +
            l2dOffsetX +
            (entry.initialWorldX - this.spineStudent.localCenterX) *
              this.spineStudent.cssScale,
          y:
            windowOriginalHeight / 2 +
            l2dOffsetY -
            (entry.initialWorldY - this.spineStudent.localCenterY) *
              this.spineStudent.cssScale,
        };
      }
    });

    this.renderDebugBoxes();
    syncEditBoxes();
  }
  renderDebugBoxes() {
    if (!effectArea.value) return;
    if (!userConfig.debugShowDragArea || userConfig.editMode) {
      effectArea.value.innerHTML = "";
      effectArea.value.style.opacity = 0;
      effectArea.value.style.backgroundColor = "#000000";
      return;
    }

    effectArea.value.innerHTML = "";
    effectArea.value.style.opacity = 1;
    effectArea.value.style.backgroundColor = "rgba(0, 0, 0, 0)";
    const colors = {
      pat1: "rgba(0, 255, 0, 0.45)",
      pat2: "rgba(0, 220, 140, 0.45)",
      talk: "rgba(255, 0, 0, 0.45)",
      cheek: "rgba(255, 255, 0, 0.45)",
    };
    const labels = {
      pat1: "PAT 1",
      pat2: "PAT 2",
      talk: "TALK",
      cheek: "CHEEK",
    };

    Object.entries(this.touchBoneMap).forEach(([key, value]) => {
      if (key === "look" || value == null || !this.touchBounds[key]) return;
      const newDiv = document.createElement("div");
      newDiv.innerText = `${labels[key] || key} (${value.bone.data.name})`;
      newDiv.style.color = "white";
      newDiv.style.fontWeight = "bold";
      newDiv.style.fontFamily = "sans-serif";
      newDiv.style.fontSize = "12px";
      newDiv.style.display = "flex";
      newDiv.style.alignItems = "center";
      newDiv.style.justifyContent = "center";
      newDiv.style.border = "2px solid white";
      newDiv.style.boxSizing = "border-box";
      newDiv.style.width = this.touchBounds[key][0] * 2 + "px";
      newDiv.style.height = this.touchBounds[key][1] * 2 + "px";
      newDiv.style.left = value.point.x - this.touchBounds[key][0] + "px";
      newDiv.style.top = value.point.y - this.touchBounds[key][1] + "px";
      newDiv.style.transform = `translate(${this.touchBounds[key][2] || 0}px,${this.touchBounds[key][3] || 0}px) rotate(${this.touchBounds[key][4] || 0}rad)`;
      newDiv.style.backgroundColor = colors[key] || "rgba(255, 0, 0, 0.45)";
      newDiv.style.position = "absolute";
      newDiv.style.zIndex = 4;
      effectArea.value.appendChild(newDiv);
    });
  }
  _findSkeletonBone(boneName) {
    if (!boneName || !this.spineStudent) return null;
    const exact = this.spineStudent.skeleton.findBone(boneName);
    if (exact) return exact;
    const lowerTarget = boneName.toLowerCase();
    const matchedData = this.spineStudent.skeleton.data.bones.find(
      (b) => b.name.toLowerCase() === lowerTarget,
    );
    return matchedData
      ? this.spineStudent.skeleton.findBone(matchedData.name)
      : null;
  }
  _spineAnimationInit() {
    const sid = String(this.sid ?? "default");
    const charRule = playRule[sid] || {};
    const defaultRule = playRule["-1"] || {};
    const extraDefaultRule = playRule["0"] || {};

    this.playRule = {
      home: charRule["home"] || defaultRule["home"],
      idle_r: charRule["idle_r"] || extraDefaultRule["idle_r"] || null,
      pat1: charRule["pat1"] || charRule["pat"] || defaultRule["pat"],
      pat2: "pat2" in charRule ? charRule["pat2"] : (extraDefaultRule["pat2"] || null),
      look: charRule["look"] || defaultRule["look"],
      cheek: charRule["cheek"] || charRule["chin"] || defaultRule["chin"],
    };

    const currentInfo = getCharacterInfo(this.sid);
    const legacyBoneRedirect = currentInfo.redirect?.bone || {};
    const resolveLegacyBone = (standardKey, fallbackName) => {
      const entry = Object.entries(legacyBoneRedirect).find(
        ([, target]) => target.toLowerCase() === standardKey,
      );
      return entry ? entry[0] : fallbackName;
    };

    const boneConfig = currentInfo.bones || {
      pat1: resolveLegacyBone("touch_point_key", "Touch_Point_Key"),
      look: resolveLegacyBone("touch_eye_key", "Touch_Eye_Key"),
      talk: resolveLegacyBone("hip", "Hip"),
      cheek: resolveLegacyBone("right_chin", "Right_Chin"),
    };

    const actionPriority = ["pat1", "pat2", "cheek", "talk", "look"];
    const orderedKeys = [
      ...actionPriority.filter((k) => boneConfig[k]),
      ...Object.keys(boneConfig).filter(
        (k) => k !== "camera" && k !== "pan" && !actionPriority.includes(k),
      ),
    ];

    this.touchBoneMap = {};
    orderedKeys.forEach((actionKey) => {
      const cfg = boneConfig[actionKey];
      const hitboxName = typeof cfg === "object" ? cfg.hitbox : cfg;
      const controlName =
        typeof cfg === "object" ? cfg.control || cfg.hitbox : cfg;

      const hitboxBone = this._findSkeletonBone(hitboxName);
      const controlBone = this._findSkeletonBone(controlName) || hitboxBone;

      if (hitboxBone) {
        this.touchBoneMap[actionKey] = {
          bone: hitboxBone,
          controlBone: controlBone,
          initialWorldX: 0,
          initialWorldY: 0,
          initialWorldScale: 1,
          point: { x: 0, y: 0 },
        };
      }
    });

    this.spineStudent.state.addListener({
      event: (_, event) => {
        this._audioControl(event.stringValue);
      },
      end: (entry) => {
        if (entry.animation.name.includes("Start") && !this.hasStartedIdle) {
          disableTouchEvent = userConfig.editMode;
          this.hasStartedIdle = true;
          this.startIdleRTimer();
        }
      },
      complete: (entry) => {
        const name = entry.animation.name;
        if (name.includes("Start") && !this.hasStartedIdle) {
          disableTouchEvent = userConfig.editMode;
          this.hasStartedIdle = true;
          this.startIdleRTimer();
        }
        if (entry.trackIndex === 3 && name !== "<empty>") {
          this.spineStudent.state.setEmptyAnimation(
            3,
            spineAnimationDefaultMix,
          );
          this.isIdleRPlaying = false;
          this.startIdleRTimer();
        }
        if (
          !name.includes("Idle") &&
          this.talkSentences.includes(name.substring(0, name.lastIndexOf("_")))
        ) {
          const otherSlot = entry.trackIndex === 1 ? 2 : 1;
          const otherEntry = this.spineStudent.state.getCurrent(otherSlot);
          const isOtherTalkRunning =
            otherEntry &&
            otherEntry.animation &&
            otherEntry.animation.name.startsWith("Talk_") &&
            !otherEntry.isComplete();

          if (!isOtherTalkRunning) {
            for (const trackIndex of [1, 2]) {
              const currentEntry = this.spineStudent.state.getCurrent(trackIndex);
              if (currentEntry?.animation?.name?.startsWith("Talk_")) {
                this.spineStudent.state.setEmptyAnimation(
                  trackIndex,
                  spineAnimationDefaultMix,
                );
              }
            }
            disableTouchEvent = userConfig.editMode;
            currentTalkAnim = "";
            this.voicePausedBySystem = false;
            this.activeVoiceAudio = null;
            activeSubtitleSession.sessionId = 0;
            if (
              subtitleLines.value.length > 0 &&
              subtitleTimer === null &&
              subtitleTimerCallback === null &&
              subtitleTypeInterval === null
            ) {
              startSubtitleTimer(1800, () => {
                subtitleLines.value = [];
              });
            }
            this.startIdleRTimer();
          }
        }
        if (entry.modifyNextStatus) {
          this.spineAnimationControl(entry.modifyName, entry.modifyNextStatus);
        }
      },
    });
    this.spineStudent.state.data.defaultMix = spineAnimationDefaultMix;

    this.currentSentenceIndex = 0;
    this.spineStudent.skeleton.data.animations.forEach((animation) => {
      const name = animation.name;
      if (
        name.startsWith("Talk_") &&
        this.talkSentences.includes(name.substring(0, name.lastIndexOf("_"))) ==
          false
      ) {
        this.talkSentences.push(name.substring(0, name.lastIndexOf("_")));
      }
    });

    const slotOverrides = currentInfo.slotOverrides || {};
    const overrideEntries = Object.entries(slotOverrides);

    const slotFxConfigs = [];
    if (overrideEntries.length > 0) {
      this.spineStudent.skeleton.slots.forEach((slot) => {
        const slotName = slot.data.name;
        slot._baseAlpha = slot.data.color.a;
        slot._baseR = slot.data.color.r;
        slot._baseG = slot.data.color.g;
        slot._baseB = slot.data.color.b;
        slot._lastAppliedAlpha = slot.color.a;

        const matchedOverrides = [
          ...overrideEntries.filter(
            ([pat]) => pat.includes("*") && matchSlotPattern(slotName, pat),
          ),
          ...overrideEntries.filter(
            ([pat]) => !pat.includes("*") && pat === slotName,
          ),
        ];

        if (matchedOverrides.length === 0) return;

        const cfg = {};
        matchedOverrides.forEach(([, raw]) => {
          if (typeof raw === "number") {
            cfg.alphaMult = raw;
          } else if (raw && typeof raw === "object") {
            if (typeof raw.visible === "boolean") cfg.visible = raw.visible;
            if (typeof raw.alphaMult === "number")
              cfg.alphaMult = raw.alphaMult;
            else if (typeof raw.alpha === "number") cfg.alphaMult = raw.alpha;
            if (typeof raw.forceAlpha === "number") {
              cfg.forceAlpha = clamp(raw.forceAlpha, 0, 1);
            }
            if (Array.isArray(raw.tint) && raw.tint.length >= 3) {
              cfg.tint = raw.tint;
            }
          }
        });

        if (Object.keys(cfg).length > 0) {
          slotFxConfigs.push({ slot, cfg });
        }
      });
    }

    this.spineStudent.beforeUpdateWorldTransforms = (delta) => {
      applyTouchBoneOffset(delta);

      for (const { slot, cfg } of slotFxConfigs) {
        if (Math.abs(slot.color.a - slot._lastAppliedAlpha) > 0.0001) {
          slot._baseAlpha = slot.color.a;
        }

        if (cfg.visible === false) {
          slot.color.a = 0;
          slot._lastAppliedAlpha = 0;
          continue;
        }

        if (cfg.tint) {
          slot.color.r = clamp(cfg.tint[0], 0, 1);
          slot.color.g = clamp(cfg.tint[1], 0, 1);
          slot.color.b = clamp(cfg.tint[2], 0, 1);
        } else {
          slot.color.r = slot._baseR;
          slot.color.g = slot._baseG;
          slot.color.b = slot._baseB;
        }

        if (typeof cfg.forceAlpha === "number") {
          slot.color.a = cfg.forceAlpha;
        } else if (typeof cfg.alphaMult === "number") {
          slot.color.a = clamp(slot._baseAlpha * cfg.alphaMult, 0, 1);
        } else {
          slot.color.a = slot._baseAlpha;
        }

        slot._lastAppliedAlpha = slot.color.a;
      }
    };
    this.captureInitialBoneAnchors();
    this.updateTransformAndBounds();
  }
  spineAnimationControl(actionKey, status) {
    let ruleKey = actionKey === "none" ? "home" : actionKey;

    if (ruleKey === "pat1" && !this.touchBoneMap["pat2"]) {
      if (status === "main") {
        if (this.playRule["pat2"]) {
          this.currentPatType =
            this.currentPatType === "pat1" ? "pat2" : "pat1";
        } else {
          this.currentPatType = "pat1";
        }
      }
      ruleKey = this.currentPatType;
    }

    if (this.playRule[ruleKey] && this.playRule[ruleKey][status]) {
      this._spinePlayAnimation(this.playRule[ruleKey][status], actionKey);
    }
  }
  spineTalkAnimationControl() {
    this.stopIdleR();
    if (this.talkSentences.length === 0) {
      disableTouchEvent = userConfig.editMode;
      this.startIdleRTimer();
      return;
    }
    const baseAnimName = this.talkSentences[this.currentSentenceIndex];
    const target = [
      { name: baseAnimName + "_A", slot: 1 },
      { name: baseAnimName + "_M", slot: 2 },
    ];
    this.currentSentenceIndex =
      (this.currentSentenceIndex + 1) % this.talkSentences.length;

    this.voicePausedBySystem = false;
    this.activeVoiceAudio = null;
    currentTalkAnim = baseAnimName;
    const sessionId = ++talkSessionCounter;
    activeSubtitleSession = {
      sessionId,
      animName: baseAnimName.replace(/_[AM]$/i, "").toLowerCase(),
      lastFile: "",
      lastTriggerAt: 0,
      linesHistory: [],
    };
    const initialSub = findSubtitleEntry({ animName: baseAnimName });
    if (initialSub) {
      showSubtitle(initialSub, { sessionId, animName: baseAnimName });
    }

    this._spinePlayAnimation(target);
  }
  _spinePlayAnimation(data, name) {
    const initializedSlots = new Set();
    data.forEach((item) => {
      let trackEntry = null;
      const targetSpine = this.spineScenes[item.scene] || this.spineStudent;
      const slotKey = `${item.scene || "student"}_${item.slot}`;

      if (item.name != "None") {
        if (!targetSpine.skeleton.data.findAnimation(item.name)) {
          console.warn(`Animation not found: ${item.name}`);
          return;
        }
        if (!initializedSlots.has(slotKey) && !item.delay) {
          trackEntry = targetSpine.state.setAnimation(
            item.slot,
            item.name,
            item.loop || false,
          );
          initializedSlots.add(slotKey);
        } else {
          trackEntry = targetSpine.state.addAnimation(
            item.slot,
            item.name,
            item.loop || false,
            item.delay || 0,
          );
        }
        if (item.scene) {
          trackEntry.modifySceneName = item.scene;
        }
        if (item.mix) trackEntry._mixDuration = item.mix;
        if (item.duration) {
          const start = item.start || 0;
          trackEntry.animationStart = start;
          trackEntry.animationEnd = start + item.duration;
          trackEntry.animationLast = trackEntry.animationEnd;
        }
        if (item.start) trackEntry.animationStart = item.start;
        if (item.end) trackEntry.animationEnd = item.end;
      } else {
        trackEntry = targetSpine.state.addEmptyAnimation(
          item.slot,
          item.mix || spineAnimationDefaultMix,
          item.delay || 0,
        );
      }
      if (item.audio) {
        this._audioControl(item.audio.name, item.audio, trackEntry);
      }
      if (item.effect) {
        this.animationEffectControl(item.effect, trackEntry);
      }
      if (item.nextStatus && this.spineScenes[item.scene]) {
        trackEntry.modifyNextStatus = item.nextStatus;
      }
      trackEntry.modifyName = name;
    });
  }
  _applyEffect(name, value) {
    if (!effectArea.value) return;
    const bgColor = value.color || "#000000";
    switch (name) {
      case "objectShow":
        value.target.forEach((scene) => {
          if (this.spineScenes[scene] === undefined) {
            if (this.spineStudent) this.spineStudent.visible = true;
          } else {
            this.spineScenes[scene].visible = true;
          }
        });
        break;
      case "objectHide":
        value.target.forEach((scene) => {
          if (this.spineScenes[scene] === undefined) {
            if (this.spineStudent) this.spineStudent.visible = false;
          } else {
            this.spineScenes[scene].visible = false;
          }
        });
        break;
      case "fadeIn": {
        if (userConfig.debugShowDragArea || userConfig.editMode) {
          this.activeFadeTransition = null;
          effectArea.value.style.transition = "none";
          effectArea.value.style.opacity = "0";
          setEffectFadeAmount(0, 0);
          return;
        }
        const d = Number(value.duration);
        const durationSec = Number.isFinite(d) ? Math.max(0, d) : 0.2;
        effectArea.value.style.backgroundColor = bgColor;
        effectArea.value.style.transition = "none";
        effectArea.value.style.opacity = "1";
        effectFadeAmount.value = 1;
        if (durationSec <= 0) {
          effectArea.value.style.opacity = "0";
          effectFadeAmount.value = 0;
          this.activeFadeTransition = null;
        } else {
          this.activeFadeTransition = {
            startOpacity: 1,
            targetOpacity: 0,
            startFadeAmount: 1,
            targetFadeAmount: 0,
            elapsedSec: 0,
            durationSec,
          };
        }
        break;
      }
      case "fadeOut": {
        if (userConfig.debugShowDragArea || userConfig.editMode) {
          this.activeFadeTransition = null;
          effectArea.value.style.transition = "none";
          effectArea.value.style.opacity = "0";
          setEffectFadeAmount(0, 0);
          return;
        }
        const d = Number(value.duration);
        const durationSec = Number.isFinite(d) ? Math.max(0, d) : 0.2;
        effectArea.value.style.backgroundColor = bgColor;
        effectArea.value.style.transition = "none";
        effectArea.value.style.opacity = "0";
        effectFadeAmount.value = 0;
        if (durationSec <= 0) {
          effectArea.value.style.opacity = "1";
          effectFadeAmount.value = 1;
          this.activeFadeTransition = null;
        } else {
          this.activeFadeTransition = {
            startOpacity: 0,
            targetOpacity: 1,
            startFadeAmount: 0,
            targetFadeAmount: 1,
            elapsedSec: 0,
            durationSec,
          };
        }
        break;
      }
    }
  }
  updateScheduledEffects(delta) {
    if (delta <= 0) return;

    if (this.scheduledEffects.length > 0) {
      const remainingQueue = [];
      const readyToRun = [];
      for (let i = 0; i < this.scheduledEffects.length; i++) {
        const item = this.scheduledEffects[i];
        item.remainingSec -= delta;
        if (item.remainingSec <= 0) {
          readyToRun.push(item);
        } else {
          remainingQueue.push(item);
        }
      }
      this.scheduledEffects = remainingQueue;
      for (let i = 0; i < readyToRun.length; i++) {
        readyToRun[i].run();
      }
    }

    if (this.activeFadeTransition) {
      const tr = this.activeFadeTransition;
      tr.elapsedSec += delta;
      const rawProgress = clamp(tr.elapsedSec / tr.durationSec, 0, 1);
      const easedProgress = rawProgress * rawProgress * (3 - 2 * rawProgress);
      const nextOpacity =
        tr.startOpacity + (tr.targetOpacity - tr.startOpacity) * easedProgress;
      const nextFadeAmount =
        tr.startFadeAmount +
        (tr.targetFadeAmount - tr.startFadeAmount) * easedProgress;

      if (effectArea.value) {
        effectArea.value.style.transition = "none";
        effectArea.value.style.opacity = String(nextOpacity);
      }
      effectFadeAmount.value = nextFadeAmount;

      if (rawProgress >= 1) {
        if (effectArea.value) {
          effectArea.value.style.opacity = String(tr.targetOpacity);
        }
        effectFadeAmount.value = tr.targetFadeAmount;
        this.activeFadeTransition = null;
      }
    }
  }
  animationEffectControl(effects, trackEntry) {
    Object.entries(effects).forEach(([name, value]) => {
      const delaySec = Math.max(
        (value.delay || 0) - (trackEntry?.trackTime || 0),
        0,
      );
      if (delaySec <= 0) {
        this._applyEffect(name, value);
      } else {
        this.scheduledEffects.push({
          remainingSec: delaySec,
          run: () => this._applyEffect(name, value),
        });
      }
    });
  }
  _audioControl(name, info, trackEntry) {
    if (!name) {
      if (info && info.delay && trackEntry) {
        const delaySec = Math.max(info.delay - trackEntry.trackTime, 0);
        if (delaySec > 0) {
          this.scheduledEffects.push({
            remainingSec: delaySec,
            run: () => this.playBgm(),
          });
        } else {
          this.playBgm();
        }
      } else {
        this.playBgm();
      }
      return;
    }
    const tmp = this.voiceAudioMap[name];
    if (tmp == null) {
      console.warn(`Unknown audio event: ${name}`);
      return;
    }
    tmp.volume = clamp(
      userConfig.voiceVolume ?? DEFAULT_USER_CONFIG.voiceVolume,
      0,
      1,
    );

    const triggerAudioAndSubtitle = () => {
      if (this._destroyed) return;
      this.activeVoiceAudio = tmp;
      this.voicePausedBySystem = false;
      const audioFileName = tmp.src
        ? decodeURIComponent(tmp.src.split("/").pop())
        : "";
      if (audioFileName) {
        const syncedSub = findSubtitleEntry({
          animName: currentTalkAnim,
          fileName: audioFileName,
        });
        if (syncedSub) {
          const audioDurationMs =
            Number.isFinite(tmp.duration) && tmp.duration > 0
              ? tmp.duration * 1000
              : null;
          showSubtitle(syncedSub, {
            sessionId: talkSessionCounter,
            animName: currentTalkAnim,
            fileName: audioFileName,
            audioDurationMs,
          });
        }
      }
      if (isEffectivelyPaused()) {
        this.voicePausedBySystem = true;
      } else {
        tmp.play().catch(() => {});
      }
    };

    if (info && info.delay && trackEntry) {
      const delaySec = Math.max(info.delay - trackEntry.trackTime, 0);
      if (delaySec > 0) {
        this.scheduledEffects.push({
          remainingSec: delaySec,
          run: triggerAudioAndSubtitle,
        });
      } else {
        triggerAudioAndSubtitle();
      }
    } else {
      triggerAudioAndSubtitle();
    }
  }
  async _audioInit(bgmBytesPromise = null) {
    const events = this.spineStudent.skeleton.data.events;
    const currentInfo = getCharacterInfo(this.sid);

    if (currentInfo["bgm"]) {
      try {
        const bgmBytes = await (bgmBytesPromise ||
          loadFileBuffer(`./bgm/${currentInfo["bgm"]}`));
        if (this._destroyed) return;
        if (bgmBytes) {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          this.bgmContext = new AudioCtx();
          this.bgmBuffer = await this.bgmContext.decodeAudioData(
            bgmBytes.buffer.slice(0),
          );
          if (this._destroyed) {
            this.bgmContext.close().catch(() => {});
            this.bgmContext = null;
            return;
          }
        }
      } catch (err) {
        if (this.bgmContext && this.bgmContext.state !== "closed") {
          this.bgmContext.close().catch(() => {});
        }
        this.bgmContext = null;
        console.warn(`Failed to load BGM: ./bgm/${currentInfo["bgm"]}`, err);
      }
    }
    if (this._destroyed) return;

    const audioPathRedirect =
      currentInfo.redirect && currentInfo.redirect.audioPath
        ? currentInfo.redirect.audioPath
        : {};
    const audioNameRedirect =
      currentInfo.redirect && currentInfo.redirect.audioName
        ? currentInfo.redirect.audioName
        : {};

    const defaultVoiceVol = clamp(
      userConfig.voiceVolume ?? DEFAULT_USER_CONFIG.voiceVolume,
      0,
      1,
    );

    // Muat audio voice secara asinkron di latar belakang tanpa memblokir tampilan karakter
    for (const event of events) {
      if (event.audioPath && event.audioPath.length > 0) {
        const tmpName = event.audioPath
          .substring(event.audioPath.lastIndexOf("/") + 1)
          .replace(".wav", ".ogg")
          .toLowerCase();
        const path = `./voice/${voiceRegion}/${this.voiceRedirect || this.resourceId}/${audioPathRedirect[tmpName] || tmpName}`;
        const audio = new Audio();
        audio.preload = "metadata";
        audio.volume = defaultVoiceVol;
        audio.addEventListener(
          "error",
          () => {
            console.warn(
              `Failed to load audio for event ${event.name}, path ${path}`,
            );
          },
          { once: true },
        );
        audio.src = path;
        const index = event.name.lastIndexOf("/");
        const name = index > 0 ? event.name.substring(index + 1) : event.name;
        this.voiceAudioMap[audioNameRedirect[name] || name] = audio;
      }
    }
  }
  async spineInit() {
    const currentInfo = getCharacterInfo(this.sid);
    const scenes = currentInfo.extraScenes || {};
    const bgmPromise = currentInfo["bgm"]
      ? loadFileBuffer(`./bgm/${currentInfo["bgm"]}`).catch(() => null)
      : null;

    const studentPromise = this._spineObjectCreate(this.resourceId + "_home");
    const sceneEntries = Object.entries(scenes);
    const extraScenePromises = sceneEntries.map(async ([key, value]) => {
      const spineObject = await this._spineObjectCreate(key);
      if (!spineObject || this._destroyed) return;
      spineObject.zIndex = value.zIndex ?? 0;
      spineObject.state.addListener({
        end: (entry) => {
          const nextStatus = entry.modifyNextStatus;
          if (nextStatus) {
            entry.modifyNextStatus = null;
            this.spineAnimationControl(entry.modifyName, nextStatus);
          }
        },
        complete: (entry) => {
          const nextStatus = entry.modifyNextStatus;
          if (nextStatus) {
            entry.modifyNextStatus = null;
            this.spineAnimationControl(entry.modifyName, nextStatus);
          }
        },
      });
      this.spineScenes[key] = spineObject;
    });

    const [studentSpine] = await Promise.all([
      studentPromise,
      ...extraScenePromises,
    ]);
    if (this._destroyed || !studentSpine) return;

    studentSpine.zIndex = currentInfo.zIndex ?? 0;
    this.spineStudent = studentSpine;
    this.rebuildSortedLayers();

    await Promise.all([
      this._spineAnimationInit(),
      this._audioInit(bgmPromise),
    ]);
  }
  addToStage() {}
  begin() {
    this.hasStartedIdle = false;
    this.isIdleRPlaying = false;

    bokehElapsedTime.value = 0;
    resetCameraMaskTracker();
    activeCharSid.value = this.sid ?? "default";
    activeCharInfo.value = getCharacterInfo(this.sid);
    syncActiveEffectConfigs(this.sid);

    this.spineAnimationControl("none", "main");
    this.animationEffectControl({ fadeIn: { duration: 0.4 } }, {});
    if (postController) {
      const currentInfo = getCharacterInfo(this.sid);
      postController.playStartIntro(currentInfo.postProcessIntroMs ?? 1400);
    }
    this.playBgm();
  }
}

const loadActiveCharacter = async (playConfig) => {
  const loadToken = ++characterLoadToken;
  if (activeCharacter) {
    activeCharacter.destroy();
    activeCharacter = null;
    window.activeCharacter = null;
  }
  if (postController) {
    postController.destroy();
    postController = null;
  }
  if (assetManager) {
    assetManager.removeAll();
  }
  if (!playConfig) return;

  const canvas = canvasRef.value;
  const charInfo = getCharacterInfo(playConfig.sid);
  bokehElapsedTime.value = 0;
  resetCameraMaskTracker();
  activeCharSid.value = playConfig.sid ?? "default";
  activeCharInfo.value = charInfo;
  syncActiveEffectConfigs(playConfig.sid);

  const nextCharacter = new CharacterObject(playConfig);
  activeCharacter = nextCharacter;
  window.activeCharacter = activeCharacter;

  const shouldCreatePost =
    gl &&
    canvas &&
    Array.isArray(charInfo.postProcessFiles) &&
    charInfo.postProcessFiles.length > 0;

  const [postResult, initResult] = await Promise.allSettled([
    shouldCreatePost
      ? createUnityPostProcessController(
          charInfo.postProcessFiles,
          gl,
          canvas.width,
          canvas.height,
        ).catch((err) => {
          console.warn("[postProcess]", err);
          return null;
        })
      : Promise.resolve(null),
    nextCharacter.spineInit(),
  ]);

  const createdPost = postResult.status === "fulfilled" ? postResult.value : null;

  if (
    initResult.status === "rejected" ||
    loadToken !== characterLoadToken ||
    activeCharacter !== nextCharacter ||
    isUnmounted
  ) {
    if (initResult.status === "rejected") {
      console.warn("[spineInit]", initResult.reason);
    }
    createdPost?.destroy();
    nextCharacter.destroy();
    if (activeCharacter === nextCharacter) {
      activeCharacter = null;
      window.activeCharacter = null;
    }
    return;
  }

  postController = createdPost;
  if (canvas) postController?.resize(canvas.width, canvas.height);
  syncPostProcessToggles();

  nextCharacter.addToStage();
  if (userConfig.debugShowDragArea || userConfig.editMode) {
    disableTouchEvent = userConfig.editMode;
  } else {
    isDragging = false;
    disableTouchEvent = true;
    clearAppliedTouchOffset();
    currentTouchBoneInfo = [];
    releasingTouchBone = null;
    smoothedTouchOffset.bone = null;
    smoothedTouchOffset.dx = 0;
    smoothedTouchOffset.dy = 0;
  }
  nextCharacter.begin();
  syncPauseState();
};

const applyTouchBoneOffset = (delta = 0) => {
  if (currentTouchBoneInfo.length > 0) {
    releasingTouchBone = null;
    const bone = currentTouchBoneInfo[0];
    const targetDy = -clamp(
      ((currentTouchBoneInfo[2] - currentTouchBoneInfo[1].x) * 200) /
        windowOriginalWidth,
      -120,
      120,
    );
    const targetDx = -clamp(
      ((currentTouchBoneInfo[3] - currentTouchBoneInfo[1].y) * 200) /
        windowOriginalHeight,
      -120,
      120,
    );
    const prevDx =
      smoothedTouchOffset.bone === bone ? smoothedTouchOffset.dx : 0;
    const prevDy =
      smoothedTouchOffset.bone === bone ? smoothedTouchOffset.dy : 0;
    const alpha = 1 - Math.exp(-14 * Math.max(0, delta));
    const dx = prevDx + (targetDx - prevDx) * alpha;
    const dy = prevDy + (targetDy - prevDy) * alpha;
    bone.x += dx;
    bone.y += dy;
    appliedTouchOffset.bone = bone;
    appliedTouchOffset.dx = dx;
    appliedTouchOffset.dy = dy;
    smoothedTouchOffset.bone = bone;
    smoothedTouchOffset.dx = dx;
    smoothedTouchOffset.dy = dy;
  } else if (releasingTouchBone) {
    const factor = Math.exp(-12 * Math.max(0, delta));
    releasingTouchBone.dx *= factor;
    releasingTouchBone.dy *= factor;
    if (Math.hypot(releasingTouchBone.dx, releasingTouchBone.dy) < 0.1) {
      releasingTouchBone = null;
      smoothedTouchOffset.bone = null;
      smoothedTouchOffset.dx = 0;
      smoothedTouchOffset.dy = 0;
    } else {
      const { bone, dx, dy } = releasingTouchBone;
      bone.x += dx;
      bone.y += dy;
      appliedTouchOffset.bone = bone;
      appliedTouchOffset.dx = dx;
      appliedTouchOffset.dy = dy;
      smoothedTouchOffset.bone = bone;
      smoothedTouchOffset.dx = dx;
      smoothedTouchOffset.dy = dy;
    }
  }
};

const boundsTransform = (bounds) => {
  if (bounds == null) return null;
  bounds[0] = bounds[0] * windowOriginalWidth;
  bounds[1] = bounds[1] * windowOriginalHeight;
  bounds[2] = bounds[2] * windowOriginalWidth;
  bounds[3] = bounds[3] * windowOriginalHeight;
  return bounds;
};

const checkInBounds = (
  x,
  y,
  px,
  py,
  halfWidth,
  halfHeight,
  offsetX,
  offsetY,
  angle = 0,
) => {
  const translatedX = x - px - offsetX;
  const translatedY = y - py - offsetY;
  if (angle !== 0) {
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const rotatedX = translatedX * cos - translatedY * sin;
    const rotatedY = translatedX * sin + translatedY * cos;
    return Math.abs(rotatedX) < halfWidth && Math.abs(rotatedY) < halfHeight;
  }
  return (
    Math.abs(translatedX) < halfWidth && Math.abs(translatedY) < halfHeight
  );
};

const fetchData = async () => {
  const [
    loadedPlayRule,
    loadedInfoMap,
    loadedSubtitles,
    loadedBokehMap,
    loadedGlitterMap,
  ] = await Promise.all([
    loadJsonCached("./playRule.json"),
    loadJsonCached("./info.json"),
    loadJsonCached("./subtitles.json").catch(() => ({})),
    loadJsonCached("./bokeh.json").catch(() => ({})),
    loadJsonCached("./glitter.json").catch(() => ({})),
  ]);
  playRule = loadedPlayRule;
  infoMap = loadedInfoMap;
  subtitleList = loadedSubtitles;
  bokehConfigMap = loadedBokehMap || {};
  glitterConfigMap = loadedGlitterMap || {};
};

const getCanvasPointerPos = (ev) => {
  const canvas = canvasRef.value;
  if (!canvas) {
    return { x: ev.clientX, y: ev.clientY };
  }
  const rect = canvas.getBoundingClientRect();
  const scaleX = rect.width ? windowOriginalWidth / rect.width : 1;
  const scaleY = rect.height ? windowOriginalHeight / rect.height : 1;
  return {
    x: (ev.clientX - rect.left) * scaleX,
    y: (ev.clientY - rect.top) * scaleY,
  };
};

const onCanvasPointerDown = (e) => {
  if (!isInteractionReady()) return;
  clearAppliedTouchOffset();
  releasingTouchBone = null;
  isDragging = true;
  setBonePosition(e);
};

const onCanvasPointerMove = (e) => {
  if (isDragging) setBonePosition(e);
};

const endTouchInteraction = () => {
  isDragging = false;
  if (currentTouchBoneInfo.length > 0) {
    const bone = currentTouchBoneInfo[0];
    const dx = appliedTouchOffset.bone === bone ? appliedTouchOffset.dx : 0;
    const dy = appliedTouchOffset.bone === bone ? appliedTouchOffset.dy : 0;
    releasingTouchBone =
      bone && Math.hypot(dx, dy) >= 0.1 ? { bone, dx, dy } : null;
    if (!releasingTouchBone) {
      smoothedTouchOffset.bone = null;
      smoothedTouchOffset.dx = 0;
      smoothedTouchOffset.dy = 0;
    }
    activeCharacter?.spineAnimationControl(currentTouchBoneInfo[4], "after");
    currentTouchBoneInfo = [];
    activeCharacter?.startIdleRTimer();
  }
};

const createMaskTarget = (w, h) => {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    w,
    h,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    tex,
    0,
  );
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { fbo, tex };
};

const compileMaskProgram = () => {
  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw new Error(log || "SoftMask shader compile error");
    }
    return s;
  };
  const vs = compile(
    gl.VERTEX_SHADER,
    `attribute vec2 aPos;varying vec2 v_uv;void main(){v_uv=aPos*0.5+0.5;gl_Position=vec4(aPos,0.0,1.0);}`,
  );
  let fs;
  try {
    fs = compile(
      gl.FRAGMENT_SHADER,
      `precision mediump float;
varying vec2 v_uv;
uniform sampler2D uLightTex;
uniform sampler2D uMaskTex;
uniform float uMaskSoftness;
uniform vec2 uTexelSize;
void main(){
  vec4 light=texture2D(uLightTex,v_uv);
  float m=texture2D(uMaskTex,v_uv).a;
  if(uMaskSoftness<=0.5){
    float edge=max(uMaskSoftness,0.005);
    m=smoothstep(0.5-edge,0.5+edge,m);
  }else{
    vec2 r=(uMaskSoftness-0.5)*4.0*uTexelSize;
    m=m*0.4
      +texture2D(uMaskTex,v_uv+vec2(r.x,0.0)).a*0.15
      +texture2D(uMaskTex,v_uv-vec2(r.x,0.0)).a*0.15
      +texture2D(uMaskTex,v_uv+vec2(0.0,r.y)).a*0.15
      +texture2D(uMaskTex,v_uv-vec2(0.0,r.y)).a*0.15;
  }
  gl_FragColor=light*m;
}`,
    );
  } catch (err) {
    gl.deleteShader(vs);
    throw err;
  }
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(log || "SoftMask program link error");
  }
  return program;
};

const ensureSoftMask = (rawW, rawH) => {
  const w = Math.max(1, Math.round(rawW));
  const h = Math.max(1, Math.round(rawH));
  const maskW = Math.max(1, Math.round(w * 0.5));
  const maskH = Math.max(1, Math.round(h * 0.5));
  let changed = false;
  if (!softMask) {
    const program = compileMaskProgram();
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    const mask = createMaskTarget(maskW, maskH);
    const light = createMaskTarget(w, h);
    const uLightLoc = gl.getUniformLocation(program, "uLightTex");
    const uMaskLoc = gl.getUniformLocation(program, "uMaskTex");
    const uSoftnessLoc = gl.getUniformLocation(program, "uMaskSoftness");
    const uTexelLoc = gl.getUniformLocation(program, "uTexelSize");
    gl.useProgram(program);
    gl.uniform1i(uLightLoc, 0);
    gl.uniform1i(uMaskLoc, 1);
    gl.uniform1f(uSoftnessLoc, MASK_SOFTNESS);
    gl.uniform2f(uTexelLoc, 1 / maskW, 1 / maskH);
    gl.useProgram(null);
    softMask = {
      maskFbo: mask.fbo,
      maskTex: mask.tex,
      lightFbo: light.fbo,
      lightTex: light.tex,
      program,
      vbo,
      posLoc: gl.getAttribLocation(program, "aPos"),
      uLightLoc,
      uMaskLoc,
      uSoftnessLoc,
      uTexelLoc,
      maskW,
      maskH,
      width: w,
      height: h,
    };
    changed = true;
  } else if (softMask.width !== w || softMask.height !== h) {
    gl.bindTexture(gl.TEXTURE_2D, softMask.maskTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      maskW,
      maskH,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.bindTexture(gl.TEXTURE_2D, softMask.lightTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      w,
      h,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.useProgram(softMask.program);
    gl.uniform2f(softMask.uTexelLoc, 1 / maskW, 1 / maskH);
    gl.useProgram(null);
    softMask.maskW = maskW;
    softMask.maskH = maskH;
    softMask.width = w;
    softMask.height = h;
    changed = true;
  }
  return { sm: softMask, changed };
};

const disposeSoftMask = () => {
  if (!softMask || !gl) {
    softMask = null;
    return;
  }
  gl.deleteTexture(softMask.maskTex);
  gl.deleteTexture(softMask.lightTex);
  gl.deleteFramebuffer(softMask.maskFbo);
  gl.deleteFramebuffer(softMask.lightFbo);
  gl.deleteBuffer(softMask.vbo);
  gl.deleteProgram(softMask.program);
  softMask = null;
};

const bindActiveTarget = (usePostProcess, canvasW, canvasH) => {
  if (usePostProcess) {
    postController.bindSceneTarget();
  } else {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvasW, canvasH);
  }
};

const drawSlotRange = (
  skeleton,
  mvp,
  isPma,
  origDrawOrder,
  scratch,
  startIdx,
  endIdx,
) => {
  if (endIdx < startIdx) return;
  scratch.length = 0;
  for (let j = startIdx; j <= endIdx; j++) {
    scratch.push(origDrawOrder[j]);
  }
  skeleton.drawOrder = scratch;
  shader.bind();
  shader.setUniformi(spine.Shader.SAMPLER, 0);
  shader.setUniform4x4f(spine.Shader.MVP_MATRIX, mvp.values);
  batcher.begin(shader);
  skeletonRenderer.premultipliedAlpha = Boolean(isPma);
  skeletonRenderer.draw(batcher, skeleton);
  batcher.end();
  shader.unbind();
  skeleton.drawOrder = origDrawOrder;
};

const drawMaskedRange = (
  sm,
  usePostProcess,
  canvasW,
  canvasH,
  skeleton,
  mvp,
  isPma,
  origDrawOrder,
  scratch,
  maskSlotIdx,
  startIdx,
  endIdx,
) => {
  gl.bindFramebuffer(gl.FRAMEBUFFER, sm.maskFbo);
  gl.viewport(0, 0, sm.maskW, sm.maskH);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const maskSlot = origDrawOrder[maskSlotIdx];
  const prevAlpha = maskSlot.color.a;
  maskSlot.color.a = 1.0;
  drawSlotRange(skeleton, mvp, isPma, origDrawOrder, scratch, maskSlotIdx, maskSlotIdx);
  maskSlot.color.a = prevAlpha;

  gl.bindFramebuffer(gl.FRAMEBUFFER, sm.lightFbo);
  gl.viewport(0, 0, canvasW, canvasH);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  drawSlotRange(skeleton, mvp, isPma, origDrawOrder, scratch, startIdx, endIdx);

  bindActiveTarget(usePostProcess, canvasW, canvasH);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(sm.program);
  gl.bindBuffer(gl.ARRAY_BUFFER, sm.vbo);
  gl.enableVertexAttribArray(sm.posLoc);
  gl.vertexAttribPointer(sm.posLoc, 2, gl.FLOAT, false, 8, 0);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, sm.lightTex);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, sm.maskTex);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.disableVertexAttribArray(sm.posLoc);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  gl.useProgram(null);
};

const renderLoop = (now) => {
  if (!gl || !shader || !batcher || !skeletonRenderer) return;
  animationFrameId = requestAnimationFrame(renderLoop);
  if (isEffectivelyPaused()) {
    lastFrameTime = 0;
    return;
  }

  baClickFx?.tick(now);

  const delta = lastFrameTime ? Math.min((now - lastFrameTime) / 1000, 0.1) : 0;
  lastFrameTime = now;

  bokehElapsedTime.value += delta;

  const canvas = canvasRef.value;
  const canvasW = canvas ? canvas.width : windowOriginalWidth * renderScale;
  const canvasH = canvas ? canvas.height : windowOriginalHeight * renderScale;
  if (canvasW <= 0 || canvasH <= 0) return;

  const usePostProcess = Boolean(postController && !postController.isBypassed());
  bindActiveTarget(usePostProcess, canvasW, canvasH);
  gl.clearColor(0, 0, 0.067, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);

  if (activeCharacter && activeCharacter.spineStudent) {
    activeCharacter.updateScheduledEffects(delta);

    const layers = activeCharacter.sortedLayers;
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      if (!layer || !layer.visible) continue;
      const {
        skeleton,
        state,
        mvp,
        beforeUpdateWorldTransforms,
        isPma,
        stencilMask,
      } = layer;
      state.update(delta);
      if (typeof skeleton.update === "function") {
        skeleton.update(delta);
      }
      if (layer === activeCharacter.spineStudent) {
        clearAppliedTouchOffset();
      }
      state.apply(skeleton);
      if (typeof beforeUpdateWorldTransforms === "function") {
        beforeUpdateWorldTransforms(delta);
      }
      if (spine.Physics) {
        skeleton.updateWorldTransform(spine.Physics.update);
      } else {
        skeleton.updateWorldTransform();
      }

      const maskRes = stencilMask ? ensureSoftMask(canvasW, canvasH) : null;
      const sm = maskRes ? maskRes.sm : null;
      if (maskRes?.changed) bindActiveTarget(usePostProcess, canvasW, canvasH);
      if (!stencilMask || !sm) {
        shader.bind();
        shader.setUniformi(spine.Shader.SAMPLER, 0);
        shader.setUniform4x4f(spine.Shader.MVP_MATRIX, mvp.values);

        batcher.begin(shader);
        skeletonRenderer.premultipliedAlpha = Boolean(isPma);
        skeletonRenderer.draw(batcher, skeleton);
        batcher.end();
        shader.unbind();
      } else {
        const origDrawOrder = skeleton.drawOrder;
        const scratch = stencilMask.scratchOrder;
        drawSlotRange(
          skeleton,
          mvp,
          isPma,
          origDrawOrder,
          scratch,
          0,
          stencilMask.bgLightStart - 1,
        );
        drawMaskedRange(
          sm,
          usePostProcess,
          canvasW,
          canvasH,
          skeleton,
          mvp,
          isPma,
          origDrawOrder,
          scratch,
          stencilMask.bgMaskIdx,
          stencilMask.bgLightStart,
          stencilMask.bgLightEnd,
        );
        drawMaskedRange(
          sm,
          usePostProcess,
          canvasW,
          canvasH,
          skeleton,
          mvp,
          isPma,
          origDrawOrder,
          scratch,
          stencilMask.chaMaskIdx,
          stencilMask.chaLightStart,
          stencilMask.chaLightEnd,
        );
        drawSlotRange(
          skeleton,
          mvp,
          isPma,
          origDrawOrder,
          scratch,
          stencilMask.chaMaskIdx + 1,
          origDrawOrder.length - 1,
        );
      }
    }

    updateCameraMaskLag(delta, activeCharInfo.value);
  }

  if (usePostProcess) {
    postController.renderToScreen();
  }

  bokehLayerRef.value?.tick(now, delta);
  glitterLayerRef.value?.tick(now, delta);
};

const initWebGL = () => {
  const canvas = canvasRef.value;
  if (!canvas) {
    throw new Error("Canvas element not found.");
  }

  renderScale = Math.min(window.devicePixelRatio || 1, 1.25);
  canvas.width = Math.round(windowOriginalWidth * renderScale);
  canvas.height = Math.round(windowOriginalHeight * renderScale);

  const config = {
    alpha: false,
    premultipliedAlpha: false,
    antialias: true,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: "high-performance",
  };
  gl =
    canvas.getContext("webgl2", config) ||
    canvas.getContext("webgl", config) ||
    canvas.getContext("experimental-webgl", config);
  if (!gl) {
    throw new Error("WebGL is unavailable.");
  }

  shader = spine.Shader.newTwoColoredTextured(gl);
  batcher = new spine.PolygonBatcher(gl);
  skeletonRenderer = new spine.SkeletonRenderer(gl);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  if (spine.GLTexture) spine.GLTexture.DISABLE_UNPACK_PREMULTIPLIED_ALPHA_WEBGL = true;
  assetManager = new spine.AssetManager(gl);

  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0, 0, 0.067, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);

  isDragging = false;
  canvas.addEventListener("pointerdown", onCanvasPointerDown);
  canvas.addEventListener("pointermove", onCanvasPointerMove);
  window.addEventListener("pointerup", endTouchInteraction);
  window.addEventListener("pointercancel", endTouchInteraction);

  lastFrameTime = 0;
  animationFrameId = requestAnimationFrame(renderLoop);
};

const wpListener = {
  applyUserProperties: function (properties) {
    if (properties.ba_click_fx?.value !== undefined) {
      userConfig.baClickFx = Boolean(properties.ba_click_fx.value);
      if (userConfig.baClickFx) {
        if (!baClickFx) createBaClickFx();
        syncBaClickFx();
      } else {
        destroyBaClickFx();
      }
    }
    if (properties.ba_click_fx_click?.value !== undefined)
      userConfig.baClickFxClick = Boolean(properties.ba_click_fx_click.value);
    if (properties.ba_click_fx_trail?.value !== undefined)
      userConfig.baClickFxTrail = Boolean(properties.ba_click_fx_trail.value);
    if (properties.edit_mode?.value !== undefined) {
      userConfig.editMode = properties.edit_mode.value;
      disableTouchEvent =
        userConfig.editMode ||
        Boolean(currentTalkAnim) ||
        !activeCharacter?.hasStartedIdle;
      syncBaClickFx();
      if (activeCharacter) {
        if (userConfig.editMode) {
          activeCharacter.stopIdleR();
        } else {
          activeCharacter.startIdleRTimer();
        }
      }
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
      userConfig.subtitleColor = parseWeColor(properties.subtitle_color.value);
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
    if (activeCharacter) {
      activeCharacter.updateTransformAndBounds({ preserveSubtitle: true });
      activeCharacter.updateAudioVolumes();
    }
  },
  setPaused: function (isPaused) {
    isWpPaused = Boolean(isPaused);
    syncPauseState();
  },
};
window.wallpaperPropertyListener = wpListener;

const isInteractionReady = () => {
  if (!activeCharacter || userConfig.editMode || disableTouchEvent) return false;
  if (!activeCharacter.hasStartedIdle) return false;
  const track0Name =
    activeCharacter.spineStudent?.state?.getCurrent(0)?.animation?.name || "";
  return track0Name.startsWith("Idle") && !track0Name.startsWith("Start_");
};

const setBonePosition = (ev) => {
  if (!isInteractionReady()) return;
  const { x: pointx, y: pointy } = getCanvasPointerPos(ev);
  if (currentTouchBoneInfo.length > 0) {
    currentTouchBoneInfo[2] = pointx;
    currentTouchBoneInfo[3] = pointy;
    return;
  }

  const bounds = activeCharacter.touchBounds;
  let matchedOtherHitbox = false;

  Object.entries(activeCharacter.touchBoneMap).forEach(([actionKey, value]) => {
    if (
      actionKey === "look" ||
      value == null ||
      !bounds[actionKey] ||
      matchedOtherHitbox
    )
      return;

    if (
      checkInBounds(
        pointx,
        pointy,
        value.point.x,
        value.point.y,
        bounds[actionKey][0],
        bounds[actionKey][1],
        bounds[actionKey][2] || 0,
        bounds[actionKey][3] || 0,
        bounds[actionKey][4] || 0,
      )
    ) {
      activeCharacter.stopIdleR();
      if (actionKey === "talk") {
        disableTouchEvent = true;
        activeCharacter.spineTalkAnimationControl();
      } else {
        currentTouchBoneInfo = [
          value.controlBone || value.bone,
          { x: pointx, y: pointy },
          pointx,
          pointy,
          actionKey,
        ];
        activeCharacter.spineAnimationControl(actionKey, "main");
      }
      matchedOtherHitbox = true;
    }
  });

  if (!matchedOtherHitbox && activeCharacter.touchBoneMap.look) {
    const lookEntry = activeCharacter.touchBoneMap.look;
    activeCharacter.stopIdleR();
    currentTouchBoneInfo = [
      lookEntry.controlBone || lookEntry.bone,
      { x: pointx, y: pointy },
      pointx,
      pointy,
      "look",
    ];
    activeCharacter.spineAnimationControl("look", "main");
  }
};

const handleResize = () => {
  windowOriginalWidth = Math.max(1, window.innerWidth);
  windowOriginalHeight = Math.max(1, window.innerHeight);
  renderScale = Math.min(window.devicePixelRatio || 1, 1.25);
  const w = Math.max(1, Math.round(windowOriginalWidth * renderScale));
  const h = Math.max(1, Math.round(windowOriginalHeight * renderScale));
  const canvas = canvasRef.value;
  if (canvas) {
    canvas.width = w;
    canvas.height = h;
  }
  if (gl) {
    gl.viewport(0, 0, w, h);
  }
  postController?.resize?.(w, h);
  activeCharacter?.updateTransformAndBounds();
};

const handleVisibilityChange = () => {
  isTabHidden = document.hidden;
  syncPauseState();
};

watch(
  () => props.currentPlay,
  async (newPlay) => {
    if (!playRule || !infoMap) return;
    await loadActiveCharacter(newPlay);
  },
);

let isUnmounted = false;

onMounted(async () => {
  window.addEventListener("resize", handleBaClickResize);
  window.addEventListener("pointerdown", handleBaClickPointerDown);
  window.addEventListener("pointermove", handleBaClickPointerMove);
  window.addEventListener("pointerup", handleBaClickPointerUp);
  window.addEventListener("pointercancel", handleBaClickPointerUp);
  initWebGL();
  window.addEventListener("resize", handleResize);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  await fetchData();
  if (isUnmounted) return;

  if (props.currentPlay) {
    await loadActiveCharacter(props.currentPlay);
    if (isUnmounted) return;
  }
  try {
    createBaClickFx();
    syncBaClickFx();
  } catch (error) {
    console.warn("[ba-click-fx] initialization skipped", error);
    destroyBaClickFx();
  }
});

onUnmounted(() => {
  isUnmounted = true;
  characterLoadToken += 1;
  if (window.wallpaperPropertyListener === wpListener) {
    delete window.wallpaperPropertyListener;
  }
  window.removeEventListener("resize", handleResize);
  window.removeEventListener("resize", handleBaClickResize);
  window.removeEventListener("pointerdown", handleBaClickPointerDown);
  window.removeEventListener("pointermove", handleBaClickPointerMove);
  window.removeEventListener("pointerup", handleBaClickPointerUp);
  window.removeEventListener("pointercancel", handleBaClickPointerUp);
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  destroyBaClickFx();
  window.removeEventListener("pointermove", onEditPointerMove);
  window.removeEventListener("pointerup", onEditPointerUp);

  const canvas = canvasRef.value;
  if (canvas) {
    canvas.removeEventListener("pointerdown", onCanvasPointerDown);
    canvas.removeEventListener("pointermove", onCanvasPointerMove);
  }
  window.removeEventListener("pointerup", endTouchInteraction);
  window.removeEventListener("pointercancel", endTouchInteraction);

  if (animationFrameId !== null) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }
  if (fadeAnimRafId !== null) {
    cancelAnimationFrame(fadeAnimRafId);
    fadeAnimRafId = null;
  }

  clearTimeout(statusTimer);
  clearSubtitle();
  if (activeCharacter) {
    activeCharacter.destroy();
    activeCharacter = null;
    window.activeCharacter = null;
  }
  if (assetManager) {
    assetManager.removeAll();
    assetManager = null;
  }
  if (shader) {
    shader.dispose?.();
    shader = null;
  }
  disposeSoftMask();
  if (batcher) {
    batcher.dispose?.();
    batcher = null;
  }
  if (postController) {
    postController.destroy();
    postController = null;
  }
  if (gl) {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    gl = null;
  }
});
</script>

<template>
  <canvas
    ref="canvasRef"
    class="main-container"
    :style="
      bokehDebugScale !== 1
        ? {
            transform: `scale(${bokehDebugScale})`,
            transformOrigin: 'center center',
          }
        : undefined
    "
  ></canvas>
  <canvas
    ref="baFxCanvasRef"
    class="ba-click-fx-canvas"
    aria-hidden="true"
  ></canvas>

  <!-- Layer Bokeh Mandiri + Kuas Spawn Mask & Seed Debugger (Tekan B saat dev) -->
  <BokehLayer
    ref="bokehLayerRef"
    :elapsed-time="bokehElapsedTime"
    :character-sid="activeCharSid"
    :character-info="activeCharInfo"
    :effect-config="activeBokehConfig"
    :user-config="userConfig"
    :fade-out-amount="effectFadeAmount"
    :mask-offset="maskLagOffset"
    :paused="isPaused"
    :debug-mode="IS_DEV ? userConfig.debugShowDragArea : false"
    @update:debug-scale="bokehDebugScale = $event"
  />

  <GlitterLayer
    ref="glitterLayerRef"
    :elapsed-time="bokehElapsedTime"
    :character-sid="activeCharSid"
    :character-info="activeCharInfo"
    :effect-config="activeGlitterConfig"
    :user-config="userConfig"
    :fade-out-amount="effectFadeAmount"
    :mask-offset="maskLagOffset"
    :paused="isPaused"
    :debug-mode="IS_DEV ? userConfig.debugShowDragArea : false"
    :style="
      bokehDebugScale !== 1
        ? {
            transform: `scale(${bokehDebugScale})`,
            transformOrigin: 'center center',
          }
        : undefined
    "
  />

  <div class="main-container main-container-effect" ref="effectArea"></div>

  <div v-if="userConfig.editMode" class="edit-overlay">
    <div class="edit-toolbar">
      <button class="edit-btn" @click="copyBoundsConfig">Copy info.json</button>
      <button class="edit-btn edit-btn-danger" @click="resetCharacterLayout">
        Reset
      </button>
      <span v-if="editStatusText" class="edit-status">{{
        editStatusText
      }}</span>
    </div>

    <div
      v-for="box in editBoxes"
      :key="box.key"
      class="edit-hitbox"
      :style="{
        left: `${box.left}px`,
        top: `${box.top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
        backgroundColor: box.color,
        transform: `rotate(${box.angle}rad)`,
      }"
      @pointerdown="onEditPointerDown($event, 'hitbox', box.key, 'move')"
      @wheel="onEditHitboxWheel($event, box.key)"
    >
      <div
        class="edit-rotate-handle"
        @pointerdown="onEditPointerDown($event, 'hitbox', box.key, 'rotate')"
      ></div>
      <span class="edit-hitbox-label">{{ box.label }}</span>
      <div
        class="edit-resize-handle"
        @pointerdown="onEditPointerDown($event, 'hitbox', box.key, 'resize')"
      ></div>
    </div>
  </div>

  <transition name="vn-sub-fade">
    <div
      v-if="
        (userConfig.subtitleShow && displayedSubtitleLines.length > 0) ||
        userConfig.editMode
      "
      class="vn-subtitle-wrapper"
      :class="{ 'is-editing': userConfig.editMode }"
      :style="subtitleWrapperStyle"
      @pointerdown="onEditPointerDown($event, 'subtitle', null, 'move')"
    >
      <div
        v-for="(line, index) in displayedSubtitleLines"
        :key="index"
        class="vn-subtitle-line"
        :style="subtitleTextStyle"
      >
        <span class="subtitle-dash">—</span>
        <span class="subtitle-text">{{ line }}</span>
      </div>
    </div>
  </transition>
</template>

<style scoped>
.main-container {
  display: block;
  width: 100%;
  height: 100%;
  overflow: hidden;
  z-index: -1;
}

.ba-click-fx-canvas {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 8;
  pointer-events: none;
  mix-blend-mode: screen;
}

.main-container.main-container-effect {
  z-index: 4;
  background-color: #000000;
  opacity: 0;
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
}

.edit-overlay {
  position: fixed;
  inset: 0;
  z-index: 6;
  pointer-events: none;
}

.edit-toolbar {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 8px;
  background: rgba(15, 20, 28, 0.85);
  border: 1px solid rgba(255, 255, 255, 0.2);
  color: #f4f6f8;
  font-family: "Noto Sans";
  font-size: 12px;
  pointer-events: auto;
  backdrop-filter: blur(6px);
}

.edit-btn {
  padding: 4px 10px;
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.edit-btn:hover {
  background: rgba(255, 255, 255, 0.22);
}

.edit-btn-danger {
  border-color: rgba(248, 113, 113, 0.5);
  background: rgba(239, 68, 68, 0.25);
}

.edit-btn-danger:hover {
  background: rgba(239, 68, 68, 0.45);
}

.edit-status {
  color: #4ade80;
  font-weight: 600;
}

.edit-hitbox {
  position: absolute;
  box-sizing: border-box;
  border: 2px dashed #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: move;
  pointer-events: auto;
  user-select: none;
}

.edit-hitbox-label {
  color: #ffffff;
  font-family: "Noto Sans";
  font-size: 12px;
  font-weight: 700;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
  pointer-events: none;
}

.edit-rotate-handle {
  position: absolute;
  top: -22px;
  left: 50%;
  transform: translateX(-50%);
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #38bdf8;
  border: 2px solid #0f172a;
  cursor: grab;
  pointer-events: auto;
}

.edit-rotate-handle::after {
  content: "";
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  width: 2px;
  height: 10px;
  background: #ffffff;
}

.edit-resize-handle {
  position: absolute;
  right: -6px;
  bottom: -6px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #ffffff;
  border: 2px solid #0f172a;
  cursor: nwse-resize;
  pointer-events: auto;
}

.vn-subtitle-wrapper {
  position: fixed;
  z-index: 7;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  box-sizing: border-box;
  min-width: 280px;
  padding: 8px 12px;
  pointer-events: none;
}

.vn-subtitle-wrapper.is-editing {
  border: 2px dashed #38bdf8;
  border-radius: 6px;
  cursor: move;
  pointer-events: auto;
  user-select: none;
}

.vn-subtitle-line {
  display: flex;
  align-items: flex-start;
  gap: 0.35em;
  font-family: "Noto Sans";
  font-weight: 500;
  line-height: 1.42;
  text-align: left;
  color: #ffffff;
  text-shadow:
    0 1px 3px rgba(0, 0, 0, 0.92),
    0 0 8px rgba(0, 0, 0, 0.65);
}

.subtitle-dash {
  flex-shrink: 0;
}

.subtitle-text {
  white-space: pre-line;
}

.vn-subtitle-line + .vn-subtitle-line {
  margin-top: 4px;
}

.vn-sub-fade-enter-active,
.vn-sub-fade-leave-active {
  transition: opacity 0.25s ease;
}

.vn-sub-fade-enter-from,
.vn-sub-fade-leave-to {
  opacity: 0;
}
</style>
