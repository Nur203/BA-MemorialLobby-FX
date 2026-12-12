<script setup>
import { ref, reactive, onMounted, onUnmounted, watch } from "vue";
import { createUnityPostProcessController } from "./js/unityPostProcess.js";
import { clamp, loadJsonCached } from "./js/effectUtils.js";
import { updateWorldTransformSafe, findBoneCaseInsensitive } from "./js/spineUtils.js";
import { createSoftMaskRenderer } from "./js/softMaskRenderer.js";
import { createCameraMaskLag } from "./js/cameraMaskLag.js";
import { createTouchPhysics } from "./js/touchPhysics.js";
import { CharacterObject } from "./js/CharacterObject.js";
import { useSubtitles } from "./composables/useSubtitles.js";
import { useHitboxEditor } from "./composables/useHitboxEditor.js";
import { useBaClickFx } from "./composables/useBaClickFx.js";
import { useWallpaperBridge } from "./composables/useWallpaperBridge.js";
import { useDevTools, onDevJsonUpdate } from "./composables/useDevTools.js";
import BokehLayer from "./components/BokehLayer.vue";
import GlitterLayer from "./components/GlitterLayer.vue";

const props = defineProps(["currentPlay"]);

const canvasRef = ref(null);
const bokehLayerRef = ref(null);
const glitterLayerRef = ref(null);
let gl = null;
let shader = null;
let batcher = null;
let skeletonRenderer = null;
let assetManager = null;
let animationFrameId = null;
let lastFrameTime = 0;
let lastRenderTime = 0;
let targetFps = 0;
let isContextLost = false;
let renderScale = 1;
let postController = null;
const softMaskRenderer = createSoftMaskRenderer(() => ({
  gl,
  shader,
  batcher,
  skeletonRenderer,
  postController,
}));
const syncPostProcessToggles = () => {
  postController?.setEffectToggles?.({
    chromaticAberration: userConfig.ppChromaticAberration,
    colorAdjustments: userConfig.ppColorAdjustments,
    depthOfField: userConfig.ppDepthOfField,
    liftGammaGain: userConfig.ppLiftGammaGain,
    paniniProjection: userConfig.ppPaniniProjection,
  });
};
const baFxCanvasRef = ref(null);

// State yang dikirim ke BokehLayer.vue & GlitterLayer.vue
const bokehElapsedTime = ref(0);
const bokehDebugScale = ref(1);
const activeCharSid = ref("default");
const activeCharInfo = ref({});
const activeBokehConfig = ref({});
const activeGlitterConfig = ref({});

const touchPhysics = createTouchPhysics(() => ({
  getActiveCharacter: () => activeCharacter,
  getCanvas: () => canvasRef.value,
  getViewportSize: () => ({
    width: windowOriginalWidth,
    height: windowOriginalHeight,
  }),
  getDisableTouchEvent: () => disableTouchEvent,
  setDisableTouchEvent: (v) => {
    disableTouchEvent = v;
  },
  isEditMode: () => userConfig.editMode,
  isDevPureMode: () => isDevPureMode(),
}));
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
const computeRefScale = (w, h) => clamp(Math.min(w / 1920, h / 1080), 0.5, 2.0);
const viewportRefScale = ref(computeRefScale(windowOriginalWidth, windowOriginalHeight));
const effectArea = ref(null);
const voiceRegion = "jp";

let isTabHidden = document.hidden;
let isWpPaused = false;
let wasEffectivelyPaused = isTabHidden;
const isEffectivelyPaused = () => isTabHidden || isWpPaused || isContextLost;
const isPaused = ref(isEffectivelyPaused());
let currentTalkAnim = "";
let talkSessionCounter = 0;

const DEFAULT_USER_CONFIG = {
  editMode: false,
  debugShowDragArea: false,
  bgmVolume: 0.1,
  voiceVolume: 0.3,
  l2dScale: 0.8,
  l2dOffsetX: 0,
  l2dOffsetY: 50,
  subtitleShow: true,
  subtitleSize: 30,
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

const cameraMaskLag = createCameraMaskLag(() => ({
  getActiveCharacter: () => activeCharacter,
  getCanvas: () => canvasRef.value,
  getL2dScale: () =>
    (userConfig.l2dScale || DEFAULT_USER_CONFIG.l2dScale) *
    (import.meta.env.DEV && devCanvasZoom ? devCanvasZoom.value : 1),
  getViewportSize: () => ({
    width: windowOriginalWidth,
    height: windowOriginalHeight,
  }),
  getRenderScale: () => renderScale,
  setMaskLagOffset: (x, y, scale) => {
    if (maskLagOffset.x !== x) maskLagOffset.x = x;
    if (maskLagOffset.y !== y) maskLagOffset.y = y;
    if (maskLagOffset.scale !== scale) maskLagOffset.scale = scale;
  },
  getBokehTimeline: () => activeBokehConfig.value?.timeline,
  getBokehElapsedTime: () => bokehElapsedTime.value,
}));

const userConfig = reactive({
  ...DEFAULT_USER_CONFIG,
});

const defaultSubtitlePos = {
  posX: DEFAULT_USER_CONFIG.subtitlePosX,
  posY: DEFAULT_USER_CONFIG.subtitlePosY,
};

const effectFadeAmount = ref(0);

const setEffectFadeAmount = (targetVal) => {
  effectFadeAmount.value = clamp(Number(targetVal) || 0, 0, 1);
};

const getCharacterInfo = (sid) => {
  if (!infoMap) return {};
  if (sid !== undefined && sid !== null && infoMap[sid]) {
    return infoMap[sid];
  }
  return infoMap["default"] || {};
};

const {
  syncBaClickFx,
  ensureBaClickFx,
  initBaClickFx,
  tickBaClickFx,
  attachBaClickFxListeners,
  disposeBaClickFx,
} = useBaClickFx({
  baFxCanvasRef,
  userConfig,
  isEffectivelyPaused,
});

const {
  IS_DEV,
  DevBonePicker,
  DevHitboxToggle,
  devSpineRef,
  devPlayRuleRef,
  devSubtitlesRef,
  devHitboxEdit,
  devCanvasZoom,
  isDevPureMode,
  onDevSlotOverridesUpdate,
  devControls,
  attachDevListeners,
  clearDevCharacterRefs,
  disposeDevTools,
} = useDevTools({
  getActiveCharacter: () => activeCharacter,
  userConfig,
  DEFAULT_USER_CONFIG,
  activeCharSid,
  voiceRegion,
  previewSubtitle: (opts) => previewSubtitle(opts),
  applyEditModeState: (v) => applyEditModeState(v),
  touchPhysics,
  setDisableTouchEvent: (v) => {
    disableTouchEvent = v;
  },
  getCurrentTalkAnim: () => currentTalkAnim,
});

const {
  editBoxes,
  editStatusText,
  loadSavedLayout,
  resetCharacterLayout,
  copyBoundsConfig,
  saveBoundsConfig,
  syncEditBoxes,
  onEditPointerDown,
  onEditHitboxWheel,
  applyEditModeState,
  disposeHitboxEditor,
} = useHitboxEditor({
  getActiveCharacter: () => activeCharacter,
  userConfig,
  getViewportSize: () => ({
    width: windowOriginalWidth,
    height: windowOriginalHeight,
  }),
  setDisableTouchEvent: (v) => {
    disableTouchEvent = v;
  },
  devHitboxEdit,
  getCurrentTalkAnim: () => currentTalkAnim,
  syncBaClickFx,
  defaultSubtitlePos,
});

const {
  subtitleWrapperStyle,
  subtitleTextStyle,
  displayedSubtitleLines,
  setSubtitleList,
  getSubtitleList,
  showSubtitle,
  findSubtitleEntry,
  clearSubtitle,
  pauseSubtitleTimer,
  resumeSubtitleTimer,
  beginSubtitleSession,
  endSubtitleSession,
  previewSubtitle,
  disposeSubtitles,
} = useSubtitles({
  userConfig,
  viewportRefScale,
  isEffectivelyPaused,
  getActiveCharacter: () => activeCharacter,
  getCurrentTalkAnim: () => currentTalkAnim,
  getTalkSessionCounter: () => talkSessionCounter,
});

const syncPauseState = () => {
  const paused = isEffectivelyPaused();
  if (paused === wasEffectivelyPaused) return;
  wasEffectivelyPaused = paused;
  isPaused.value = paused;
  lastFrameTime = 0;
  lastRenderTime = 0;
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
      !touchPhysics.getState().isDragging
    ) {
      activeCharacter.startIdleRTimer();
    }
    resumeSubtitleTimer();
  }
  syncBaClickFx();
};

const characterObjectDeps = {
  DEFAULT_USER_CONFIG,
  userConfig,
  effectArea,
  effectFadeAmount,
  activeCharSid,
  activeCharInfo,
  bokehElapsedTime,
  canvasRef,
  voiceRegion,
  cameraMaskLag,
  touchPhysics,
  getGl: () => gl,
  getAssetManager: () => assetManager,
  getPostController: () => postController,
  getPlayRule: () => playRule,
  getViewportSize: () => ({
    width: windowOriginalWidth,
    height: windowOriginalHeight,
  }),
  getRenderScale: () => renderScale,
  getDevCanvasZoom: () =>
    import.meta.env.DEV && devCanvasZoom ? devCanvasZoom.value : 1,
  isDevPureMode,
  getDisableTouchEvent: () => disableTouchEvent,
  setDisableTouchEvent: (v) => {
    disableTouchEvent = v;
  },
  getCurrentTalkAnim: () => currentTalkAnim,
  setCurrentTalkAnim: (v) => {
    currentTalkAnim = v;
  },
  getTalkSessionCounter: () => talkSessionCounter,
  nextTalkSessionCounter: () => ++talkSessionCounter,
  isEffectivelyPaused,
  getCharacterInfo,
  syncActiveEffectConfigs,
  setEffectFadeAmount,
  loadSavedLayout,
  syncEditBoxes,
  clearSubtitle,
  showSubtitle,
  findSubtitleEntry,
  beginSubtitleSession,
  endSubtitleSession,
};


const loadActiveCharacter = async (playConfig) => {
  const loadToken = ++characterLoadToken;
  if (activeCharacter) {
    activeCharacter.destroy();
    activeCharacter = null;
    window.activeCharacter = null;
    if (import.meta.env.DEV) {
      devSpineRef.value = null;
      devPlayRuleRef.value = null;
      devSubtitlesRef.value = [];
    }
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
  cameraMaskLag.reset();
  activeCharSid.value = playConfig.sid ?? "default";
  activeCharInfo.value = charInfo;
  syncActiveEffectConfigs(playConfig.sid);

  const nextCharacter = new CharacterObject(playConfig, characterObjectDeps);
  activeCharacter = nextCharacter;
  window.activeCharacter = activeCharacter;

  const shouldCreatePost =
    gl &&
    canvas &&
    Array.isArray(charInfo.postProcessFiles) &&
    charInfo.postProcessFiles.length > 0;

  let postResult = { status: "fulfilled", value: null };
  let initResult = { status: "rejected", reason: null };
  try {
    [postResult, initResult] = await Promise.allSettled([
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
  } catch (err) {
    initResult = { status: "rejected", reason: err };
  }

  const createdPost = postResult.status === "fulfilled" ? postResult.value : null;

  if (
    initResult.status === "rejected" ||
    loadToken !== characterLoadToken ||
    activeCharacter !== nextCharacter ||
    isUnmounted ||
    isContextLost
  ) {
    if (initResult.status === "rejected") {
      console.warn("[spineInit]", initResult.reason);
    }
    createdPost?.destroy();
    nextCharacter.destroy();
    if (activeCharacter === nextCharacter) {
      activeCharacter = null;
      window.activeCharacter = null;
      clearDevCharacterRefs();
    }
    return;
  }

  postController = createdPost;
  if (canvas) postController?.resize(canvas.width, canvas.height);
  syncPostProcessToggles();

  if (import.meta.env.DEV) {
    devSpineRef.value = nextCharacter.spineStudent;
    devPlayRuleRef.value = nextCharacter.playRule || {};
    const sidKey = String(nextCharacter.sid ?? "default");
    const loadedSubs = getSubtitleList();
    devSubtitlesRef.value = Array.isArray(loadedSubs)
      ? loadedSubs
      : loadedSubs?.[sidKey] || loadedSubs?.default || [];
  }
  if (userConfig.debugShowDragArea || userConfig.editMode) {
    disableTouchEvent = userConfig.editMode;
  } else {
    disableTouchEvent = true;
    touchPhysics.resetTouchState();
  }
  nextCharacter.begin();
  syncPauseState();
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
  setSubtitleList(loadedSubtitles);
  bokehConfigMap = loadedBokehMap || {};
  glitterConfigMap = loadedGlitterMap || {};
};

const renderLoop = (now) => {
  if (isContextLost || !gl || !shader || !batcher || !skeletonRenderer || gl.isContextLost?.()) {
    animationFrameId = null;
    return;
  }
  animationFrameId = requestAnimationFrame(renderLoop);
  if (isEffectivelyPaused()) {
    lastFrameTime = 0;
    lastRenderTime = 0;
    return;
  }

  if (targetFps > 0) {
    const minFrameMs = 1000 / targetFps;
    if (lastRenderTime && now - lastRenderTime < minFrameMs - 0.5) return;
    lastRenderTime = now;
  }

  tickBaClickFx(now);

  const maxDelta =
    targetFps > 0 ? Math.min(0.5, Math.max(0.1, (1000 / targetFps / 1000) * 1.5)) : 0.1;
  const delta = lastFrameTime ? Math.min((now - lastFrameTime) / 1000, maxDelta) : 0;
  lastFrameTime = now;

  bokehElapsedTime.value += delta;

  const canvas = canvasRef.value;
  const canvasW = canvas ? canvas.width : windowOriginalWidth * renderScale;
  const canvasH = canvas ? canvas.height : windowOriginalHeight * renderScale;
  if (canvasW <= 0 || canvasH <= 0) return;

  const usePostProcess = Boolean(postController && !postController.isBypassed());
  softMaskRenderer.bindActiveTarget(usePostProcess, canvasW, canvasH);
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
        touchPhysics.clearAppliedTouchOffset();
      }
      state.apply(skeleton);
      if (typeof beforeUpdateWorldTransforms === "function") {
        beforeUpdateWorldTransforms(delta);
      }
      updateWorldTransformSafe(skeleton, "update");

      const maskRes = stencilMask ? softMaskRenderer.ensureSoftMask(canvasW, canvasH) : null;
      const sm = maskRes ? maskRes.sm : null;
      if (maskRes?.changed) softMaskRenderer.bindActiveTarget(usePostProcess, canvasW, canvasH);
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
        softMaskRenderer.drawSlotRange(
          skeleton,
          mvp,
          isPma,
          origDrawOrder,
          scratch,
          0,
          stencilMask.bgLightStart - 1,
        );
        softMaskRenderer.drawMaskedRange(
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
        softMaskRenderer.drawMaskedRange(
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
        softMaskRenderer.drawSlotRange(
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

    cameraMaskLag.update(delta, activeCharInfo.value);
  }

  if (usePostProcess) {
    postController.renderToScreen();
  }

  bokehLayerRef.value?.tick(now, delta);
  glitterLayerRef.value?.tick(now, delta);
};

const initWebGLPipeline = (canvas) => {
  renderScale = Math.min(window.devicePixelRatio || 1, 1.25);
  canvas.width = Math.max(1, Math.round(windowOriginalWidth * renderScale));
  canvas.height = Math.max(1, Math.round(windowOriginalHeight * renderScale));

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
};

const handleContextLost = (e) => {
  e.preventDefault();
  if (isContextLost) return;
  isContextLost = true;
  characterLoadToken += 1;
  lastFrameTime = 0;
  lastRenderTime = 0;
  if (animationFrameId !== null) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }
  syncPauseState();
  softMaskRenderer.disposeSoftMask();
  if (postController) {
    postController.destroy();
    postController = null;
  }
  shader = null;
  batcher = null;
  skeletonRenderer = null;
  assetManager = null;
};

const handleContextRestored = async () => {
  if (isUnmounted) return;
  const canvas = canvasRef.value;
  if (!canvas) return;
  initWebGLPipeline(canvas);
  isContextLost = false;
  lastFrameTime = 0;
  lastRenderTime = 0;
  syncPauseState();
  if (animationFrameId === null) {
    animationFrameId = requestAnimationFrame(renderLoop);
  }
  if (playRule && infoMap && props.currentPlay) {
    await loadActiveCharacter(props.currentPlay);
  }
};

const initWebGL = () => {
  const canvas = canvasRef.value;
  if (!canvas) {
    throw new Error("Canvas element not found.");
  }

  canvas.addEventListener("webglcontextlost", handleContextLost);
  canvas.addEventListener("webglcontextrestored", handleContextRestored);
  initWebGLPipeline(canvas);

  touchPhysics.attachListeners();

  lastFrameTime = 0;
  lastRenderTime = 0;
  animationFrameId = requestAnimationFrame(renderLoop);
};

const { attachWallpaperBridge, detachWallpaperBridge } = useWallpaperBridge({
  userConfig,
  DEFAULT_USER_CONFIG,
  defaultSubtitlePos,
  getActiveCharacter: () => activeCharacter,
  ensureBaClickFx,
  syncPostProcessToggles,
  applyEditModeState,
  setWpPaused: (v) => {
    isWpPaused = v;
  },
  syncPauseState,
  setTargetFps: (fps) => {
    targetFps = fps;
    lastRenderTime = 0;
  },
});
attachWallpaperBridge();

const handleResize = () => {
  windowOriginalWidth = Math.max(1, window.innerWidth);
  windowOriginalHeight = Math.max(1, window.innerHeight);
  viewportRefScale.value = computeRefScale(windowOriginalWidth, windowOriginalHeight);
  renderScale = Math.min(window.devicePixelRatio || 1, 1.25);
  const w = Math.max(1, Math.round(windowOriginalWidth * renderScale));
  const h = Math.max(1, Math.round(windowOriginalHeight * renderScale));
  const canvas = canvasRef.value;
  if (canvas) {
    canvas.width = w;
    canvas.height = h;
  }
  if (gl && !gl.isContextLost?.()) {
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
const devJsonUnsubs = [];

onMounted(async () => {
  attachBaClickFxListeners();
  initWebGL();
  window.addEventListener("resize", handleResize);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  attachDevListeners();
  if (IS_DEV) {
    devJsonUnsubs.push(
      onDevJsonUpdate("playRule.json", (data) => {
        if (!data || typeof data !== "object") return;
        playRule = data;
        devControls?.devApplyPlayRule?.(data);
      }),
      onDevJsonUpdate("subtitles.json", (data) => {
        const nextSubs = data || {};
        setSubtitleList(nextSubs);
        const sidKey = String(activeCharSid.value ?? "default");
        devSubtitlesRef.value = Array.isArray(nextSubs)
          ? nextSubs
          : nextSubs?.[sidKey] || nextSubs?.default || [];
      }),
      onDevJsonUpdate("info.json", async (data) => {
        if (!data || typeof data !== "object") return;
        const prevInfo = getCharacterInfo(activeCharSid.value);
        infoMap = data;
        const nextInfo = getCharacterInfo(activeCharSid.value);
        activeCharInfo.value = nextInfo;
        const coreKeys = ["resourceId", "skel", "atlas", "postProcessFiles", "bgm", "extraScenes"];
        const coreChanged = coreKeys.some(
          (k) => JSON.stringify(prevInfo?.[k] ?? null) !== JSON.stringify(nextInfo?.[k] ?? null),
        );
        if (coreChanged && props.currentPlay) {
          await loadActiveCharacter(props.currentPlay);
          return;
        }
        if (activeCharacter) {
          const skeleton = activeCharacter.spineStudent?.skeleton;
          if (skeleton && nextInfo?.bones && typeof nextInfo.bones === "object") {
            const prevMap = activeCharacter.touchBoneMap || {};
            const actionPriority = ["pat1", "pat2", "cheek", "talk", "look"];
            const boneCfg = nextInfo.bones;
            const orderedKeys = [
              ...actionPriority.filter((k) => boneCfg[k]),
              ...Object.keys(boneCfg).filter(
                (k) => k !== "camera" && k !== "pan" && !actionPriority.includes(k),
              ),
            ];
            const nextMap = {};
            for (const actionKey of orderedKeys) {
              const cfg = boneCfg[actionKey];
              const hitboxName = typeof cfg === "object" ? cfg?.hitbox : cfg;
              const controlName =
                typeof cfg === "object" ? cfg?.control || cfg?.hitbox : cfg;
              const hitboxBone = hitboxName
                ? findBoneCaseInsensitive(skeleton, hitboxName)
                : null;
              if (!hitboxBone) continue;
              const controlBone =
                (controlName ? findBoneCaseInsensitive(skeleton, controlName) : null) ||
                hitboxBone;
              const prevEntry = prevMap[actionKey];
              const sameBone = prevEntry?.bone === hitboxBone;
              nextMap[actionKey] = {
                bone: hitboxBone,
                controlBone,
                initialWorldX: sameBone ? prevEntry.initialWorldX : hitboxBone.worldX,
                initialWorldY: sameBone ? prevEntry.initialWorldY : hitboxBone.worldY,
                initialWorldScale: sameBone
                  ? prevEntry.initialWorldScale
                  : Math.hypot(hitboxBone.a, hitboxBone.c) || 1,
                point: sameBone && prevEntry.point ? { ...prevEntry.point } : { x: 0, y: 0 },
              };
            }
            activeCharacter.touchBoneMap = nextMap;
            touchPhysics.resetTouchState();
          }
          activeCharacter.applySlotOverrides?.(nextInfo.slotOverrides || {});
          activeCharacter.updateTransformAndBounds({ preserveSubtitle: true });
          cameraMaskLag.reset();
          syncEditBoxes();
        }
      }),
      onDevJsonUpdate("bokeh.json", (data) => {
        bokehConfigMap = data || {};
        syncActiveEffectConfigs(activeCharSid.value);
      }),
      onDevJsonUpdate("glitter.json", (data) => {
        glitterConfigMap = data || {};
        syncActiveEffectConfigs(activeCharSid.value);
      }),
    );
  }
  await fetchData();
  if (isUnmounted) return;

  if (props.currentPlay) {
    await loadActiveCharacter(props.currentPlay);
    if (isUnmounted) return;
  }
  initBaClickFx();
});

onUnmounted(() => {
  isUnmounted = true;
  characterLoadToken += 1;
  detachWallpaperBridge();
  window.removeEventListener("resize", handleResize);
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  disposeDevTools();
  while (devJsonUnsubs.length) devJsonUnsubs.pop()();
  disposeBaClickFx();
  disposeHitboxEditor();
  touchPhysics.detachListeners();

  if (animationFrameId !== null) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }

  if (canvasRef.value) {
    canvasRef.value.removeEventListener("webglcontextlost", handleContextLost);
    canvasRef.value.removeEventListener("webglcontextrestored", handleContextRestored);
  }
  disposeSubtitles();
  if (activeCharacter) {
    activeCharacter.destroy();
    activeCharacter = null;
    window.activeCharacter = null;
    clearDevCharacterRefs();
  }
  const canDeleteGl = Boolean(gl && !gl.isContextLost?.());
  if (assetManager) {
    if (canDeleteGl) assetManager.removeAll();
    assetManager = null;
  }
  if (shader) {
    if (canDeleteGl) shader.dispose?.();
    shader = null;
  }
  softMaskRenderer.disposeSoftMask();
  if (batcher) {
    if (canDeleteGl) batcher.dispose?.();
    batcher = null;
  }
  skeletonRenderer = null;
  if (postController) {
    postController.destroy();
    postController = null;
  }
  if (gl) {
    if (canDeleteGl) gl.getExtension("WEBGL_lose_context")?.loseContext();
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
      <button v-if="IS_DEV" class="edit-btn" @click="saveBoundsConfig">Save Bounds</button>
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

  <component :is="DevHitboxToggle" v-if="IS_DEV && DevHitboxToggle" />

  <DevBonePicker
    v-if="IS_DEV && DevBonePicker"
    :spine="devSpineRef"
    :canvas="canvasRef"
    :char-sid="activeCharSid"
    :char-info="activeCharInfo"
    :play-rule="devPlayRuleRef"
    :subtitles="devSubtitlesRef"
    :dev-controls="devControls"
    @update:slot-overrides="onDevSlotOverridesUpdate"
  />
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

.dev-hitbox-pill {
  position: fixed;
  bottom: 8px;
  left: 8px;
  z-index: 9999;
  background: rgba(15, 20, 29, 0.92);
  border: 1px solid #384357;
  color: #e2e8f0;
  font: 11px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
  padding: 4px 8px;
  border-radius: 4px;
  cursor: pointer;
}

.dev-hitbox-pill:hover {
  background: #2d3748;
}

.dev-hitbox-pill.is-active {
  background: #2563eb;
  border-color: #3b82f6;
  color: #fff;
}
</style>
