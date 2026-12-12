<script setup>
import { ref, reactive, computed, watch, onMounted, onUnmounted, nextTick } from "vue";
import { matchSlotPattern } from "../js/spineUtils.js";
import { saveDevFile } from "../composables/useDevTools.js";

const IS_DEV = import.meta.env.DEV;

const props = defineProps({
  spine: { type: Object, default: null },
  canvas: { type: Object, default: null },
  charSid: { type: String, default: "default" },
  charInfo: { type: Object, default: () => ({}) },
  playRule: { type: Object, default: () => ({}) },
  subtitles: { type: Array, default: () => [] },
  devControls: { type: Object, default: null },
});

const emit = defineEmits(["update:slot-overrides"]);

const ROLES = ["none", "camera", "pan", "eyeTrack", "talk", "headpat", "headpat2", "cheek"];
const HEURISTIC_RE = /eye|head|touch|pat|look|hair|phys/i;

const overlayRef = ref(null);
const listRef = ref(null);
const isOpen = ref(true);
const pickMode = ref(false);
const activeTab = ref("bones");
const searchQuery = ref("");
const hoveredBoneName = ref("");
const selectedBoneName = ref("");
const hoveredSlotName = ref("");
const canvasZoom = ref(1);
const slotVertsScratch = [];
const copyStatus = ref("");
const boneNames = ref([]);
const talkAnims = ref([]);
const hasPat2 = ref(false);
const hasPinch = ref(false);
const roleMap = reactive({});
const slotItems = ref([]);
const slotSearch = ref("");
const slotFilter = ref("all");
const slotOverrides = reactive({});
const previewAlphas = reactive({});
const newPattern = ref("");
const selectedSlots = ref(new Set());
const batchAlpha = ref(1);
let lastSelectedIdx = -1;
let controlMap = {};
let rafId = null;
let statusTimer = null;

const SINGLETON_ROLES = new Set(["camera", "pan", "eyeTrack", "talk", "headpat", "headpat2", "cheek"]);

const setBoneRole = (boneName, role) => {
  if (!boneName) return;
  if (SINGLETON_ROLES.has(role)) {
    for (const k of Object.keys(roleMap)) {
      if (k !== boneName && roleMap[k] === role) roleMap[k] = "none";
    }
  }
  roleMap[boneName] = role;
};

const seedExistingRole = (key, entry, targetMap, nextControlMap) => {
  const hitbox = typeof entry === "object" && entry !== null ? entry.hitbox : entry;
  if (!hitbox || typeof hitbox !== "string") return;
  if (typeof entry === "object" && entry?.control) {
    nextControlMap[hitbox] = entry.control;
  }
  if (/^look/i.test(key)) targetMap[hitbox] = "eyeTrack";
  else if (/^pat2$/i.test(key)) targetMap[hitbox] = "headpat2";
  else if (/^pat/i.test(key)) targetMap[hitbox] = "headpat";
  else if (/^(cheek|chin)$/i.test(key)) targetMap[hitbox] = "cheek";
  else targetMap[hitbox] = "talk";
};

const findPriorityBone = (rawBones, regexList, excludeName = null) => {
  for (const re of regexList) {
    const match = rawBones.find((b) => b?.name && b.name !== excludeName && re.test(b.name));
    if (match) return match.name;
  }
  return null;
};

const autoMapRoles = (overwrite = false) => {
  if (!IS_DEV) return;
  const rawBones = props.spine?.skeleton?.data?.bones || [];
  const rawAnims = props.spine?.skeleton?.data?.animations || [];

  const talkSet = new Set();
  for (const a of rawAnims) {
    if (a?.name && /^Talk_\d+(_[MA])?$/i.test(a.name)) {
      talkSet.add(a.name.replace(/_[MA]$/i, ""));
    }
  }
  talkAnims.value = [...talkSet].sort(
    (a, b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0),
  );

  const assignRole = (role, regexList, excludeName = null) => {
    const target = findPriorityBone(rawBones, regexList, excludeName);
    if (!target) return null;
    const existingKey = Object.keys(roleMap).find((k) => roleMap[k] === role) || null;
    if (!overwrite && existingKey) return existingKey;
    setBoneRole(target, role);
    return target;
  };

  assignRole("eyeTrack", [/^touch_eye_key$/i, /^touch_eye$/i, /eye.*target|look/i, /^head$/i]);
  const patBone = assignRole("headpat", [/^touch_point(_?0?1)?$/i, /pat(_?0?1)?/i, /^head$/i]);

  hasPat2.value = rawAnims.some((a) => a?.name && /^Pat2(_\d+)?(_[MA])?$/i.test(a.name));
  if (hasPat2.value) {
    assignRole("headpat2", [/^touch_point_?0?2$/i, /pat.*2|touch.*2/i, /^touch_point$/i], patBone);
  } else if (overwrite) {
    for (const k of Object.keys(roleMap)) {
      if (roleMap[k] === "headpat2") roleMap[k] = "none";
    }
  }

  hasPinch.value = rawAnims.some(
    (a) => a?.name && /(?:pinch|^Touch(?:End)?_\d+(?:_[AM])?$)/i.test(a.name),
  );
  if (hasPinch.value) {
    assignRole("cheek", [/^touch_cheek$/i, /cheek|pinch/i]);
  } else if (overwrite) {
    for (const k of Object.keys(roleMap)) {
      if (roleMap[k] === "cheek") roleMap[k] = "none";
    }
  }
};

const getOverrideAlpha = (raw) => {
  if (typeof raw === "number") return raw;
  if (raw && typeof raw === "object") {
    if (raw.visible === false) return 0;
    if (typeof raw.forceAlpha === "number") return raw.forceAlpha;
    if (typeof raw.alphaMult === "number") return raw.alphaMult;
    if (typeof raw.alpha === "number") return raw.alpha;
  }
  return 1;
};

const getSlotEffectiveAlpha = (slotName) => {
  let val = 1;
  for (const [pat, raw] of Object.entries(slotOverrides)) {
    if (pat.includes("*") && matchSlotPattern(slotName, pat)) {
      val = getOverrideAlpha(raw);
    }
  }
  if (slotName in slotOverrides) {
    val = getOverrideAlpha(slotOverrides[slotName]);
  }
  if (slotName in previewAlphas) {
    val = previewAlphas[slotName];
  }
  return val;
};

const isSlotOverridden = (slotName) =>
  slotName in slotOverrides ||
  Object.keys(slotOverrides).some((p) => p.includes("*") && matchSlotPattern(slotName, p));

const emitSlotOverrides = () => {
  emit("update:slot-overrides", { ...slotOverrides, ...previewAlphas });
};

const setSlotAlpha = (key, val) => {
  const num = Number(Number(val).toFixed(2));
  if (key.includes("*") || key in slotOverrides) {
    slotOverrides[key] = num;
    delete previewAlphas[key];
  } else {
    previewAlphas[key] = num;
  }
  emitSlotOverrides();
};

const resetSlot = (key) => {
  delete previewAlphas[key];
  delete slotOverrides[key];
  emitSlotOverrides();
};

const toggleCommitOverride = (slotName) => {
  if (slotName in slotOverrides) {
    delete slotOverrides[slotName];
  } else {
    slotOverrides[slotName] = Number(getSlotEffectiveAlpha(slotName).toFixed(2));
    delete previewAlphas[slotName];
  }
  emitSlotOverrides();
};

const addPattern = () => {
  const pat = newPattern.value.trim();
  if (!pat) return;
  if (!(pat in slotOverrides)) slotOverrides[pat] = 1;
  newPattern.value = "";
  emitSlotOverrides();
};

const toggleSlotSelect = (slotName, idx, e) => {
  const next = new Set(selectedSlots.value);
  if (e?.shiftKey && lastSelectedIdx >= 0 && lastSelectedIdx < filteredSlots.value.length) {
    const start = Math.min(lastSelectedIdx, idx);
    const end = Math.max(lastSelectedIdx, idx);
    for (let i = start; i <= end; i++) {
      next.add(filteredSlots.value[i].name);
    }
  } else if (next.has(slotName)) {
    next.delete(slotName);
  } else {
    next.add(slotName);
  }
  lastSelectedIdx = idx;
  selectedSlots.value = next;
  if (next.size === 1) {
    batchAlpha.value = getSlotEffectiveAlpha([...next][0]);
  }
};

const selectVisibleSlots = () => {
  const next = new Set(selectedSlots.value);
  for (const s of filteredSlots.value) next.add(s.name);
  selectedSlots.value = next;
};

const clearSelectedSlots = () => {
  selectedSlots.value = new Set();
  lastSelectedIdx = -1;
};

const applyBatchAlpha = (val) => {
  const num = Number(Number(val).toFixed(2));
  batchAlpha.value = num;
  for (const name of selectedSlots.value) {
    if (name in slotOverrides) {
      slotOverrides[name] = num;
      delete previewAlphas[name];
    } else {
      previewAlphas[name] = num;
    }
  }
  emitSlotOverrides();
};

const resetBatchSlots = () => {
  for (const name of selectedSlots.value) {
    delete previewAlphas[name];
    delete slotOverrides[name];
  }
  batchAlpha.value = 1;
  emitSlotOverrides();
};

const commitBatchOverrides = () => {
  for (const name of selectedSlots.value) {
    slotOverrides[name] = Number(getSlotEffectiveAlpha(name).toFixed(2));
    delete previewAlphas[name];
  }
  emitSlotOverrides();
};

const scanSlots = () => {
  if (!IS_DEV) return;
  selectedSlots.value = new Set();
  lastSelectedIdx = -1;
  batchAlpha.value = 1;
  Object.keys(previewAlphas).forEach((k) => delete previewAlphas[k]);
  Object.keys(slotOverrides).forEach((k) => delete slotOverrides[k]);
  const existingOverrides = props.charInfo?.slotOverrides;
  if (existingOverrides && typeof existingOverrides === "object") {
    for (const [k, v] of Object.entries(existingOverrides)) {
      slotOverrides[k] = typeof v === "object" && v !== null ? { ...v } : v;
    }
  }

  const rawSlots = props.spine?.skeleton?.slots;
  if (!Array.isArray(rawSlots)) {
    slotItems.value = [];
    return;
  }

  const defaultSkin = props.spine?.skeleton?.data?.defaultSkin;
  const items = [];
  for (let i = 0; i < rawSlots.length; i++) {
    const slot = rawSlots[i];
    const name = slot?.data?.name;
    if (!name) continue;

    const activeAtt = slot.getAttachment?.() ?? slot.attachment ?? null;
    let defaultAtt = null;
    if (!activeAtt && defaultSkin) {
      const defName = slot.data?.attachmentName;
      if (defName && typeof defaultSkin.getAttachment === "function") {
        defaultAtt = defaultSkin.getAttachment(i, defName);
      }
      if (!defaultAtt && defaultSkin.attachments?.[i]) {
        const map = defaultSkin.attachments[i];
        const firstKey = Object.keys(map)[0];
        if (firstKey) defaultAtt = map[firstKey];
      }
    }

    const att = activeAtt || defaultAtt;
    const attachmentName = att?.name || slot.data?.attachmentName || "";
    const ctorName = att?.constructor?.name || "";
    const isMesh = Boolean(att && (/mesh/i.test(ctorName) || att.triangles));
    const attachmentType = !att
      ? "None"
      : isMesh
        ? "Mesh"
        : att.region
          ? "Region"
          : ctorName.replace(/Attachment$/i, "") || "Att";
    const regionName = att?.region?.name || att?.path || "";

    items.push({ index: i, name, attachmentName, attachmentType, isMesh, regionName });
  }
  slotItems.value = items;
};

const scanBones = () => {
  if (!IS_DEV) return;
  scanSlots();
  Object.keys(roleMap).forEach((k) => delete roleMap[k]);
  controlMap = {};

  const rawBones = props.spine?.skeleton?.data?.bones;
  if (!Array.isArray(rawBones)) {
    boneNames.value = [];
    talkAnims.value = [];
    hasPat2.value = false;
    hasPinch.value = false;
    return;
  }

  const existingMap = {};
  const existingBones = props.charInfo?.bones || {};
  Object.entries(existingBones).forEach(([key, entry]) => {
    seedExistingRole(key, entry, existingMap, controlMap);
  });
  if (typeof props.charInfo?.cameraBone === "string" && props.charInfo.cameraBone) {
    existingMap[props.charInfo.cameraBone] = "camera";
  }
  if (typeof props.charInfo?.panBone === "string" && props.charInfo.panBone) {
    existingMap[props.charInfo.panBone] = "pan";
  }

  const names = [];
  for (const b of rawBones) {
    const name = b?.name;
    if (!name) continue;
    names.push(name);
    roleMap[name] = "none";
  }
  for (const [boneName, mappedRole] of Object.entries(existingMap)) {
    if (boneName in roleMap) setBoneRole(boneName, mappedRole);
  }
  boneNames.value = names;
  autoMapRoles(false);
};

watch(() => props.spine, scanBones, { immediate: true });
if (IS_DEV) {
  watch(() => props.charInfo, scanBones);
}

const autoMapBadge = computed(() => {
  const vals = Object.values(roleMap);
  const hasLook = vals.includes("eyeTrack");
  const hasPat = vals.includes("headpat");
  const hasPat2Bone = vals.includes("headpat2");
  const hasCheekBone = vals.includes("cheek");
  const pat2Part = hasPat2.value ? ` | pat2 ${hasPat2Bone ? "✓" : "?"}` : "";
  const cheekPart = hasPinch.value ? ` | cheek ${hasCheekBone ? "✓" : "?"}` : "";
  return `look ${hasLook ? "✓" : "✗"} | pat ${hasPat ? "✓" : "✗"}${pat2Part}${cheekPart} | talk: ${talkAnims.value.length}`;
});

const filteredSlots = computed(() => {
  const q = slotSearch.value.trim().toLowerCase();
  return slotItems.value.filter((s) => {
    if (slotFilter.value === "mesh" && !s.isMesh) return false;
    if (slotFilter.value === "fx" && !/^fx_/i.test(s.name)) return false;
    if (slotFilter.value === "overridden" && !isSlotOverridden(s.name)) return false;
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      s.attachmentName.toLowerCase().includes(q) ||
      s.regionName.toLowerCase().includes(q)
    );
  });
});

const wildcardEntries = computed(() =>
  Object.entries(slotOverrides).filter(([k]) => k.includes("*")),
);

const filteredBones = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return boneNames.value;
  return boneNames.value.filter((n) => n.toLowerCase().includes(q));
});

const ROLE_COLOR_MAP = {
  camera: "#4fc3f7",
  pan: "#ffd54f",
  eyeTrack: "#64b5f6",
  headpat: "#81c784",
  headpat2: "#4db6ac",
  cheek: "#ffb74d",
  talk: "#e57373",
};

const worldToScreen = (wx, wy, rect) => {
  const m = props.spine?.mvp?.values;
  if (!m || !rect || !rect.width || !rect.height) return null;
  const ndcX = m[0] * wx + m[4] * wy + m[12];
  const ndcY = m[1] * wx + m[5] * wy + m[13];
  return {
    x: rect.left + (ndcX + 1) * 0.5 * rect.width,
    y: rect.top + (1 - ndcY) * 0.5 * rect.height,
  };
};

const boneToScreen = (bone, rect) => worldToScreen(bone.worldX, bone.worldY, rect);

const getBoneSegment = (bone, rect) => {
  const p0 = worldToScreen(bone.worldX, bone.worldY, rect);
  if (!p0) return null;
  const len = bone.data?.length || 0;
  if (len > 0) {
    const p1 = worldToScreen(bone.worldX + bone.a * len, bone.worldY + bone.c * len, rect);
    return { p0, p1, hasLength: true };
  }
  return { p0, p1: null, hasLength: false };
};

const distToSegmentSq = (px, py, x0, y0, x1, y1) => {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) return (px - x0) ** 2 + (py - y0) ** 2;
  const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / lenSq));
  const cx = x0 + t * dx;
  const cy = y0 + t * dy;
  return (px - cx) ** 2 + (py - cy) ** 2;
};

const drawCrosshair = (ctx, pos, label, color) => {
  if (!pos) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, 7, 0, Math.PI * 2);
  ctx.moveTo(pos.x - 13, pos.y);
  ctx.lineTo(pos.x + 13, pos.y);
  ctx.moveTo(pos.x, pos.y - 13);
  ctx.lineTo(pos.x, pos.y + 13);
  ctx.stroke();

  ctx.font = "12px monospace";
  const tx = pos.x + 10;
  const ty = pos.y - 10;
  const w = ctx.measureText(label).width;
  ctx.fillStyle = "rgba(0,0,0,0.75)";
  ctx.fillRect(tx - 2, ty - 11, w + 4, 14);
  ctx.fillStyle = color;
  ctx.fillText(label, tx, ty);
  ctx.restore();
};

const formatBoneLabel = (name) => {
  const role = roleMap[name];
  return role && role !== "none" ? `${name} [${role}]` : name;
};

const renderOverlay = () => {
  if (!IS_DEV) return;
  rafId = requestAnimationFrame(renderOverlay);
  if (!isOpen.value) return;
  const overlay = overlayRef.value;
  if (!overlay) return;
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (overlay.width !== w) overlay.width = w;
  if (overlay.height !== h) overlay.height = h;

  const ctx = overlay.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);

  const skeleton = props.spine?.skeleton;
  const rect = props.canvas?.getBoundingClientRect();
  if (!skeleton || !rect) return;

  if (pickMode.value) {
    ctx.lineCap = "round";
    for (const bone of skeleton.bones) {
      const seg = getBoneSegment(bone, rect);
      if (!seg) continue;
      const name = bone.data.name;
      const isSelected = selectedBoneName.value === name;
      const isHovered = hoveredBoneName.value === name;
      const roleColor = ROLE_COLOR_MAP[roleMap[name]];
      const defaultColor = seg.hasLength
        ? "rgba(239, 68, 68, 0.9)"
        : "rgba(34, 197, 94, 0.95)";
      const color = isSelected
        ? "#ffd54f"
        : isHovered
          ? "#00e5ff"
          : roleColor || defaultColor;

      if (seg.hasLength && seg.p1) {
        ctx.strokeStyle = color;
        ctx.lineWidth = isSelected || isHovered ? 2.4 : 1.6;
        ctx.beginPath();
        ctx.moveTo(seg.p0.x, seg.p0.y);
        ctx.lineTo(seg.p1.x, seg.p1.y);
        ctx.stroke();
      } else {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(seg.p0.x, seg.p0.y, isSelected || isHovered ? 3.6 : 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  if (hoveredBoneName.value && hoveredBoneName.value !== selectedBoneName.value) {
    const hb = skeleton.findBone(hoveredBoneName.value);
    if (hb) drawCrosshair(ctx, boneToScreen(hb, rect), formatBoneLabel(hb.data.name), "#00e5ff");
  }
  if (selectedBoneName.value) {
    const sb = skeleton.findBone(selectedBoneName.value);
    if (sb) drawCrosshair(ctx, boneToScreen(sb, rect), formatBoneLabel(sb.data.name), "#ffd54f");
  }
  drawHoveredSlotMesh(ctx, skeleton, rect);
};

const drawHoveredSlotMesh = (ctx, skeleton, rect) => {
  if (!hoveredSlotName.value) return;
  const slot = skeleton.findSlot(hoveredSlotName.value);
  const att = slot?.getAttachment?.() ?? slot?.attachment;
  const spineApi = window.spine;
  if (!slot || !att || !spineApi) return;

  let len = 0;
  let hullPts = 0;
  let tris = null;
  if (att instanceof spineApi.RegionAttachment) {
    len = 8;
    att.computeWorldVertices(slot, slotVertsScratch, 0, 2);
    hullPts = 4;
  } else if (att instanceof spineApi.MeshAttachment) {
    len = att.worldVerticesLength || 0;
    if (len < 4) return;
    att.computeWorldVertices(slot, 0, len, slotVertsScratch, 0, 2);
    hullPts = Math.floor((att.hullLength || 0) / 2);
    tris = att.triangles;
  } else {
    return;
  }

  const pts = [];
  let minX = Infinity;
  let minY = Infinity;
  for (let i = 0; i < len; i += 2) {
    const p = worldToScreen(slotVertsScratch[i], slotVertsScratch[i + 1], rect);
    if (!p) return;
    pts.push(p);
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
  }
  if (pts.length < 3) return;

  ctx.save();
  ctx.fillStyle = "rgba(0, 229, 255, 0.18)";
  ctx.strokeStyle = "#00e5ff";
  ctx.lineWidth = 1.5;

  if (tris && tris.length >= 3) {
    ctx.beginPath();
    for (let i = 0; i < tris.length; i += 3) {
      const a = pts[tris[i]];
      const b = pts[tris[i + 1]];
      const c = pts[tris[i + 2]];
      if (!a || !b || !c) continue;
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(c.x, c.y);
      ctx.closePath();
    }
    ctx.fill();
  }

  const outlineCount = hullPts >= 3 && hullPts <= pts.length ? hullPts : 0;
  if (outlineCount >= 3) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < outlineCount; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    if (!tris) ctx.fill();
    ctx.stroke();
  } else if (tris && tris.length >= 3) {
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }

  ctx.font = "11px monospace";
  const label = slot.data.name;
  const tw = ctx.measureText(label).width;
  const lx = minX;
  const ly = Math.max(14, minY - 4);
  ctx.fillStyle = "rgba(0, 0, 0, 0.78)";
  ctx.fillRect(lx - 2, ly - 11, tw + 4, 14);
  ctx.fillStyle = "#00e5ff";
  ctx.fillText(label, lx, ly);
  ctx.restore();
};

const findNearestBone = (clientX, clientY) => {
  const skeleton = props.spine?.skeleton;
  const rect = props.canvas?.getBoundingClientRect();
  if (!skeleton || !rect) return null;

  let nearest = null;
  let bestDistSq = Infinity;
  for (const bone of skeleton.bones) {
    const seg = getBoneSegment(bone, rect);
    if (!seg) continue;
    const d2 =
      seg.hasLength && seg.p1
        ? distToSegmentSq(clientX, clientY, seg.p0.x, seg.p0.y, seg.p1.x, seg.p1.y)
        : (seg.p0.x - clientX) ** 2 + (seg.p0.y - clientY) ** 2;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      nearest = bone;
    }
  }
  return nearest;
};

const onStagePointerMove = (e) => {
  if (!pickMode.value) return;
  const nearest = findNearestBone(e.clientX, e.clientY);
  hoveredBoneName.value = nearest?.data?.name || "";
};

const onStagePointerDown = async (e) => {
  if (!pickMode.value) return;
  e.preventDefault();
  e.stopPropagation();
  const nearest = findNearestBone(e.clientX, e.clientY);
  const name = nearest?.data?.name;
  if (!name) return;

  selectedBoneName.value = name;
  if (searchQuery.value && !name.toLowerCase().includes(searchQuery.value.trim().toLowerCase())) {
    searchQuery.value = "";
  }
  await nextTick();
  const selector = `[data-bone="${CSS.escape(name)}"]`;
  listRef.value?.querySelector(selector)?.scrollIntoView({ block: "nearest" });
};

const buildInfoEntry = () => {
  const nextBones = {};
  const defaultRotControl =
    boneNames.value.find((b) => /^touch_point_rot$/i.test(b)) || null;
  let cameraBone = null;
  let panBone = null;
  for (const name of boneNames.value) {
    const role = roleMap[name];
    if (!role || role === "none") continue;
    if (role === "camera") {
      if (!cameraBone) cameraBone = name;
      continue;
    }
    if (role === "pan") {
      if (!panBone) panBone = name;
      continue;
    }
    const entry = controlMap[name] ? { hitbox: name, control: controlMap[name] } : name;
    if (role === "headpat" && !nextBones.pat1) nextBones.pat1 = entry;
    else if (role === "headpat2" && !nextBones.pat2) {
      nextBones.pat2 = controlMap[name]
        ? { hitbox: name, control: controlMap[name] }
        : defaultRotControl && defaultRotControl !== name
          ? { hitbox: name, control: defaultRotControl }
          : name;
    }
    else if (role === "cheek" && !nextBones.cheek) nextBones.cheek = entry;
    else if (role === "eyeTrack" && !nextBones.look) nextBones.look = entry;
    else if (role === "talk" && !nextBones.talk) nextBones.talk = entry;
  }

  const sid = props.charSid || "default";
  const {
    physicsBones: _omitP,
    slotOverrides: _omitS,
    cameraBone: _omitCam,
    panBone: _omitPan,
    ...restCharInfo
  } = props.charInfo || {};
  const cleanOverrides = { ...slotOverrides };
  return {
    sid,
    entry: {
      ...restCharInfo,
      ...(cameraBone ? { cameraBone } : {}),
      ...(panBone ? { panBone } : {}),
      ...(Object.keys(cleanOverrides).length ? { slotOverrides: cleanOverrides } : {}),
      bones: nextBones,
    },
  };
};

const copyInfoJson = async () => {
  const { sid, entry } = buildInfoEntry();
  const json = JSON.stringify({ [sid]: entry }, null, 2);

  try {
    await navigator.clipboard.writeText(json);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = json;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }
  flashCopyStatus("Copied!");
};

const saveInfoJson = async () => {
  const { sid, entry } = buildInfoEntry();
  let existing = {};
  try {
    const res = await fetch("./info.json", { cache: "no-store" });
    if (res.ok) existing = await res.json();
  } catch (_) {}
  const targetKey = existing[sid] ? sid : "default";
  const prevTarget =
    existing[targetKey] && typeof existing[targetKey] === "object" ? { ...existing[targetKey] } : {};
  if (!entry.cameraBone) delete prevTarget.cameraBone;
  if (!entry.panBone) delete prevTarget.panBone;
  if (!entry.slotOverrides) delete prevTarget.slotOverrides;
  const merged = { ...existing, [targetKey]: { ...prevTarget, ...entry } };
  const result = await saveDevFile("info.json", { content: merged });
  flashCopyStatus(result.ok ? "Saved info.json!" : `Save failed: ${result.error}`);
};

const activeTrack = ref(0);
const animLoop = ref(true);
const pureMode = ref(false);
const animSearch = ref("");
const animFilter = ref("all");
const trackState = reactive({ name: "", time: 0, duration: 0, paused: false });
let animPollTimer = null;

const subEntries = ref([]);
const subPinned = ref(false);
const lastSubIdx = ref(-1);

const flashCopyStatus = (msg = "Copied!") => {
  clearTimeout(statusTimer);
  copyStatus.value = msg;
  statusTimer = setTimeout(() => {
    copyStatus.value = "";
  }, 2000);
};

const copyText = (text, msg = "Copied!") => {
  navigator.clipboard?.writeText(String(text)).then(() => flashCopyStatus(msg));
};

const mappedAnimSet = computed(() => {
  const set = new Set();
  const collect = (node) => {
    if (!node) return;
    if (Array.isArray(node)) {
      node.forEach(collect);
    } else if (typeof node === "object") {
      if (typeof node.name === "string" && node.name !== "None") {
        set.add(node.name.toLowerCase());
      }
      Object.values(node).forEach(collect);
    }
  };
  collect(props.playRule);
  return set;
});

const animItems = computed(() => {
  const rawAnims = props.spine?.skeleton?.data?.animations || [];
  const mapped = mappedAnimSet.value;
  return rawAnims.map((a) => ({
    name: a.name,
    duration: Number(a.duration || 0),
    mapped: mapped.has(a.name.toLowerCase()) || /^Talk_\d+(_[AM])?$/i.test(a.name),
  }));
});

const filteredAnims = computed(() => {
  const q = animSearch.value.trim().toLowerCase();
  return animItems.value.filter((item) => {
    if (animFilter.value === "mapped" && !item.mapped) return false;
    if (animFilter.value === "unmapped" && item.mapped) return false;
    return !q || item.name.toLowerCase().includes(q);
  });
});

const syncTrackState = () => {
  const s = props.devControls?.devGetTrackTime?.(activeTrack.value);
  if (s) {
    trackState.name = s.name || "";
    trackState.time = Number(s.time || 0);
    trackState.duration = Number(s.duration || 0);
    trackState.paused = Boolean(s.paused);
  }
};

const stopAnimPoll = () => {
  if (animPollTimer !== null) {
    clearInterval(animPollTimer);
    animPollTimer = null;
  }
};

const startAnimPoll = () => {
  stopAnimPoll();
  if (!IS_DEV || !isOpen.value || activeTab.value !== "anims") return;
  syncTrackState();
  animPollTimer = setInterval(syncTrackState, 50);
};

watch([isOpen, activeTab, activeTrack], startAnimPoll);

const playAnimRow = (name) => {
  props.devControls?.devPlayAnim?.(activeTrack.value, name, animLoop.value);
  syncTrackState();
};

const toggleTrackPause = () => {
  props.devControls?.devSetPaused?.(activeTrack.value, !trackState.paused);
  syncTrackState();
};

const seekTrackTo = (sec) => {
  props.devControls?.devSeekAnim?.(activeTrack.value, sec);
  syncTrackState();
};

const stepTrackTime = (deltaSec) => {
  seekTrackTo(trackState.time + deltaSec);
};

const clearTrackOne = () => {
  props.devControls?.devClearTrack?.(1);
  syncTrackState();
};

const resetIdleAnim = () => {
  props.devControls?.devResetIdle?.();
  syncTrackState();
};

const togglePureMode = () => {
  pureMode.value = !pureMode.value;
  props.devControls?.devSetPureMode?.(pureMode.value);
};

watch(
  [() => props.subtitles, () => props.charSid],
  ([list]) => {
    subEntries.value = Array.isArray(list)
      ? list.map((item) => ({
          anim: item?.anim || "",
          file: item?.file || "",
          subtitle: item?.subtitle || "",
          append: Boolean(item?.append),
        }))
      : [];
    lastSubIdx.value = -1;
  },
  { immediate: true },
);

const getPrevSubText = (idx, entry) => {
  if (!entry?.append || idx <= 0) return "";
  return subEntries.value[idx - 1]?.subtitle || "";
};

const previewSubRow = (idx, withAudio = true) => {
  const entry = subEntries.value[idx];
  if (!entry) return;
  lastSubIdx.value = idx;
  props.devControls?.devPreviewSubtitle?.({
    text: entry.subtitle,
    prevText: getPrevSubText(idx, entry),
    file: withAudio ? entry.file : "",
    pin: subPinned.value,
  });
};

const toggleSubPin = () => {
  subPinned.value = !subPinned.value;
  if (lastSubIdx.value >= 0 && subEntries.value[lastSubIdx.value]) {
    previewSubRow(lastSubIdx.value, false);
  }
};

const addSubLine = () => {
  const sidLower = String(props.charSid || "ch0000").toLowerCase();
  subEntries.value.push({
    anim: "Talk_01",
    file: `${sidLower}_memoriallobby_1_1.ogg`,
    subtitle: "",
    append: false,
  });
};

const buildSubtitlesRows = () =>
  subEntries.value.map((item) => {
    const out = {
      anim: item.anim,
      file: item.file,
      subtitle: item.subtitle,
    };
    if (item.append) out.append = true;
    return out;
  });

const copySubtitlesJson = () => {
  const key = props.charSid || "default";
  copyText(JSON.stringify({ [key]: buildSubtitlesRows() }, null, 2));
};

const saveSubtitlesJson = async () => {
  const key = props.charSid || "default";
  let existing = {};
  try {
    const res = await fetch("./subtitles.json", { cache: "no-store" });
    if (res.ok) existing = await res.json();
  } catch (_) {}
  const targetKey = existing[key] ? key : "default";
  const merged = { ...existing, [targetKey]: buildSubtitlesRows() };
  const result = await saveDevFile("subtitles.json", { content: merged });
  flashCopyStatus(result.ok ? "Saved subtitles.json!" : `Save failed: ${result.error}`);
};

const clonePlain = (v) => JSON.parse(JSON.stringify(v));

const editablePlayRule = ref({});
const playRuleExpanded = ref(true);
watch(
  () => props.playRule,
  (val) => {
    editablePlayRule.value = val && typeof val === "object" ? clonePlain(val) : {};
  },
  { immediate: true },
);

const NON_INTERACTIVE_RULE_KEYS = new Set(["start", "idle", "home", "idle_r", "additionalanim"]);
const INTERACTIVE_ORDER = ["pat1", "pat", "pat2", "look", "cheek", "chin", "pinch"];

const formatRuleGroupHeader = (key, subKey) => {
  const displayKey = key === "pat1" ? "pat" : key === "chin" ? "cheek" : key;
  if (subKey === "main") return `start ${displayKey}`;
  if (subKey === "after") return `end ${displayKey}`;
  return `${displayKey} ${subKey}`;
};

const detectAMPairs = (arr) => {
  const byStem = new Map();
  arr.forEach((entry, idx) => {
    const m = String(entry?.name || "").match(/^(.+)_([AM])$/i);
    if (!m) return;
    const stem = m[1];
    const suffix = m[2].toUpperCase();
    if (!byStem.has(stem)) byStem.set(stem, {});
    byStem.get(stem)[suffix] = { idx, entry };
  });
  const pairs = [];
  for (const [stem, pair] of byStem.entries()) {
    if (pair.A && pair.M) {
      pairs.push({ stem, idxA: pair.A.idx, idxM: pair.M.idx });
    }
  }
  return pairs;
};

const interactiveRuleGroups = computed(() => {
  const ruleObj = editablePlayRule.value;
  if (!ruleObj || typeof ruleObj !== "object") return [];
  const allKeys = Object.keys(ruleObj).filter(
    (k) => !NON_INTERACTIVE_RULE_KEYS.has(k) && ruleObj[k] && typeof ruleObj[k] === "object",
  );
  const orderedKeys = [
    ...INTERACTIVE_ORDER.filter((k) => allKeys.includes(k)),
    ...allKeys.filter((k) => !INTERACTIVE_ORDER.includes(k)),
  ];
  const groups = [];
  for (const key of orderedKeys) {
    const section = ruleObj[key];
    const subKeys = Object.keys(section).filter(
      (sk) => Array.isArray(section[sk]) && section[sk].length > 0,
    );
    const orderedSubs = [
      ...["main", "after"].filter((sk) => subKeys.includes(sk)),
      ...subKeys.filter((sk) => sk !== "main" && sk !== "after"),
    ];
    for (const subKey of orderedSubs) {
      const arr = section[subKey];
      const entries = arr.filter((e) => e && typeof e === "object" && e.name && e.name !== "None");
      if (!entries.length) continue;
      groups.push({
        id: `${key}.${subKey}`,
        key,
        subKey,
        header: formatRuleGroupHeader(key, subKey),
        arr,
        entries,
        pairs: detectAMPairs(arr),
      });
    }
  }
  return groups;
});

const totalAMPairs = computed(() =>
  interactiveRuleGroups.value.reduce((sum, g) => sum + g.pairs.length, 0),
);

const startIdleFadeRows = computed(() => {
  const rows = [];
  const startEntry = editablePlayRule.value?.start?.find((e) => e && (e.slot ?? 0) === 0);
  if (startEntry) {
    rows.push({ id: "start-fadeOut", label: "start fadeOut", effectKey: "fadeOut", entry: startEntry });
  }
  const idleEntry = editablePlayRule.value?.idle?.find((e) => e && (e.slot ?? 0) === 0);
  if (idleEntry) {
    rows.push({ id: "idle-fadeIn", label: "idle fadeIn", effectKey: "fadeIn", entry: idleEntry });
  }
  return rows;
});

const toggleFadeEffect = (entry, effectKey, enabled) => {
  if (!entry) return;
  if (enabled) {
    if (!entry.effect || typeof entry.effect !== "object") entry.effect = {};
    entry.effect[effectKey] = {
      delay: 0,
      duration: 0.2,
      color: "#FFFFFF",
      ...(entry.effect[effectKey] || {}),
    };
  } else if (entry.effect) {
    delete entry.effect[effectKey];
    if (Object.keys(entry.effect).length === 0) delete entry.effect;
  }
  props.devControls?.devApplyPlayRule?.(editablePlayRule.value);
};

const updateFadeEffectField = (entry, effectKey, field, rawVal) => {
  if (!entry?.effect?.[effectKey]) return;
  entry.effect[effectKey][field] = Math.round(Math.max(0, Number(rawVal) || 0) * 1000) / 1000;
  props.devControls?.devApplyPlayRule?.(editablePlayRule.value);
};

const updateFadeEffectColor = (entry, effectKey, rawVal, fallbackOnEmpty = false) => {
  if (!entry?.effect?.[effectKey]) return;
  const trimmed = String(rawVal ?? "").trim();
  if (!trimmed && fallbackOnEmpty) {
    entry.effect[effectKey].color = "#FFFFFF";
  } else if (/^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) {
    entry.effect[effectKey].color = `#${trimmed.replace(/^#/, "").toUpperCase()}`;
  } else {
    entry.effect[effectKey].color = trimmed;
  }
  props.devControls?.devApplyPlayRule?.(editablePlayRule.value);
};

const updateRuleEntrySlot = (entry, rawVal) => {
  if (!entry) return;
  entry.slot = Math.max(0, Math.floor(Number(rawVal) || 0));
  props.devControls?.devApplyPlayRule?.(editablePlayRule.value);
};

const swapAMPairInArray = (arr, idxA, idxM) => {
  const itemA = arr[idxA];
  const itemM = arr[idxM];
  if (!itemA || !itemM) return;
  const prevSlotA = itemA.slot;
  itemA.slot = itemM.slot;
  itemM.slot = prevSlotA;
  arr[idxA] = itemM;
  arr[idxM] = itemA;
};

const swapGroupAMPairs = (group) => {
  if (!group?.pairs?.length) return;
  for (const p of group.pairs) swapAMPairInArray(group.arr, p.idxA, p.idxM);
  props.devControls?.devApplyPlayRule?.(editablePlayRule.value);
  flashCopyStatus(`Swapped ${group.header}`);
};

const swapAllAMPairs = () => {
  let count = 0;
  for (const g of interactiveRuleGroups.value) {
    for (const p of g.pairs) {
      swapAMPairInArray(g.arr, p.idxA, p.idxM);
      count += 1;
    }
  }
  if (!count) return;
  props.devControls?.devApplyPlayRule?.(editablePlayRule.value);
  flashCopyStatus(`Swapped ${count} _A/_M pairs`);
};

const savePlayRuleJson = async () => {
  try {
    let existing = {};
    try {
      const res = await fetch("./playRule.json", { cache: "no-store" });
      if (res.ok) existing = await res.json();
    } catch (_) {}
    const sid = String(props.charSid || "default");
    const infoSid = String(props.charInfo?.sid || "");
    const resId = String(props.charInfo?.resourceId || "");
    const targetKey =
      (sid !== "default" && existing[sid] ? sid : null) ||
      (infoSid && existing[infoSid] ? infoSid : null) ||
      (resId && existing[resId] ? resId : null) ||
      (sid !== "default" ? sid : "default");
    const prevTarget = existing[targetKey] && typeof existing[targetKey] === "object" ? existing[targetKey] : {};
    const nextCharRule = clonePlain(prevTarget);
    for (const key of Object.keys(editablePlayRule.value)) {
      if (NON_INTERACTIVE_RULE_KEYS.has(key) || editablePlayRule.value[key] == null) continue;
      if (key === "pat1" && "pat" in prevTarget && !("pat1" in prevTarget)) {
        nextCharRule.pat = clonePlain(editablePlayRule.value.pat1);
        continue;
      }
      if (key === "cheek" && "chin" in prevTarget && !("cheek" in prevTarget)) {
        nextCharRule.chin = clonePlain(editablePlayRule.value.cheek);
        continue;
      }
      nextCharRule[key] = clonePlain(editablePlayRule.value[key]);
    }
    if (Array.isArray(editablePlayRule.value.start)) {
      nextCharRule.start = clonePlain(editablePlayRule.value.start);
    }
    if (Array.isArray(editablePlayRule.value.idle)) {
      nextCharRule.idle = clonePlain(editablePlayRule.value.idle);
    }
    const merged = { ...existing, [targetKey]: nextCharRule };
    const result = await saveDevFile("playRule.json", { content: merged });
    flashCopyStatus(result.ok ? "Saved playRule.json!" : `Save failed: ${result.error}`);
  } catch (err) {
    flashCopyStatus(`Save failed: ${err?.message || err}`);
  }
};

const setCanvasZoom = (val) => {
  const num = Number(val);
  const next = Number.isFinite(num) ? Math.max(0.25, Math.min(2.0, Math.round(num * 100) / 100)) : 1;
  canvasZoom.value = next;
  props.devControls?.devSetCanvasZoom?.(next);
};

const stepCanvasZoom = (delta) => setCanvasZoom(canvasZoom.value + delta);

watch(activeTab, () => {
  hoveredSlotName.value = "";
});

const closePanel = () => {
  isOpen.value = false;
  pickMode.value = false;
  hoveredSlotName.value = "";
  setCanvasZoom(1);
};

const onKeyDown = (e) => {
  const tag = e.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) {
    return;
  }
  if (e.altKey && (e.key === "b" || e.key === "B")) {
    e.preventDefault();
    isOpen.value = !isOpen.value;
    if (!isOpen.value) {
      pickMode.value = false;
      hoveredSlotName.value = "";
      setCanvasZoom(1);
    }
  }
};

const panelRef = ref(null);
const panelWidth = ref(null);
const panelHeight = ref(null);
const resizeDir = ref("");
let resizeDrag = null;

const panelStyle = computed(() => {
  const style = {};
  if (panelWidth.value !== null) style.width = `${panelWidth.value}px`;
  if (panelHeight.value !== null) style.height = `${panelHeight.value}px`;
  return style;
});

const clampPanelSize = (w, h) => {
  const maxW = Math.max(320, Math.floor(window.innerWidth * 0.9));
  const maxH = Math.max(240, Math.floor(window.innerHeight * 0.92));
  return {
    w: Math.max(320, Math.min(maxW, Math.round(w))),
    h: Math.max(240, Math.min(maxH, Math.round(h))),
  };
};

const onPanelResizeMove = (e) => {
  if (!resizeDrag) return;
  const dx = e.clientX - resizeDrag.startX;
  const dy = e.clientY - resizeDrag.startY;
  const nextW = resizeDrag.dir.includes("e") ? resizeDrag.startW + dx : resizeDrag.startW;
  const nextH = resizeDrag.dir.includes("s") ? resizeDrag.startH + dy : resizeDrag.startH;
  const clamped = clampPanelSize(nextW, nextH);
  if (resizeDrag.dir.includes("e")) panelWidth.value = clamped.w;
  if (resizeDrag.dir.includes("s")) panelHeight.value = clamped.h;
};

const stopPanelResize = () => {
  resizeDrag = null;
  resizeDir.value = "";
  window.removeEventListener("pointermove", onPanelResizeMove);
  window.removeEventListener("pointerup", stopPanelResize);
  window.removeEventListener("pointercancel", stopPanelResize);
};

const onPanelResizeDown = (dir, e) => {
  e.preventDefault();
  e.stopPropagation();
  const rect = panelRef.value?.getBoundingClientRect();
  if (!rect) return;
  const clamped = clampPanelSize(rect.width, rect.height);
  if (dir.includes("e")) panelWidth.value = clamped.w;
  if (dir.includes("s")) panelHeight.value = clamped.h;
  resizeDir.value = dir;
  resizeDrag = {
    dir,
    startX: e.clientX,
    startY: e.clientY,
    startW: rect.width,
    startH: rect.height,
  };
  try {
    e.currentTarget?.setPointerCapture?.(e.pointerId);
  } catch (_) {}
  window.addEventListener("pointermove", onPanelResizeMove);
  window.addEventListener("pointerup", stopPanelResize);
  window.addEventListener("pointercancel", stopPanelResize);
};

onMounted(() => {
  if (!IS_DEV) return;
  window.addEventListener("keydown", onKeyDown);
  rafId = requestAnimationFrame(renderOverlay);
});

onUnmounted(() => {
  window.removeEventListener("keydown", onKeyDown);
  stopPanelResize();
  if (rafId !== null) cancelAnimationFrame(rafId);
  stopAnimPoll();
  clearTimeout(statusTimer);
  setCanvasZoom(1);
  props.devControls?.devSetPureMode?.(false);
});
</script>

<template>
  <template v-if="IS_DEV">
    <canvas
      v-if="isOpen"
      ref="overlayRef"
      class="dbp-overlay"
      :style="{
        pointerEvents: pickMode ? 'auto' : 'none',
        cursor: pickMode ? 'crosshair' : 'default',
      }"
      @pointermove="onStagePointerMove"
      @pointerdown="onStagePointerDown"
    />

    <button
      v-if="!isOpen"
      type="button"
      class="dbp-pill"
      title="Open Lobby DevTools (Alt+B)"
      @click="isOpen = true"
    >
      Lobby DevTools
    </button>

    <div v-else ref="panelRef" class="dbp-panel" :style="panelStyle">
      <div class="dbp-row">
        <strong class="dbp-title">Lobby DevTools</strong>
        <button type="button" class="dbp-btn" @click="copyInfoJson">Copy info.json</button>
        <button type="button" class="dbp-btn" @click="saveInfoJson">Save info.json</button>
        <span v-if="copyStatus" class="dbp-status">{{ copyStatus }}</span>
        <button
          type="button"
          class="dbp-btn dbp-close"
          title="Close (Alt+B)"
          @click="closePanel"
        >
          ×
        </button>
      </div>
      <div class="dbp-badge">{{ autoMapBadge }}</div>

      <div class="dbp-row">
        <button
          type="button"
          class="dbp-btn"
          :class="{ 'is-active': activeTab === 'bones' }"
          @click="activeTab = 'bones'"
        >
          Bones ({{ boneNames.length }})
        </button>
        <button
          type="button"
          class="dbp-btn"
          :class="{ 'is-active': activeTab === 'slots' }"
          @click="activeTab = 'slots'"
        >
          Meshes / Slots ({{ slotItems.length }})
        </button>
        <button
          type="button"
          class="dbp-btn"
          :class="{ 'is-active': activeTab === 'anims' }"
          @click="activeTab = 'anims'"
        >
          Anims ({{ animItems.length }})
        </button>
        <button
          type="button"
          class="dbp-btn"
          :class="{ 'is-active': activeTab === 'subtitles' }"
          @click="activeTab = 'subtitles'"
        >
          Subtitles ({{ subEntries.length }})
        </button>
      </div>

      <template v-if="activeTab === 'bones'">
        <div class="dbp-row">
          <button
            type="button"
            class="dbp-btn"
            :class="{ 'is-committed': pickMode }"
            @click="pickMode = !pickMode"
          >
            Show Bones: {{ pickMode ? "ON" : "OFF" }}
          </button>
          <button type="button" class="dbp-btn" @click="scanBones">Re-Scan</button>
          <button type="button" class="dbp-btn" @click="autoMapRoles(true)">Auto-Map</button>
        </div>
        <div class="dbp-talk">
          Talk ({{ talkAnims.length }}): {{ talkAnims.join(", ") || "none" }}
        </div>
        <input
          v-model="searchQuery"
          type="text"
          class="dbp-input"
          placeholder="Search bones..."
        />
        <div ref="listRef" class="dbp-list">
          <div
            v-for="name in filteredBones"
            :key="name"
            :data-bone="name"
            class="dbp-bone-row"
            :class="{ 'is-selected': selectedBoneName === name }"
            @mouseenter="hoveredBoneName = name"
            @mouseleave="hoveredBoneName = ''"
            @click="selectedBoneName = name"
          >
            <span class="dbp-ellipsis" :title="name">{{ name }}</span>
            <select
              :value="roleMap[name]"
              class="dbp-select"
              @click.stop
              @change="setBoneRole(name, $event.target.value)"
            >
              <option v-for="r in ROLES" :key="r" :value="r">{{ r }}</option>
            </select>
          </div>
        </div>
      </template>

      <template v-else-if="activeTab === 'slots'">
        <div class="dbp-slot-controls">
          <span class="dbp-batch-label">Zoom</span>
          <button type="button" class="dbp-btn" @click="stepCanvasZoom(-0.1)">-</button>
          <input
            type="range"
            min="0.25"
            max="2"
            step="0.05"
            class="dbp-slider"
            :value="canvasZoom"
            @input="setCanvasZoom($event.target.value)"
          />
          <button type="button" class="dbp-btn" @click="stepCanvasZoom(0.1)">+</button>
          <span class="dbp-val">{{ canvasZoom.toFixed(2) }}x</span>
          <button type="button" class="dbp-btn" @click="setCanvasZoom(1)">1.0x</button>
        </div>

        <div class="dbp-row is-nowrap">
          <input
            v-model="newPattern"
            type="text"
            class="dbp-input dbp-flex1"
            placeholder="Pattern (e.g. FX_Light_*)"
            @keydown.enter="addPattern"
          />
          <button type="button" class="dbp-btn" @click="addPattern">+ Add Pattern</button>
        </div>

        <div v-if="wildcardEntries.length" class="dbp-wildcards">
          <div v-for="[pat, raw] in wildcardEntries" :key="pat" class="dbp-slot-controls">
            <span class="dbp-ellipsis dbp-flex1" :title="pat">{{ pat }}</span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              class="dbp-slider-sm"
              :value="getOverrideAlpha(raw)"
              @input="setSlotAlpha(pat, $event.target.value)"
            />
            <span class="dbp-val">{{ getOverrideAlpha(raw).toFixed(2) }}</span>
            <button type="button" class="dbp-btn" @click="setSlotAlpha(pat, 0)">0</button>
            <button type="button" class="dbp-btn" @click="resetSlot(pat)">×</button>
          </div>
        </div>

        <input
          v-model="slotSearch"
          type="text"
          class="dbp-input"
          placeholder="Search slots / meshes..."
        />

        <div class="dbp-row">
          <button
            v-for="[key, label] in [['all', 'All'], ['mesh', 'Mesh Only'], ['fx', 'FX_*'], ['overridden', 'Overridden']]"
            :key="key"
            type="button"
            class="dbp-btn"
            :class="{ 'is-active': slotFilter === key }"
            @click="slotFilter = key"
          >
            {{ label }}
          </button>
        </div>

        <div class="dbp-row">
          <button type="button" class="dbp-btn" @click="selectVisibleSlots">Select Visible</button>
          <button type="button" class="dbp-btn" @click="clearSelectedSlots">
            Clear ({{ selectedSlots.size }})
          </button>
        </div>

        <div v-if="selectedSlots.size > 0" class="dbp-batch">
          <div class="dbp-slot-controls">
            <span class="dbp-batch-label">Selected: {{ selectedSlots.size }}</span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              class="dbp-slider"
              :value="batchAlpha"
              @input="applyBatchAlpha($event.target.value)"
            />
            <span class="dbp-val">{{ Number(batchAlpha).toFixed(2) }}</span>
            <button type="button" class="dbp-btn" @click="applyBatchAlpha(0)">0</button>
            <button type="button" class="dbp-btn" @click="resetBatchSlots">Reset</button>
            <button type="button" class="dbp-btn is-committed" @click="commitBatchOverrides">+Ov</button>
          </div>
        </div>

        <div class="dbp-list">
          <div
            v-for="(s, idx) in filteredSlots"
            :key="s.index"
            class="dbp-slot-item"
            :class="{ 'is-overridden': isSlotOverridden(s.name), 'is-checked': selectedSlots.has(s.name) }"
            @mouseenter="hoveredSlotName = s.name"
            @mouseleave="hoveredSlotName === s.name && (hoveredSlotName = '')"
          >
            <div class="dbp-slot-head">
              <div class="dbp-slot-left">
                <input
                  type="checkbox"
                  class="dbp-check"
                  :checked="selectedSlots.has(s.name)"
                  @click="toggleSlotSelect(s.name, idx, $event)"
                />
                <span class="dbp-ellipsis" :title="s.name">{{ s.name }}</span>
              </div>
              <span class="dbp-slot-meta" :title="s.attachmentName">
                [{{ s.attachmentType }}] {{ s.attachmentName || "-" }}
              </span>
            </div>
            <div class="dbp-slot-controls">
              <input
                type="range"
                min="0"
                max="1"
                step="0.01"
                class="dbp-slider"
                :value="getSlotEffectiveAlpha(s.name)"
                @input="setSlotAlpha(s.name, $event.target.value)"
              />
              <span class="dbp-val">{{ getSlotEffectiveAlpha(s.name).toFixed(2) }}</span>
              <button type="button" class="dbp-btn" @click="setSlotAlpha(s.name, 0)">0</button>
              <button type="button" class="dbp-btn" @click="resetSlot(s.name)">Reset</button>
              <button
                type="button"
                class="dbp-btn"
                :class="{ 'is-committed': s.name in slotOverrides }"
                :title="s.name in slotOverrides ? 'Remove override' : 'Commit override'"
                @click="toggleCommitOverride(s.name)"
              >
                {{ s.name in slotOverrides ? "✓Ov" : "+Ov" }}
              </button>
            </div>
          </div>
        </div>
      </template>

      <template v-else-if="activeTab === 'anims'">
        <div class="dbp-row">
          <button
            type="button"
            class="dbp-btn"
            :class="{ 'is-active': activeTrack === 0 }"
            @click="activeTrack = 0"
          >
            T0
          </button>
          <button
            type="button"
            class="dbp-btn"
            :class="{ 'is-active': activeTrack === 1 }"
            @click="activeTrack = 1"
          >
            T1
          </button>
          <button type="button" class="dbp-btn" @click="clearTrackOne">Clear T1</button>
          <button type="button" class="dbp-btn" @click="resetIdleAnim">Reset Idle</button>
          <button
            type="button"
            class="dbp-btn"
            :class="{ 'is-active': animLoop }"
            @click="animLoop = !animLoop"
          >
            Loop: {{ animLoop ? "ON" : "OFF" }}
          </button>
          <button
            type="button"
            class="dbp-btn"
            :class="{ 'is-active': pureMode }"
            @click="togglePureMode"
          >
            Isolate Anim: {{ pureMode ? "ON" : "OFF" }}
          </button>
        </div>

        <div class="dbp-scrubber">
          <div class="dbp-slot-head">
            <span class="dbp-ellipsis" :title="trackState.name || 'No track active'">
              T{{ activeTrack }}: {{ trackState.name || "—" }}
            </span>
            <span class="dbp-slot-meta">
              {{ trackState.time.toFixed(2) }}s / {{ trackState.duration.toFixed(2) }}s
            </span>
          </div>
          <input
            type="range"
            class="dbp-slider"
            min="0"
            :max="trackState.duration || 0"
            step="0.01"
            :disabled="!trackState.duration"
            :value="trackState.time"
            @input="seekTrackTo(Number($event.target.value))"
          />
          <div class="dbp-row">
            <button
              type="button"
              class="dbp-btn"
              :disabled="!trackState.name"
              @click="toggleTrackPause"
            >
              {{ trackState.paused ? "▶" : "⏸" }}
            </button>
            <button
              type="button"
              class="dbp-btn"
              :disabled="!trackState.duration"
              @click="stepTrackTime(-0.05)"
            >
              -0.05s
            </button>
            <button
              type="button"
              class="dbp-btn"
              :disabled="!trackState.duration"
              @click="stepTrackTime(0.05)"
            >
              +0.05s
            </button>
            <button
              type="button"
              class="dbp-btn"
              :disabled="!trackState.name"
              @click="copyText(trackState.time.toFixed(2))"
            >
              Copy Time
            </button>
          </div>
        </div>

        <input
          v-model="animSearch"
          type="text"
          class="dbp-input"
          placeholder="Search animations..."
        />

        <div class="dbp-row">
          <button
            v-for="[key, label] in [['all', 'All'], ['unmapped', 'Unmapped'], ['mapped', 'Mapped']]"
            :key="key"
            type="button"
            class="dbp-btn"
            :class="{ 'is-active': animFilter === key }"
            @click="animFilter = key"
          >
            {{ label }}
          </button>
        </div>

        <div class="dbp-list">
          <div v-for="item in filteredAnims" :key="item.name" class="dbp-anim-row">
            <button type="button" class="dbp-btn" @click="playAnimRow(item.name)">▶</button>
            <span
              class="dbp-ellipsis dbp-flex1 dbp-anim-name"
              :title="`Copy ${item.name}`"
              @click="copyText(item.name)"
            >
              {{ item.name }}
            </span>
            <span class="dbp-anim-dur">{{ item.duration.toFixed(2) }}s</span>
            <span
              class="dbp-tag"
              :class="item.mapped ? 'dbp-tag-mapped' : 'dbp-tag-unmapped'"
            >
              {{ item.mapped ? "Mapped" : "Unmapped" }}
            </span>
          </div>
        </div>

        <div class="dbp-scrubber">
          <div class="dbp-slot-head">
            <button
              type="button"
              class="dbp-btn"
              @click="playRuleExpanded = !playRuleExpanded"
            >
              {{ playRuleExpanded ? "▾" : "▸" }} PlayRule Slots ({{ interactiveRuleGroups.length }})
            </button>
            <div class="dbp-row">
              <button
                type="button"
                class="dbp-btn"
                :disabled="!totalAMPairs"
                @click="swapAllAMPairs"
              >
                Swap All
              </button>
              <button type="button" class="dbp-btn" @click="savePlayRuleJson">
                Save playRule.json
              </button>
            </div>
          </div>
          <div v-show="playRuleExpanded" class="dbp-rule-groups">
            <div v-if="startIdleFadeRows.length" class="dbp-rule-group">
              <div class="dbp-rule-header">
                <span>Start / Idle Fade</span>
              </div>
              <div v-for="row in startIdleFadeRows" :key="row.id" class="dbp-fade-item">
                <div class="dbp-fade-head">
                  <label class="dbp-fade-toggle">
                    <input
                      type="checkbox"
                      class="dbp-check"
                      :checked="Boolean(row.entry.effect?.[row.effectKey])"
                      @change="toggleFadeEffect(row.entry, row.effectKey, $event.target.checked)"
                    />
                    <span class="dbp-ellipsis">{{ row.label }}</span>
                    <span class="dbp-anim-dur">({{ row.entry.name }})</span>
                  </label>
                </div>
                <div v-if="row.entry.effect?.[row.effectKey]" class="dbp-fade-controls">
                  <span class="dbp-slot-label">delay</span>
                  <input
                    type="number"
                    min="0"
                    step="0.05"
                    class="dbp-input dbp-fade-num"
                    :value="row.entry.effect[row.effectKey].delay ?? 0"
                    @input="updateFadeEffectField(row.entry, row.effectKey, 'delay', $event.target.value)"
                  />
                  <span class="dbp-slot-label">dur</span>
                  <input
                    type="number"
                    min="0"
                    step="0.05"
                    class="dbp-input dbp-fade-num"
                    :value="row.entry.effect[row.effectKey].duration ?? 0.2"
                    @input="updateFadeEffectField(row.entry, row.effectKey, 'duration', $event.target.value)"
                  />
                  <input
                    type="color"
                    class="dbp-color-swatch"
                    :value="/^#[0-9a-f]{6}$/i.test(row.entry.effect[row.effectKey].color || '') ? row.entry.effect[row.effectKey].color : '#FFFFFF'"
                    @input="updateFadeEffectColor(row.entry, row.effectKey, $event.target.value)"
                  />
                  <input
                    type="text"
                    maxlength="9"
                    class="dbp-input dbp-fade-hex"
                    placeholder="#FFFFFF"
                    :value="row.entry.effect[row.effectKey].color ?? '#FFFFFF'"
                    @input="updateFadeEffectColor(row.entry, row.effectKey, $event.target.value, false)"
                    @blur="updateFadeEffectColor(row.entry, row.effectKey, $event.target.value, true)"
                  />
                </div>
              </div>
            </div>
            <div v-for="group in interactiveRuleGroups" :key="group.id" class="dbp-rule-group">
              <div class="dbp-rule-header">
                <span>{{ group.header }}</span>
                <button
                  v-if="group.pairs.length"
                  type="button"
                  class="dbp-btn"
                  @click="swapGroupAMPairs(group)"
                >
                  Swap _A ↔ _M
                </button>
              </div>
              <div
                v-for="(entry, idx) in group.entries"
                :key="`${group.id}:${entry.name}:${idx}`"
                class="dbp-anim-row"
              >
                <span class="dbp-ellipsis dbp-flex1" :title="entry.name">{{ entry.name }}</span>
                <span class="dbp-slot-label">slot :</span>
                <input
                  type="number"
                  min="0"
                  step="1"
                  class="dbp-input dbp-slot-input"
                  :value="entry.slot ?? 0"
                  @input="updateRuleEntrySlot(entry, $event.target.value)"
                />
              </div>
            </div>
          </div>
        </div>
      </template>

      <template v-else-if="activeTab === 'subtitles'">
        <div class="dbp-row">
          <button
            type="button"
            class="dbp-btn"
            :class="{ 'is-active': subPinned }"
            @click="toggleSubPin"
          >
            Pin: {{ subPinned ? "ON" : "OFF" }}
          </button>
          <button type="button" class="dbp-btn" @click="addSubLine">+ Add Line</button>
          <button type="button" class="dbp-btn" @click="copySubtitlesJson">
            Copy subtitles.json
          </button>
          <button type="button" class="dbp-btn" @click="saveSubtitlesJson">
            Save subtitles.json
          </button>
        </div>

        <div class="dbp-list">
          <div v-for="(entry, idx) in subEntries" :key="idx" class="dbp-sub-item">
            <div class="dbp-slot-controls">
              <button type="button" class="dbp-btn" @click="previewSubRow(idx, true)">▶</button>
              <input
                v-model="entry.anim"
                type="text"
                class="dbp-input dbp-sub-anim"
                placeholder="Talk_01"
              />
              <input
                v-model="entry.file"
                type="text"
                class="dbp-input dbp-flex1"
                placeholder="chXXXX_memoriallobby_1_1.ogg"
              />
              <label class="dbp-sub-append" title="Append to previous line">
                <input
                  v-model="entry.append"
                  type="checkbox"
                  class="dbp-check"
                  @change="previewSubRow(idx, false)"
                />
                +
              </label>
            </div>
            <textarea
              v-model="entry.subtitle"
              rows="2"
              class="dbp-input dbp-sub-textarea"
              placeholder="Subtitle text..."
              @input="previewSubRow(idx, false)"
            ></textarea>
          </div>
        </div>
      </template>

      <div
        class="dbp-resize-handle dbp-resize-e"
        @pointerdown="onPanelResizeDown('e', $event)"
      />
      <div
        class="dbp-resize-handle dbp-resize-s"
        @pointerdown="onPanelResizeDown('s', $event)"
      />
      <div
        class="dbp-resize-handle dbp-resize-se"
        @pointerdown="onPanelResizeDown('se', $event)"
      />
    </div>
  </template>
</template>

<style scoped>
.dbp-overlay {
  position: fixed;
  inset: 0;
  z-index: 9998;
}

.dbp-pill {
  position: fixed;
  top: 8px;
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

.dbp-panel {
  position: fixed;
  top: 8px;
  left: 8px;
  z-index: 9999;
  width: 380px;
  height: 75vh;
  min-width: 320px;
  min-height: 240px;
  max-width: 90vw;
  max-height: 92vh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  box-sizing: border-box;
  background: rgba(15, 20, 29, 0.92);
  color: #e2e8f0;
  border: 1px solid #384357;
  border-radius: 6px;
  font: 11px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace;
}

.dbp-resize-handle {
  position: absolute;
  z-index: 2;
  touch-action: none;
}

.dbp-resize-e {
  top: 6px;
  right: 0;
  bottom: 12px;
  width: 6px;
  cursor: ew-resize;
}

.dbp-resize-s {
  left: 6px;
  right: 12px;
  bottom: 0;
  height: 6px;
  cursor: ns-resize;
}

.dbp-resize-se {
  right: 0;
  bottom: 0;
  width: 12px;
  height: 12px;
  cursor: nwse-resize;
}

.dbp-panel * {
  box-sizing: border-box;
}

.dbp-row {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  min-width: 0;
}

.dbp-row.is-nowrap {
  flex-wrap: nowrap;
}

.dbp-title {
  font-size: 12px;
  color: #f8fafc;
  white-space: nowrap;
}

.dbp-close {
  margin-left: auto;
}

.dbp-status {
  color: #4ade80;
  white-space: nowrap;
}

.dbp-badge {
  color: #94a3b8;
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dbp-btn {
  background: #232a36;
  border: 1px solid #384357;
  color: #e2e8f0;
  font: inherit;
  font-size: 11px;
  padding: 3px 6px;
  line-height: 1.2;
  white-space: nowrap;
  flex-shrink: 0;
  border-radius: 3px;
  cursor: pointer;
}

.dbp-btn:hover {
  background: #2d3748;
}

.dbp-btn.is-active {
  background: #2563eb;
  border-color: #3b82f6;
  color: #fff;
}

.dbp-btn.is-committed {
  background: #166534;
  border-color: #22c55e;
  color: #fff;
}

.dbp-input,
.dbp-select {
  background: #0b0f17;
  color: #e2e8f0;
  border: 1px solid #384357;
  border-radius: 3px;
  font: inherit;
  font-size: 11px;
  padding: 3px 5px;
  min-width: 0;
}

.dbp-talk {
  max-height: 44px;
  overflow-y: auto;
  overflow-x: hidden;
  color: #94a3b8;
  border: 1px solid #263042;
  border-radius: 3px;
  padding: 3px 5px;
  flex-shrink: 0;
}

.dbp-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.dbp-bone-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  padding: 2px 4px;
  border-radius: 3px;
  cursor: pointer;
  min-width: 0;
}

.dbp-bone-row.is-selected {
  background: rgba(255, 213, 79, 0.22);
}

.dbp-wildcards {
  display: flex;
  flex-direction: column;
  gap: 3px;
  border: 1px solid #384357;
  border-radius: 3px;
  padding: 4px;
  flex-shrink: 0;
}

.dbp-slot-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 4px;
  border-bottom: 1px solid #1e293b;
  min-width: 0;
}

.dbp-slot-item.is-overridden {
  background: rgba(37, 99, 235, 0.16);
}

.dbp-slot-item.is-checked {
  outline: 1px solid #3b82f6;
  outline-offset: -1px;
}

.dbp-batch {
  border: 1px solid #3b82f6;
  background: rgba(37, 99, 235, 0.14);
  border-radius: 3px;
  padding: 4px;
  flex-shrink: 0;
}

.dbp-batch-label {
  white-space: nowrap;
  flex-shrink: 0;
  color: #93c5fd;
  font-size: 10px;
}

.dbp-slot-left {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
}

.dbp-check {
  margin: 0;
  flex-shrink: 0;
  cursor: pointer;
}

.dbp-slot-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dbp-slot-meta {
  color: #93c5fd;
  font-size: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 48%;
}

.dbp-slot-controls {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: nowrap;
  min-width: 0;
}

.dbp-flex1 {
  flex: 1;
  min-width: 0;
}

.dbp-slider {
  flex: 1;
  min-width: 0;
}

.dbp-slider-sm {
  width: 68px;
  flex-shrink: 0;
}

.dbp-val {
  width: 28px;
  text-align: right;
  flex-shrink: 0;
}

.dbp-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.dbp-scrubber {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 5px;
  border: 1px solid #384357;
  border-radius: 3px;
  background: rgba(11, 15, 23, 0.75);
  flex-shrink: 0;
}

.dbp-anim-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 2px 3px;
  border-bottom: 1px solid #1e293b;
  min-width: 0;
}

.dbp-anim-name {
  cursor: pointer;
}

.dbp-anim-name:hover {
  color: #fff;
}

.dbp-anim-dur {
  color: #94a3b8;
  font-size: 10px;
  white-space: nowrap;
  flex-shrink: 0;
}

.dbp-tag {
  font-size: 10px;
  padding: 1px 4px;
  border-radius: 3px;
  white-space: nowrap;
  flex-shrink: 0;
}

.dbp-tag-mapped {
  background: rgba(22, 101, 52, 0.55);
  color: #86efac;
  border: 1px solid #22c55e;
}

.dbp-tag-unmapped {
  background: rgba(120, 53, 15, 0.55);
  color: #fcd34d;
  border: 1px solid #d97706;
}

.dbp-sub-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px;
  border-bottom: 1px solid #1e293b;
  min-width: 0;
}

.dbp-sub-anim {
  width: 66px;
  flex-shrink: 0;
}

.dbp-sub-append {
  display: flex;
  align-items: center;
  gap: 2px;
  color: #94a3b8;
  font-size: 10px;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
}

.dbp-sub-textarea {
  width: 100%;
  resize: vertical;
  min-height: 36px;
  line-height: 1.3;
}

.dbp-rule-groups {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}

.dbp-rule-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-top: 4px;
  border-top: 1px solid #1e293b;
}

.dbp-rule-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  font-weight: 600;
  color: #93c5fd;
  text-transform: lowercase;
}

.dbp-slot-label {
  font-size: 10px;
  color: #94a3b8;
  flex-shrink: 0;
}

.dbp-slot-input {
  width: 48px;
  padding: 2px 4px;
  text-align: center;
  flex-shrink: 0;
}

.dbp-fade-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px 3px;
  border-bottom: 1px solid #1e293b;
  min-width: 0;
}

.dbp-fade-toggle {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: #e2e8f0;
  cursor: pointer;
  min-width: 0;
}

.dbp-fade-controls {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  padding-left: 18px;
  min-width: 0;
}

.dbp-fade-num {
  width: 52px;
  padding: 1px 4px;
  flex-shrink: 0;
}

.dbp-color-swatch {
  width: 22px;
  height: 20px;
  padding: 0;
  border: 1px solid #384357;
  border-radius: 3px;
  background: transparent;
  cursor: pointer;
  flex-shrink: 0;
}

.dbp-fade-hex {
  width: 66px;
  padding: 1px 4px;
  flex-shrink: 0;
}
</style>
