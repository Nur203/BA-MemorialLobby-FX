export const MASK_W = 160;
export const MASK_H = 90;
export const PHASES = ["beforeZoom", "duringZoom", "afterZoom"];
export const MASK_STORAGE_PREFIX = "ba_bokeh_mask_v2_";

export const createBokehMaskStore = ({ isDev, loadImageCached, clamp }) => {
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
    return points.length;
  };

  const isSamplePointAllowedByMask = (phaseKey, normX, normY) => {
    if (normX < 0 || normX > 1 || normY < 0 || normY > 1) {
      return false;
    }

    const gx = clamp(Math.floor(normX * MASK_W), 0, MASK_W - 1);
    const gy = clamp(Math.floor(normY * MASK_H), 0, MASK_H - 1);
    return maskGrids[phaseKey][gy * MASK_W + gx] === 1;
  };

  const isCircleStrictlyInsideMask = (
    phaseKey,
    cx,
    cy,
    rPx,
    screenW,
    screenH,
  ) => {
    if (
      cx < 0 ||
      cx > 1 ||
      cy < 0 ||
      cy > 1 ||
      !isSamplePointAllowedByMask(phaseKey, cx, cy)
    ) {
      return false;
    }

    const normRx = rPx / Math.max(1, screenW);
    const normRy = rPx / Math.max(1, screenH);

    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2;
      if (
        !isSamplePointAllowedByMask(
          phaseKey,
          cx + Math.cos(angle) * normRx,
          cy + Math.sin(angle) * normRy,
        )
      ) {
        return false;
      }
    }

    for (let i = 0; i < 6; i++) {
      const angle = (i / 6) * Math.PI * 2;
      if (
        !isSamplePointAllowedByMask(
          phaseKey,
          cx + Math.cos(angle) * normRx * 0.55,
          cy + Math.sin(angle) * normRy * 0.55,
        )
      ) {
        return false;
      }
    }

    return true;
  };

  const fillDefaultCornerMaskForPhase = (phase) => {
    const { ctx } = maskBuffers[phase];
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, MASK_W, MASK_H);

    ctx.fillStyle = "#ff0000";
    const defaultCorners =
      phase === "afterZoom"
        ? [
            [0, 0],
            [MASK_W, MASK_H],
          ]
        : [
            [0, 0],
            [MASK_W, 0],
            [0, MASK_H],
            [MASK_W, MASK_H],
          ];

    for (const [cx, cy] of defaultCorners) {
      ctx.beginPath();
      ctx.arc(cx, cy, 42, 0, Math.PI * 2);
      ctx.fill();
    }
    return extractValidPointsForPhase(phase);
  };

  const clearPhaseToBlack = (phase) => {
    const { ctx } = maskBuffers[phase];
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, MASK_W, MASK_H);
    return extractValidPointsForPhase(phase);
  };

  const copyPhaseToAll = (srcPhase) => {
    const srcCanvas = maskBuffers[srcPhase].canvas;
    for (const targetPhase of PHASES) {
      if (targetPhase === srcPhase) continue;
      const { ctx } = maskBuffers[targetPhase];
      ctx.clearRect(0, 0, MASK_W, MASK_H);
      ctx.drawImage(srcCanvas, 0, 0);
      extractValidPointsForPhase(targetPhase);
    }
  };

  const paintCircle = (phase, normX, normY, brushSize, mode) => {
    const gx = normX * MASK_W;
    const gy = normY * MASK_H;
    const { ctx } = maskBuffers[phase];
    ctx.fillStyle = mode === "paint" ? "#ff0000" : "#000000";
    ctx.beginPath();
    ctx.arc(gx, gy, brushSize, 0, Math.PI * 2);
    ctx.fill();
    return extractValidPointsForPhase(phase);
  };

  const saveToLocalStorage = (sid) => {
    if (!isDev) return;
    try {
      const payload = {};
      for (const phase of PHASES) {
        payload[phase] = maskBuffers[phase].canvas.toDataURL("image/png");
      }
      localStorage.setItem(
        `${MASK_STORAGE_PREFIX}${sid}`,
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

  const getMaskCandidates = (sourceUrl, sid, phase) => {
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
          : `bokeh_${phase}.png`;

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

  const loadForCharacter = async ({
    sid,
    masks = {},
    fallbackMask = null,
    isStale,
  }) => {
    let savedMap = null;
    if (isDev) {
      try {
        const raw = localStorage.getItem(`${MASK_STORAGE_PREFIX}${sid}`);
        if (raw) savedMap = JSON.parse(raw);
      } catch (_) {}
    }

    const loadPhase = async (phase) => {
      const savedUrl = isDev ? savedMap?.[phase] : null;
      if (savedUrl) {
        try {
          await drawImageToMaskBuffer(phase, savedUrl, isStale);
          return;
        } catch (err) {
          console.warn(`Gagal memuat mask [${phase}], memakai default:`, err);
        }
      }
      const sourceUrl = masks[phase] || fallbackMask || null;
      const candidates = getMaskCandidates(sourceUrl, sid, phase);
      for (const cand of candidates) {
        if (!(await isImageAvailable(cand.url))) continue;
        try {
          await drawImageToMaskBuffer(phase, cand.url, isStale);
          if (cand.dir) resolvedMaskDirBySid.set(sid || "default", cand.dir);
          return;
        } catch (_) {}
      }
      if (isStale?.()) return;
      fillDefaultCornerMaskForPhase(phase);
    };

    if (PHASES.length > 0) {
      await loadPhase(PHASES[0]);
      if (isStale?.()) return;
      if (PHASES.length > 1) {
        await Promise.all(PHASES.slice(1).map((phase) => loadPhase(phase)));
      }
    }
  };

  const exportPhasePng = (phase) => {
    const link = document.createElement("a");
    link.download = `bokeh_${phase}.png`;
    link.href = maskBuffers[phase].canvas.toDataURL("image/png");
    link.click();
  };

  return {
    maskBuffers,
    maskGrids,
    validMaskPoints,
    extractValidPointsForPhase,
    isSamplePointAllowedByMask,
    isCircleStrictlyInsideMask,
    fillDefaultCornerMaskForPhase,
    clearPhaseToBlack,
    copyPhaseToAll,
    paintCircle,
    saveToLocalStorage,
    loadForCharacter,
    exportPhasePng,
  };
};
