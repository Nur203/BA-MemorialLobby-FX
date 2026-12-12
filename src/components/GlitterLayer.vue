<script setup>
import { ref, reactive, watch, onMounted, onUnmounted } from "vue";
import { clamp, loadImageCached, parseColorRgb } from "../js/effectUtils.js";
import { saveDevFile, onDevJsonUpdate } from "../composables/useDevTools.js";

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

const IS_DEV = import.meta.env.DEV;
const PHASES = ["beforeZoom", "duringZoom", "afterZoom"];
const MASK_W = 160;
const MASK_H = 90;
const MASK_STORAGE_PREFIX = "ba_glitter_mask_v1_";

const GLITTER_CONFIG = {
  seed: 4049,
  timeline: {
    zoomStart: 4.5,
    zoomEnd: 15.5,
  },
  beforeZoom: {
    count: 42,
    minSize: 1.5,
    maxSize: 4.2,
    opacity: 0.72,
    speed: 0.008,
    twinkleSpeed: 2.2,
  },
  duringZoom: {
    count: 52,
    minSize: 1.6,
    maxSize: 4.8,
    opacity: 0.82,
    speed: 0.01,
    twinkleSpeed: 2.6,
  },
  afterZoom: {
    count: 46,
    minSize: 1.5,
    maxSize: 4.5,
    opacity: 0.78,
    speed: 0.009,
    twinkleSpeed: 2.4,
  },
};

const glitterCanvasRef = ref(null);
const debugCanvasRef = ref(null);
const hudRef = ref(null);

const hudPos = reactive({
  x: 16,
  y: 16,
  dragging: false,
  offsetX: 0,
  offsetY: 0,
});

const debugState = reactive({
  open: IS_DEV ? props.debugMode : false,
  activePhase: "beforeZoom",
  phaseLock: "auto",
  brushMode: "paint",
  brushSize: 14,
  seed: GLITTER_CONFIG.seed,
  freezeParticles: false,
  showMaskOverlay: true,
  statusMsg: "",
  overrides: {
    beforeZoom: {},
    duringZoom: {},
    afterZoom: {},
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

const maskBuffers = {};
const maskGrids = {
  beforeZoom: new Uint8Array(MASK_W * MASK_H),
  duringZoom: new Uint8Array(MASK_W * MASK_H),
  afterZoom: new Uint8Array(MASK_W * MASK_H),
};
const validMaskPoints = {
  beforeZoom: [],
  duringZoom: [],
  afterZoom: [],
};

for (const phase of PHASES) {
  const c = document.createElement("canvas");
  c.width = MASK_W;
  c.height = MASK_H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  maskBuffers[phase] = { canvas: c, ctx };
}

let gl = null;
let renderer = null;
let isContextLost = false;
let debugCtx = null;
let wasClearedWhenDisabled = false;
let lastTime = 0;
let renderScale = 1;
let viewW = window.innerWidth;
let viewH = window.innerHeight;
const getRefScale = () => clamp(Math.min(viewW / 1920, viewH / 1080), 0.5, 2.0);

const glitterPools = {
  beforeZoom: [],
  duringZoom: [],
  afterZoom: [],
};

const phaseWeights = {
  beforeZoom: 1,
  duringZoom: 0,
  afterZoom: 0,
};

let statusTimer = null;
const flashStatus = (msg) => {
  if (!IS_DEV) return;
  clearTimeout(statusTimer);
  debugState.statusMsg = msg;
  statusTimer = setTimeout(() => {
    debugState.statusMsg = "";
  }, 2200);
};

const createSeededRandom = (seedVal) => {
  let t = seedVal >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
};

// ============================================================================
// DRAG & DROP PANEL STUDIO (HUD)
// ============================================================================
const onHudDragStart = (e) => {
  if (!IS_DEV || e.target.closest("button")) return;
  e.preventDefault();
  hudPos.dragging = true;
  hudPos.offsetX = e.clientX - hudPos.x;
  hudPos.offsetY = e.clientY - hudPos.y;
  window.addEventListener("pointermove", onHudDragMove);
  window.addEventListener("pointerup", onHudDragEnd);
};

const onHudDragMove = (e) => {
  if (!hudPos.dragging) return;
  const hudEl = hudRef.value;
  const maxW = window.innerWidth - (hudEl ? hudEl.offsetWidth : 290) - 8;
  const maxH = window.innerHeight - (hudEl ? hudEl.offsetHeight : 460) - 8;
  hudPos.x = clamp(e.clientX - hudPos.offsetX, 8, Math.max(8, maxW));
  hudPos.y = clamp(e.clientY - hudPos.offsetY, 8, Math.max(8, maxH));
};

const onHudDragEnd = () => {
  hudPos.dragging = false;
  window.removeEventListener("pointermove", onHudDragMove);
  window.removeEventListener("pointerup", onHudDragEnd);
};

// ============================================================================
// SISTEM SPAWN MASK (.PNG STATIS + KUAS DEV & EXPORT PNG)
// ============================================================================
const extractValidPointsForPhase = (phase) => {
  const { ctx } = maskBuffers[phase];
  const { data } = ctx.getImageData(0, 0, MASK_W, MASK_H);
  const grid = maskGrids[phase];
  const points = [];

  for (let y = 0; y < MASK_H; y++) {
    for (let x = 0; x < MASK_W; x++) {
      const pIdx = y * MASK_W + x;
      const idx = pIdx * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      if (r > 100 && r > g + 40 && r > b + 40) {
        grid[pIdx] = 1;
        points.push({
          normX: (x + 0.5) / MASK_W,
          normY: (y + 0.5) / MASK_H,
        });
      } else {
        grid[pIdx] = 0;
      }
    }
  }
  validMaskPoints[phase] = points;
  validPointCounts[phase] = points.length;
};

const isPointAllowedByMask = (phaseKey, normX, normY) => {
  const pts = validMaskPoints[phaseKey];
  if (!pts || pts.length === 0) return false;
  if (normX < 0 || normX > 1 || normY < 0 || normY > 1) return false;

  const gx = clamp(Math.floor(normX * MASK_W), 0, MASK_W - 1);
  const gy = clamp(Math.floor(normY * MASK_H), 0, MASK_H - 1);
  return maskGrids[phaseKey][gy * MASK_W + gx] === 1;
};

const samplePointFromMask = (phaseKey, rng) => {
  const pts = validMaskPoints[phaseKey];
  if (!pts || pts.length === 0) return null;
  const base = pts[Math.floor(rng() * pts.length)];
  const jitterX = ((rng() - 0.5) / MASK_W) * 0.85;
  const jitterY = ((rng() - 0.5) / MASK_H) * 0.85;
  return {
    x: clamp(base.normX + jitterX, 0.002, 0.998),
    y: clamp(base.normY + jitterY, 0.002, 0.998),
  };
};

const fillFullMaskForPhase = (phase) => {
  const { ctx } = maskBuffers[phase];
  ctx.fillStyle = "#ff0000";
  ctx.fillRect(0, 0, MASK_W, MASK_H);
  extractValidPointsForPhase(phase);
};

const clearActiveMaskToBlack = () => {
  if (!IS_DEV) return;
  const phase = debugState.activePhase;
  const { ctx } = maskBuffers[phase];
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, MASK_W, MASK_H);
  extractValidPointsForPhase(phase);
  saveMasksToLocalStorage();
  rebuildAllPools();
  flashStatus(`Mask [${phase}] cleared`);
};

const resetActiveMaskToFull = () => {
  if (!IS_DEV) return;
  const phase = debugState.activePhase;
  fillFullMaskForPhase(phase);
  saveMasksToLocalStorage();
  rebuildAllPools();
  flashStatus(`Mask [${phase}] reset to full`);
};

const copyActiveMaskToAllPhases = () => {
  if (!IS_DEV) return;
  const srcPhase = debugState.activePhase;
  const srcCanvas = maskBuffers[srcPhase].canvas;
  for (const targetPhase of PHASES) {
    if (targetPhase === srcPhase) continue;
    const { ctx } = maskBuffers[targetPhase];
    ctx.clearRect(0, 0, MASK_W, MASK_H);
    ctx.drawImage(srcCanvas, 0, 0);
    extractValidPointsForPhase(targetPhase);
  }
  saveMasksToLocalStorage();
  rebuildAllPools();
  flashStatus(`Mask [${srcPhase}] copied to all phases`);
};

const saveMasksToLocalStorage = () => {
  if (!IS_DEV) return;
  try {
    const payload = {};
    for (const phase of PHASES) {
      payload[phase] = maskBuffers[phase].canvas.toDataURL("image/png");
    }
    localStorage.setItem(
      `${MASK_STORAGE_PREFIX}${props.characterSid}`,
      JSON.stringify(payload),
    );
  } catch (_) {}
};

const drawImageToMaskBuffer = async (phase, url, isStale) => {
  const img = await loadImageCached(url);
  if (isStale?.()) return;
  const { ctx } = maskBuffers[phase];
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, MASK_W, MASK_H);
  ctx.drawImage(img, 0, 0, MASK_W, MASK_H);
  extractValidPointsForPhase(phase);
};

const resolvedMaskDirBySid = new Map();

const isImageAvailable = async (url) => {
  if (!url || url.startsWith("data:") || !/^https?:$/i.test(window.location.protocol)) {
    return true;
  }
  try {
    const res = await fetch(url, { method: "HEAD" });
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    return res.ok && ct.startsWith("image/");
  } catch (_) {
    return false;
  }
};

const getGlitterMaskCandidates = (sourceUrl, sid, phase) => {
  if (sourceUrl && /^(?:data:|https?:)/i.test(sourceUrl)) {
    return [{ dir: null, url: sourceUrl }];
  }
  const raw = sourceUrl ? String(sourceUrl) : "";
  const nestedMatch = raw.match(/^\.?\/?masks\/([^/]+)\/([^/]+)$/i);
  const flatMatch = raw.match(/^\.?\/?masks\/([^/]+)$/i);
  const fileName = nestedMatch
    ? nestedMatch[2]
    : flatMatch
      ? flatMatch[1]
      : raw && !raw.includes("/")
        ? raw
        : `glitter_${phase}.png`;

  const cacheKey = sid || "default";
  const cachedDir = resolvedMaskDirBySid.get(cacheKey);
  const candidates = [];
  const add = (dir, url) => {
    if (!url || candidates.some((c) => c.url === url)) return;
    candidates.push({ dir, url });
  };

  if (nestedMatch) {
    add(`./masks/${nestedMatch[1]}/`, raw);
    if (cachedDir) add(cachedDir, `${cachedDir}${fileName}`);
    add("./masks/", `./masks/${fileName}`);
    if (sid && sid !== "default") add(`./masks/${sid}/`, `./masks/${sid}/${fileName}`);
    add("./masks/default/", `./masks/default/${fileName}`);
  } else {
    if (cachedDir) add(cachedDir, `${cachedDir}${fileName}`);
    add("./masks/", `./masks/${fileName}`);
    if (sid && sid !== "default") add(`./masks/${sid}/`, `./masks/${sid}/${fileName}`);
    add("./masks/default/", `./masks/default/${fileName}`);
    if (raw && raw !== `./masks/${fileName}`) add(null, raw);
  }
  return candidates;
};

const loadMasksForCharacter = async (isStale) => {
  const sid =
    props.characterSid && props.characterSid !== "default"
      ? props.characterSid
      : props.characterInfo?.sid || "default";
  let savedMap = null;
  if (IS_DEV) {
    try {
      const storageKey = `${MASK_STORAGE_PREFIX}${props.characterSid}`;
      const raw = localStorage.getItem(storageKey);
      if (raw) savedMap = JSON.parse(raw);
    } catch (_) {}
  }

  const infoMasks =
    props.effectConfig?.masks || props.characterInfo?.glitterMasks || {};
  const fallbackSingleMask =
    props.effectConfig?.mask ?? props.characterInfo?.glitterMask ?? null;

  const loadPhase = async (phase) => {
    const savedUrl = IS_DEV ? savedMap?.[phase] : null;
    if (savedUrl) {
      try {
        await drawImageToMaskBuffer(phase, savedUrl, isStale);
        return;
      } catch (_) {}
    }
    const sourceUrl = infoMasks[phase] || fallbackSingleMask || null;
    const candidates = getGlitterMaskCandidates(sourceUrl, sid, phase);
    for (const cand of candidates) {
      if (!(await isImageAvailable(cand.url))) continue;
      try {
        await drawImageToMaskBuffer(phase, cand.url, isStale);
        if (cand.dir) resolvedMaskDirBySid.set(sid || "default", cand.dir);
        return;
      } catch (_) {}
    }
    if (isStale?.()) return;
    fillFullMaskForPhase(phase);
  };

  if (PHASES.length > 0) {
    await loadPhase(PHASES[0]);
    if (isStale?.()) return;
    if (PHASES.length > 1) {
      await Promise.all(PHASES.slice(1).map((phase) => loadPhase(phase)));
    }
  }
};

const paintAtClientPos = (clientX, clientY, mode) => {
  if (!IS_DEV) return;
  const canvas = debugCanvasRef.value;
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const screenNx = (clientX - rect.left) / Math.max(1, rect.width);
  const screenNy = (clientY - rect.top) / Math.max(1, rect.height);

  const camX = props.maskOffset?.x ?? 0;
  const camY = props.maskOffset?.y ?? 0;
  const camScale = Math.max(0.05, props.maskOffset?.scale ?? 1);

  const nx = clamp(0.5 + (screenNx - 0.5 - camX) / camScale, 0, 1);
  const ny = clamp(0.5 + (screenNy - 0.5 - camY) / camScale, 0, 1);

  const gx = nx * MASK_W;
  const gy = ny * MASK_H;
  const phase = debugState.activePhase;
  const { ctx } = maskBuffers[phase];

  ctx.fillStyle = mode === "paint" ? "#ff0000" : "#000000";
  ctx.beginPath();
  ctx.arc(gx, gy, debugState.brushSize, 0, Math.PI * 2);
  ctx.fill();

  extractValidPointsForPhase(phase);
};

const onDebugPointerDown = (e) => {
  if (!IS_DEV || !debugState.open) return;
  e.preventDefault();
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
  rebuildAllPools();
};

const onDebugWheel = (e) => {
  if (!IS_DEV || !debugState.open) return;
  e.preventDefault();
  const step = e.deltaY < 0 ? 2 : -2;
  debugState.brushSize = clamp(debugState.brushSize + step, 3, 45);
};

const exportActiveMaskPng = () => {
  if (!IS_DEV) return;
  const phase = debugState.activePhase;
  const link = document.createElement("a");
  link.download = `glitter_${phase}.png`;
  link.href = maskBuffers[phase].canvas.toDataURL("image/png");
  link.click();
  flashStatus(`Exported glitter_${phase}.png`);
};

const saveActiveMaskPng = async () => {
  if (!IS_DEV) return;
  const phase = debugState.activePhase;
  const dataUrl = maskBuffers[phase].canvas.toDataURL("image/png");
  const result = await saveDevFile(`masks/glitter_${phase}.png`, { dataUrl });
  flashStatus(result.ok ? `Saved masks/glitter_${phase}.png` : `Save failed: ${result.error}`);
};

const saveAllMasksPng = async () => {
  if (!IS_DEV) return;
  for (const phase of PHASES) {
    const dataUrl = maskBuffers[phase].canvas.toDataURL("image/png");
    const result = await saveDevFile(`masks/glitter_${phase}.png`, { dataUrl });
    if (!result.ok) {
      flashStatus(`Save failed (${phase}): ${result.error}`);
      return;
    }
  }
  flashStatus("Saved all 3 glitter masks");
};

const EMPTY_OBJ = Object.freeze({});
const reusableTimeline = { zoomStart: 4.5, zoomEnd: 15.5 };
const reusablePhaseConfigs = {
  beforeZoom: {},
  duringZoom: {},
  afterZoom: {},
};

const fillTimeline = (out) => {
  const charTl =
    props.effectConfig?.timeline ||
    props.characterInfo?.glitterTimeline ||
    props.characterInfo?.bokehTimeline ||
    EMPTY_OBJ;
  const zoomStart = Math.max(
    0,
    Number(charTl.zoomStart ?? GLITTER_CONFIG.timeline.zoomStart) || 0,
  );
  const zoomEnd = Math.max(
    zoomStart,
    Number(charTl.zoomEnd ?? GLITTER_CONFIG.timeline.zoomEnd) || zoomStart,
  );
  out.zoomStart = zoomStart;
  out.zoomEnd = zoomEnd;
  return out;
};

const getTimeline = () => fillTimeline({ zoomStart: 4.5, zoomEnd: 15.5 });

const fillPhaseConfig = (target, phaseKey) => {
  const base = GLITTER_CONFIG[phaseKey];
  const charCfg =
    (props.effectConfig?.layers || props.characterInfo?.glitterLayers)?.[
      phaseKey
    ] || EMPTY_OBJ;
  const devOv = IS_DEV ? debugState.overrides[phaseKey] || EMPTY_OBJ : EMPTY_OBJ;
  const rawOpacity = Number(devOv.opacity ?? charCfg.opacity ?? base.opacity);
  const rawSpeed = Number(devOv.speed ?? charCfg.speed ?? base.speed);

  target.enabled =
    (props.effectConfig?.enabled ?? props.characterInfo?.glitter ?? true) !==
      false && (charCfg.enabled ?? true);
  target.count = Math.max(
    0,
    Math.min(180, Math.round(devOv.count ?? charCfg.count ?? base.count)),
  );
  target.minSize = Math.max(
    0.5,
    Number(devOv.minSize ?? charCfg.minSize ?? base.minSize) || base.minSize,
  );
  target.maxSize = Math.max(
    1.0,
    Number(devOv.maxSize ?? charCfg.maxSize ?? base.maxSize) || base.maxSize,
  );
  target.opacity = Math.max(
    0,
    Number.isFinite(rawOpacity) ? rawOpacity : base.opacity,
  );
  target.speed = Math.max(0, Number.isFinite(rawSpeed) ? rawSpeed : base.speed);
  target.twinkleSpeed = Math.max(
    0.2,
    Number(devOv.twinkleSpeed ?? charCfg.twinkleSpeed ?? base.twinkleSpeed) ||
      base.twinkleSpeed,
  );
  return target;
};

const getPhaseConfig = (phaseKey) => fillPhaseConfig({}, phaseKey);

const createGlitterParticle = (
  slotIndex,
  phaseKey,
  cfg,
  initial = true,
  respawnSeq = 0,
) => {
  const phaseSalt =
    phaseKey === "duringZoom" ? 911 : phaseKey === "afterZoom" ? 1733 : 307;
  const rng = createSeededRandom(
    Number(debugState.seed || GLITTER_CONFIG.seed) +
      phaseSalt +
      slotIndex * 197 +
      (initial ? 0 : (respawnSeq + 1) * 7919),
  );

  const minS = Math.min(cfg.minSize, cfg.maxSize);
  const maxS = Math.max(minS, cfg.maxSize);
  const sizePx = (minS + rng() * (maxS - minS)) * renderScale;
  const angle = rng() * Math.PI * 2;
  const drift = cfg.speed * (0.5 + rng() * 0.8);
  const spawn = samplePointFromMask(phaseKey, rng);

  return {
    slotIndex,
    respawnSeq,
    hidden: !spawn,
    x: spawn ? spawn.x : -1,
    y: spawn ? spawn.y : -1,
    vx: Math.cos(angle) * drift * 0.65,
    vy: Math.sin(angle) * drift * 0.5 - cfg.speed * 0.55,
    size: sizePx,
    phaseOffset: rng() * Math.PI * 2,
    twinkleFreq: cfg.twinkleSpeed * (0.7 + rng() * 0.7),
    peakAlpha: 0.45 + rng() * 0.55,
  };
};

const syncPoolForPhase = (phaseKey, cfg) => {
  const pool = glitterPools[phaseKey];
  while (pool.length < cfg.count) {
    pool.push(createGlitterParticle(pool.length, phaseKey, cfg, true, 0));
  }
  if (pool.length > cfg.count) {
    pool.length = cfg.count;
  }
};

const rebuildAllPools = () => {
  for (const phaseKey of PHASES) {
    glitterPools[phaseKey] = [];
    syncPoolForPhase(phaseKey, getPhaseConfig(phaseKey));
  }
};

const updateOverride = (phaseKey, field, rawVal) => {
  if (!IS_DEV) return;
  debugState.overrides[phaseKey][field] = Number(rawVal);
  if (field === "count") {
    syncPoolForPhase(phaseKey, getPhaseConfig(phaseKey));
  }
};

const resetPhaseOverride = (phaseKey) => {
  if (!IS_DEV) return;
  debugState.overrides[phaseKey] = {};
  syncPoolForPhase(phaseKey, getPhaseConfig(phaseKey));
  flashStatus(`Glitter [${phaseKey}] reset`);
};

const rerollGlitterSeed = () => {
  if (!IS_DEV) return;
  debugState.seed = Math.floor(Math.random() * 99999) + 1;
  rebuildAllPools();
  flashStatus(`Seed: ${debugState.seed}`);
};

const buildGlitterJsonConfig = () => ({
  seed: debugState.seed,
  timeline: getTimeline(),
  masks: {
    beforeZoom: "./masks/glitter_beforeZoom.png",
    duringZoom: "./masks/glitter_duringZoom.png",
    afterZoom: "./masks/glitter_afterZoom.png",
  },
  layers: {
    beforeZoom: getPhaseConfig("beforeZoom"),
    duringZoom: getPhaseConfig("duringZoom"),
    afterZoom: getPhaseConfig("afterZoom"),
  },
});

const copyGlitterJson = async () => {
  if (!IS_DEV) return;
  try {
    await navigator.clipboard.writeText(JSON.stringify(buildGlitterJsonConfig(), null, 2));
    flashStatus("Copied glitter.json config");
  } catch (_) {
    flashStatus("Clipboard copy failed");
  }
};

const saveGlitterJson = async () => {
  if (!IS_DEV) return;
  const sid = String(props.characterSid || "default");
  let existing = {};
  try {
    const res = await fetch("./glitter.json", { cache: "no-store" });
    if (res.ok) existing = await res.json();
  } catch (_) {}
  const targetKey = existing[sid] ? sid : "default";
  const merged = { ...existing, [targetKey]: buildGlitterJsonConfig() };
  const result = await saveDevFile("glitter.json", { content: merged });
  flashStatus(result.ok ? "Saved public/glitter.json" : `Save failed: ${result.error}`);
};

const createWebGLGlitterRenderer = (glCtx) => {
  if (!glCtx || glCtx.isContextLost?.()) return null;
  const vsSource = `
    attribute vec2 a_pos;
    attribute vec2 a_uv;
    attribute vec4 a_color;
    varying vec2 v_uv;
    varying vec4 v_color;
    void main() {
      gl_Position = vec4(a_pos, 0.0, 1.0);
      v_uv = a_uv;
      v_color = a_color;
    }
  `;

  const fsSource = `
    precision mediump float;
    varying vec2 v_uv;
    varying vec4 v_color;
    void main() {
      float d = length(v_uv);
      if (d > 1.0) discard;
      float core = pow(max(0.0, 1.0 - d), 2.4);
      float halo = pow(max(0.0, 1.0 - d), 1.1) * 0.45;
      float alpha = clamp(core + halo, 0.0, 1.0) * v_color.a;
      gl_FragColor = vec4(v_color.rgb, alpha);
    }
  `;

  const compile = (type, src) => {
    const s = glCtx.createShader(type);
    if (!s) return null;
    glCtx.shaderSource(s, src);
    glCtx.compileShader(s);
    if (!glCtx.getShaderParameter(s, glCtx.COMPILE_STATUS)) {
      glCtx.deleteShader(s);
      return null;
    }
    return s;
  };

  const vs = compile(glCtx.VERTEX_SHADER, vsSource);
  const fs = compile(glCtx.FRAGMENT_SHADER, fsSource);
  if (!vs || !fs) {
    if (vs) glCtx.deleteShader(vs);
    if (fs) glCtx.deleteShader(fs);
    return null;
  }

  let program = glCtx.createProgram();
  if (!program) {
    glCtx.deleteShader(vs);
    glCtx.deleteShader(fs);
    return null;
  }
  glCtx.attachShader(program, vs);
  glCtx.attachShader(program, fs);
  glCtx.linkProgram(program);
  glCtx.deleteShader(vs);
  glCtx.deleteShader(fs);
  if (!glCtx.getProgramParameter(program, glCtx.LINK_STATUS)) {
    glCtx.deleteProgram(program);
    return null;
  }

  let buffer = glCtx.createBuffer();
  if (!buffer) {
    glCtx.deleteProgram(program);
    return null;
  }
  let disposed = false;
  const aPos = glCtx.getAttribLocation(program, "a_pos");
  const aUv = glCtx.getAttribLocation(program, "a_uv");
  const aColor = glCtx.getAttribLocation(program, "a_color");

  const MAX_PARTICLES = 360;
  const FLOATS_PER_VERTEX = 8;
  const vertexData = new Float32Array(MAX_PARTICLES * 6 * FLOATS_PER_VERTEX);
  glCtx.bindBuffer(glCtx.ARRAY_BUFFER, buffer);
  glCtx.bufferData(glCtx.ARRAY_BUFFER, vertexData.byteLength, glCtx.DYNAMIC_DRAW);
  glCtx.bindBuffer(glCtx.ARRAY_BUFFER, null);
  let vertexCount = 0;

  return {
    begin() {
      vertexCount = 0;
    },
    pushPoint(cx, cy, radius, canvasW, canvasH, r, g, b, a) {
      if (vertexCount + 6 > MAX_PARTICLES * 6) return;
      if (canvasW <= 0 || canvasH <= 0) return;
      const x0 = ((cx - radius) / canvasW) * 2 - 1;
      const x1 = ((cx + radius) / canvasW) * 2 - 1;
      const y0 = 1 - ((cy - radius) / canvasH) * 2;
      const y1 = 1 - ((cy + radius) / canvasH) * 2;

      let offset = vertexCount * FLOATS_PER_VERTEX;
      vertexData[offset++] = x0; vertexData[offset++] = y0; vertexData[offset++] = -1; vertexData[offset++] = -1;
      vertexData[offset++] = r; vertexData[offset++] = g; vertexData[offset++] = b; vertexData[offset++] = a;
      vertexData[offset++] = x1; vertexData[offset++] = y0; vertexData[offset++] = 1; vertexData[offset++] = -1;
      vertexData[offset++] = r; vertexData[offset++] = g; vertexData[offset++] = b; vertexData[offset++] = a;
      vertexData[offset++] = x0; vertexData[offset++] = y1; vertexData[offset++] = -1; vertexData[offset++] = 1;
      vertexData[offset++] = r; vertexData[offset++] = g; vertexData[offset++] = b; vertexData[offset++] = a;
      vertexData[offset++] = x0; vertexData[offset++] = y1; vertexData[offset++] = -1; vertexData[offset++] = 1;
      vertexData[offset++] = r; vertexData[offset++] = g; vertexData[offset++] = b; vertexData[offset++] = a;
      vertexData[offset++] = x1; vertexData[offset++] = y0; vertexData[offset++] = 1; vertexData[offset++] = -1;
      vertexData[offset++] = r; vertexData[offset++] = g; vertexData[offset++] = b; vertexData[offset++] = a;
      vertexData[offset++] = x1; vertexData[offset++] = y1; vertexData[offset++] = 1; vertexData[offset++] = 1;
      vertexData[offset++] = r; vertexData[offset++] = g; vertexData[offset++] = b; vertexData[offset++] = a;
      vertexCount += 6;
    },
    flush() {
      if (disposed || vertexCount === 0 || !glCtx || glCtx.isContextLost?.()) return;
      glCtx.useProgram(program);
      glCtx.bindBuffer(glCtx.ARRAY_BUFFER, buffer);
      glCtx.bufferSubData(
        glCtx.ARRAY_BUFFER,
        0,
        vertexData.subarray(0, vertexCount * FLOATS_PER_VERTEX),
      );

      const stride = FLOATS_PER_VERTEX * 4;
      glCtx.enableVertexAttribArray(aPos);
      glCtx.vertexAttribPointer(aPos, 2, glCtx.FLOAT, false, stride, 0);
      glCtx.enableVertexAttribArray(aUv);
      glCtx.vertexAttribPointer(aUv, 2, glCtx.FLOAT, false, stride, 8);
      glCtx.enableVertexAttribArray(aColor);
      glCtx.vertexAttribPointer(aColor, 4, glCtx.FLOAT, false, stride, 16);

      glCtx.disable(glCtx.DEPTH_TEST);
      glCtx.disable(glCtx.CULL_FACE);
      glCtx.enable(glCtx.BLEND);
      glCtx.blendFuncSeparate(
        glCtx.SRC_ALPHA,
        glCtx.ONE_MINUS_SRC_ALPHA,
        glCtx.ONE,
        glCtx.ONE_MINUS_SRC_ALPHA,
      );
      glCtx.drawArrays(glCtx.TRIANGLES, 0, vertexCount);

      glCtx.disableVertexAttribArray(aPos);
      glCtx.disableVertexAttribArray(aUv);
      glCtx.disableVertexAttribArray(aColor);
      glCtx.bindBuffer(glCtx.ARRAY_BUFFER, null);
      glCtx.useProgram(null);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (glCtx && !glCtx.isContextLost?.()) {
        if (buffer) glCtx.deleteBuffer(buffer);
        if (program) glCtx.deleteProgram(program);
      }
      buffer = null;
      program = null;
    },
  };
};

const drawDebugOverlay = () => {
  if (!IS_DEV || !debugCtx || !debugCanvasRef.value) return;
  const canvas = debugCanvasRef.value;
  debugCtx.clearRect(0, 0, canvas.width, canvas.height);

  if (!debugState.open) return;

  const camX = props.maskOffset?.x ?? 0;
  const camY = props.maskOffset?.y ?? 0;
  const camScale = props.maskOffset?.scale ?? 1;

  if (debugState.showMaskOverlay) {
    const editingMaskCanvas = maskBuffers[debugState.activePhase].canvas;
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

  if (pointerCursor.visible) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    const cx = (pointerCursor.x - rect.left) * scaleX;
    const cy = (pointerCursor.y - rect.top) * scaleY;
    const brushPx = (debugState.brushSize / MASK_W) * canvas.width * camScale;

    debugCtx.strokeStyle =
      debugState.brushMode === "paint" ? "#ff3b3b" : "#38bdf8";
    debugCtx.lineWidth = 2;
    debugCtx.beginPath();
    debugCtx.arc(cx, cy, brushPx, 0, Math.PI * 2);
    debugCtx.stroke();
  }
};

const renderFrame = (now, externalDelta) => {
  if (props.paused) {
    lastTime = 0;
    return;
  }
  if (isContextLost || !gl || !renderer || gl.isContextLost?.()) return;

  const rawDelta = Number.isFinite(externalDelta)
    ? Math.min(externalDelta, 0.05)
    : lastTime
      ? Math.min((now - lastTime) / 1000, 0.05)
      : 0;
  lastTime = now;
  const delta = IS_DEV && debugState.freezeParticles ? 0 : rawDelta;

  const canvas = glitterCanvasRef.value;
  const w = canvas ? canvas.width : 0;
  const h = canvas ? canvas.height : 0;
  if (w <= 0 || h <= 0) return;

  const showFlag =
    props.userConfig?.glitterShow ?? props.userConfig?.glittershow ?? true;
  if (
    showFlag === false ||
    (props.effectConfig?.enabled ?? props.characterInfo?.glitter) === false
  ) {
    if (!wasClearedWhenDisabled) {
      gl.clear(gl.COLOR_BUFFER_BIT);
      wasClearedWhenDisabled = true;
    }
    if (IS_DEV) drawDebugOverlay();
    return;
  }

  const { zoomStart, zoomEnd } = fillTimeline(reusableTimeline);
  const lock = IS_DEV ? debugState.phaseLock : "auto";
  const t = lock === "auto" ? props.elapsedTime : 0;

  let activePhase = "beforeZoom";
  if (lock !== "auto") {
    activePhase = lock;
  } else if (t >= zoomEnd) {
    activePhase = "afterZoom";
  } else if (t >= zoomStart) {
    activePhase = "duringZoom";
  }

  const fadeMultiplier = clamp(1 - (props.fadeOutAmount ?? 0), 0, 1);
  if (fadeMultiplier <= 0.002) {
    if (!wasClearedWhenDisabled) {
      gl.clear(gl.COLOR_BUFFER_BIT);
      wasClearedWhenDisabled = true;
    }
    if (IS_DEV) drawDebugOverlay();
    return;
  }

  wasClearedWhenDisabled = false;
  gl.clear(gl.COLOR_BUFFER_BIT);

  const blend = lock !== "auto" ? 1 : Math.min(1, rawDelta * 3.5);
  for (const key of PHASES) {
    const target = key === activePhase ? 1 : 0;
    phaseWeights[key] += (target - phaseWeights[key]) * blend;
  }

  const [normR, normG, normB] = cachedNormColor;

  const camX = props.maskOffset?.x ?? 0;
  const camY = props.maskOffset?.y ?? 0;
  const camScale = props.maskOffset?.scale ?? 1;

  for (const phaseKey of PHASES) {
    fillPhaseConfig(reusablePhaseConfigs[phaseKey], phaseKey);
  }
  const phaseConfigs = reusablePhaseConfigs;

  const rawGlobalOpacity = Number(props.userConfig?.glitterOpacity ?? 1.0);
  const globalOpacity = Number.isFinite(rawGlobalOpacity)
    ? Math.max(0, rawGlobalOpacity)
    : 1.0;

  renderer.begin();
  for (const phaseKey of PHASES) {
    const cfg = phaseConfigs[phaseKey];
    if (
      !cfg.enabled ||
      cfg.count <= 0 ||
      cfg.opacity * globalOpacity <= 0 ||
      !validMaskPoints[phaseKey]?.length
    ) {
      continue;
    }

    syncPoolForPhase(phaseKey, cfg);
    const weight = phaseWeights[phaseKey];
    if (weight <= 0.004 && lock === "auto") continue;

    const pool = glitterPools[phaseKey];
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (p.hidden) {
        const nextPos = samplePointFromMask(
          phaseKey,
          createSeededRandom(
            Number(debugState.seed || GLITTER_CONFIG.seed) +
              i * 131 +
              (p.respawnSeq || 0) * 7919,
          ),
        );
        if (!nextPos) continue;
        p.hidden = false;
        p.x = nextPos.x;
        p.y = nextPos.y;
      }
      if (delta > 0) {
        const nextX = p.x + p.vx * delta;
        const nextY = p.y + p.vy * delta;
        if (
          nextX >= -0.02 &&
          nextX <= 1.02 &&
          nextY >= -0.02 &&
          nextY <= 1.02 &&
          isPointAllowedByMask(phaseKey, nextX, nextY)
        ) {
          p.x = nextX;
          p.y = nextY;
        } else {
          p.respawnSeq = (p.respawnSeq || 0) + 1;
          const rng = createSeededRandom(
            Number(debugState.seed || GLITTER_CONFIG.seed) +
              i * 131 +
              p.respawnSeq * 7919,
          );
          const nextPos = samplePointFromMask(phaseKey, rng);
          if (!nextPos) {
            p.hidden = true;
            continue;
          }
          p.x = nextPos.x;
          p.y = nextPos.y;
        }
        p.phaseOffset += p.twinkleFreq * delta;
      }

      const wave = 0.5 + 0.5 * Math.sin(p.phaseOffset);
      const twinkle = Math.pow(wave, 2.2);
      const alpha =
        cfg.opacity * globalOpacity * p.peakAlpha * twinkle * weight * fadeMultiplier;
      if (alpha <= 0.002) continue;

      const worldX = 0.5 + (p.x - 0.5) * camScale + camX;
      const worldY = 0.5 + (p.y - 0.5) * camScale + camY;

      renderer.pushPoint(
        worldX * w,
        worldY * h,
        p.size * (0.65 + 0.45 * twinkle) * camScale * getRefScale(),
        w,
        h,
        normR,
        normG,
        normB,
        alpha,
      );
    }
  }
  renderer.flush();

  if (IS_DEV) drawDebugOverlay();
};

const handleKeyDown = (e) => {
  if (!IS_DEV) return;
  const tag = e.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === "g" || e.key === "G") {
    debugState.open = !debugState.open;
  }
};

const handleResize = () => {
  renderScale = 0.75;
  viewW = window.innerWidth;
  viewH = window.innerHeight;
  const canvas = glitterCanvasRef.value;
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
    debugState.open = IS_DEV ? Boolean(val) : false;
  },
);

let cachedNormColor = [1, 248 / 255, 232 / 255];
const syncGlitterColor = () => {
  const [r, g, b] = parseColorRgb(
    props.effectConfig?.color ?? props.characterInfo?.glitterColor,
    [255, 248, 232],
  );
  cachedNormColor = [r / 255, g / 255, b / 255];
};
watch(
  () => [props.effectConfig?.color, props.characterInfo?.glitterColor],
  syncGlitterColor,
  { immediate: true },
);

let loadToken = 0;
let isUnmounted = false;
let unsubDevGlitter = null;

watch(
  () => [props.characterSid, props.characterInfo, props.effectConfig],
  async () => {
    const token = ++loadToken;
    debugState.seed =
      Number(
        props.effectConfig?.seed ??
          props.characterInfo?.glitterSeed ??
          GLITTER_CONFIG.seed,
      ) || 4049;
    debugState.overrides = { beforeZoom: {}, duringZoom: {}, afterZoom: {} };
    const isStale = () => isUnmounted || token !== loadToken;
    await loadMasksForCharacter(isStale);
    if (isStale()) return;
    rebuildAllPools();
  },
);

const initGlitterWebGL = (canvas) => {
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
  renderer = createWebGLGlitterRenderer(gl);
  return Boolean(renderer);
};

const handleGlitterContextLost = (e) => {
  e.preventDefault();
  isContextLost = true;
  lastTime = 0;
  if (renderer) {
    renderer.dispose();
    renderer = null;
  }
};

const handleGlitterContextRestored = () => {
  if (isUnmounted) return;
  const canvas = glitterCanvasRef.value;
  if (!canvas) return;
  handleResize();
  if (initGlitterWebGL(canvas)) {
    isContextLost = false;
    wasClearedWhenDisabled = false;
    lastTime = 0;
  }
};

onMounted(async () => {
  handleResize();
  const canvas = glitterCanvasRef.value;
  if (!canvas) return;
  canvas.addEventListener("webglcontextlost", handleGlitterContextLost);
  canvas.addEventListener("webglcontextrestored", handleGlitterContextRestored);
  if (!initGlitterWebGL(canvas)) return;

  debugState.seed =
    Number(
      props.effectConfig?.seed ??
        props.characterInfo?.glitterSeed ??
        GLITTER_CONFIG.seed,
    ) || 4049;
  const token = ++loadToken;
  const isStale = () => isUnmounted || token !== loadToken;
  window.addEventListener("resize", handleResize);
  await loadMasksForCharacter(isStale);
  if (isUnmounted) return;
  if (token === loadToken) {
    rebuildAllPools();
  }

  if (IS_DEV) {
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("pointerup", onDebugPointerUp);
    unsubDevGlitter = onDevJsonUpdate("glitter.json", () => {
      debugState.overrides = { beforeZoom: {}, duringZoom: {}, afterZoom: {} };
      syncGlitterColor();
      rebuildAllPools();
      flashStatus("Hot-reloaded glitter.json");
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
    window.removeEventListener("pointermove", onHudDragMove);
    window.removeEventListener("pointerup", onHudDragEnd);
    unsubDevGlitter?.();
    unsubDevGlitter = null;
  }
  window.removeEventListener("resize", handleResize);
  const canvas = glitterCanvasRef.value;
  if (canvas) {
    canvas.removeEventListener("webglcontextlost", handleGlitterContextLost);
    canvas.removeEventListener("webglcontextrestored", handleGlitterContextRestored);
  }
  clearTimeout(statusTimer);
  if (renderer) {
    renderer.dispose();
    renderer = null;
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
  <div class="glitter-layer-root">
    <canvas ref="glitterCanvasRef" class="glitter-canvas"></canvas>

    <canvas
      v-if="IS_DEV"
      ref="debugCanvasRef"
      class="glitter-debug-canvas"
      :class="{ 'is-interactive': debugState.open }"
      @pointerdown="onDebugPointerDown"
      @pointermove="onDebugPointerMove"
      @pointerleave="pointerCursor.visible = false"
      @wheel="onDebugWheel"
      @contextmenu.prevent
    ></canvas>

    <div
      v-if="IS_DEV && debugState.open"
      ref="hudRef"
      class="glitter-hud"
      :style="{ left: `${hudPos.x}px`, top: `${hudPos.y}px` }"
      @pointerdown.stop
    >
      <div
        class="ghud-header is-draggable"
        title="Drag to move"
        @pointerdown="onHudDragStart"
      >
        <strong>Glitter Inspector [G]</strong>
        <button class="ghud-close" @click="debugState.open = false">×</button>
      </div>

      <div class="ghud-section">
        <div class="ghud-label">
          Phase Mask (<span class="ghud-num">{{
            validPointCounts[debugState.activePhase]
          }}</span>
          px)
        </div>
        <div class="ghud-row ghud-seg">
          <button
            v-for="ph in PHASES"
            :key="ph"
            class="ghud-btn tab"
            :class="{ active: debugState.activePhase === ph }"
            @click="
              debugState.activePhase = ph;
              debugState.phaseLock = ph;
            "
          >
            {{ ph.replace("Zoom", "") }}
          </button>
        </div>
        <div class="ghud-row">
          <button class="ghud-btn full" @click="copyActiveMaskToAllPhases">
            Copy Mask to All Phases
          </button>
        </div>
      </div>

      <div class="ghud-section">
        <div class="ghud-label">Mask Brush</div>
        <div class="ghud-row ghud-seg">
          <button
            class="ghud-btn tab"
            :class="{ active: debugState.brushMode === 'paint' }"
            @click="debugState.brushMode = 'paint'"
          >
            Paint
          </button>
          <button
            class="ghud-btn tab"
            :class="{ active: debugState.brushMode === 'erase' }"
            @click="debugState.brushMode = 'erase'"
          >
            Erase
          </button>
        </div>
        <div class="ghud-row">
          <span>
            Brush Size:
            <strong class="ghud-num">{{ debugState.brushSize }}</strong>
          </span>
          <input
            type="range"
            min="3"
            max="45"
            v-model.number="debugState.brushSize"
          />
        </div>
        <div class="ghud-row">
          <button class="ghud-btn" @click="resetActiveMaskToFull">Full</button>
          <button class="ghud-btn danger" @click="clearActiveMaskToBlack">
            Clear
          </button>
          <button class="ghud-btn" @click="exportActiveMaskPng">
            Export PNG
          </button>
        </div>
        <div class="ghud-row">
          <button class="ghud-btn" @click="saveActiveMaskPng">Save Mask</button>
          <button class="ghud-btn" @click="saveAllMasksPng">Save All Masks</button>
        </div>
      </div>

      <div class="ghud-section">
        <div class="ghud-label">Parameters</div>
        <div class="ghud-row">
          <span>Count</span>
          <input
            type="range"
            min="0"
            max="140"
            step="2"
            :value="getPhaseConfig(debugState.activePhase).count"
            @input="
              updateOverride(
                debugState.activePhase,
                'count',
                $event.target.value,
              )
            "
          />
          <strong class="ghud-num">{{
            getPhaseConfig(debugState.activePhase).count
          }}</strong>
        </div>

        <div class="ghud-row">
          <span>Max Size</span>
          <input
            type="range"
            min="1.5"
            max="8"
            step="0.2"
            :value="getPhaseConfig(debugState.activePhase).maxSize"
            @input="
              updateOverride(
                debugState.activePhase,
                'maxSize',
                $event.target.value,
              )
            "
          />
          <strong class="ghud-num">{{
            getPhaseConfig(debugState.activePhase).maxSize.toFixed(1)
          }}</strong>
        </div>

        <div class="ghud-row">
          <span>Opacity</span>
          <input
            type="range"
            min="0.05"
            max="1"
            step="0.05"
            :value="getPhaseConfig(debugState.activePhase).opacity"
            @input="
              updateOverride(
                debugState.activePhase,
                'opacity',
                $event.target.value,
              )
            "
          />
          <strong class="ghud-num">{{
            getPhaseConfig(debugState.activePhase).opacity.toFixed(2)
          }}</strong>
        </div>

        <div class="ghud-row">
          <span>Twinkle</span>
          <input
            type="range"
            min="0.5"
            max="6"
            step="0.2"
            :value="getPhaseConfig(debugState.activePhase).twinkleSpeed"
            @input="
              updateOverride(
                debugState.activePhase,
                'twinkleSpeed',
                $event.target.value,
              )
            "
          />
          <strong class="ghud-num">{{
            getPhaseConfig(debugState.activePhase).twinkleSpeed.toFixed(1)
          }}</strong>
        </div>
      </div>

      <div class="ghud-section">
        <div class="ghud-label">Playback &amp; Seed</div>
        <div class="ghud-row">
          <button class="ghud-btn" @click="rerollGlitterSeed">
            Seed (<span class="ghud-num">{{ debugState.seed }}</span
            >)
          </button>
          <button
            class="ghud-btn"
            @click="resetPhaseOverride(debugState.activePhase)"
          >
            Reset
          </button>
          <button
            class="ghud-btn"
            :class="{ active: debugState.freezeParticles }"
            @click="debugState.freezeParticles = !debugState.freezeParticles"
          >
            {{ debugState.freezeParticles ? "Resume" : "Freeze" }}
          </button>
        </div>
        <div class="ghud-row">
          <label class="ghud-check">
            <input type="checkbox" v-model="debugState.showMaskOverlay" />
            Show Mask
          </label>
        </div>
      </div>

      <div class="ghud-row">
        <button class="ghud-btn primary" @click="copyGlitterJson">
          Copy glitter.json
        </button>
        <button class="ghud-btn primary" @click="saveGlitterJson">
          Save glitter.json
        </button>
      </div>

      <div v-if="debugState.statusMsg" class="ghud-status">
        {{ debugState.statusMsg }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.glitter-layer-root {
  position: fixed;
  inset: 0;
  z-index: 3;
  pointer-events: none;
}

.glitter-canvas,
.glitter-debug-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}

.glitter-canvas {
  mix-blend-mode: screen;
}

.glitter-debug-canvas.is-interactive {
  pointer-events: auto;
  cursor: none;
}

.glitter-hud {
  position: fixed;
  z-index: 25;
  width: 310px;
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  padding: 10px;
  border-radius: 3px;
  background: #18212e;
  border: 1px solid #324259;
  color: #e8eff7;
  font-family: "Noto Sans";
  font-size: 11px;
  pointer-events: auto;
}

.ghud-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid #324259;
  user-select: none;
}

.ghud-header.is-draggable {
  cursor: grab;
}

.ghud-header.is-draggable:active {
  cursor: grabbing;
}

.ghud-close {
  background: transparent;
  border: none;
  color: #8fa3bd;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
}

.ghud-close:hover {
  color: #e8eff7;
}

.ghud-section {
  margin-bottom: 8px;
  padding-bottom: 7px;
  border-bottom: 1px solid #263447;
}

.ghud-label {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #8fa3bd;
  margin-bottom: 5px;
}

.ghud-row {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 5px;
}

.ghud-row:last-child {
  margin-bottom: 0;
}

.ghud-row span {
  min-width: 56px;
  color: #c6d4e5;
}

.ghud-row input[type="range"] {
  flex: 1;
  min-width: 0;
}

.ghud-seg {
  display: flex;
  gap: 0;
}

.ghud-seg .ghud-btn {
  border-radius: 0;
  margin-left: -1px;
}

.ghud-seg .ghud-btn:first-child {
  margin-left: 0;
  border-top-left-radius: 3px;
  border-bottom-left-radius: 3px;
}

.ghud-seg .ghud-btn:last-child {
  border-top-right-radius: 3px;
  border-bottom-right-radius: 3px;
}

.ghud-seg .ghud-btn.active {
  position: relative;
  z-index: 1;
}

.ghud-num {
  font-family: monospace;
  font-variant-numeric: tabular-nums;
}

.ghud-check {
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  color: #e8eff7;
}

.ghud-btn {
  padding: 4px 7px;
  border-radius: 3px;
  border: 1px solid #324259;
  background: #222e40;
  color: #e8eff7;
  font-size: 11px;
  cursor: pointer;
}

.ghud-btn:hover {
  background: #2b3a52;
}

.ghud-btn.tab {
  flex: 1;
  text-align: center;
  text-transform: capitalize;
  font-weight: 600;
}

.ghud-btn.active,
.ghud-btn.primary {
  background: #128afa;
  border-color: #3da5ff;
  color: #ffffff;
  font-weight: 600;
}

.ghud-btn.danger {
  background: #3d2229;
  border-color: #8a3a47;
  color: #f2b8c0;
}

.ghud-btn.full {
  width: 100%;
  padding: 5px;
}

.ghud-status {
  margin-top: 6px;
  text-align: center;
  color: #4ade80;
  font-weight: 600;
}
</style>
