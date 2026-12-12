import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSkelFile } from "./inspect-skel.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const publicDir = path.join(rootDir, "public");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const force = args.includes("--force");
const autoMode = args.includes("--auto");
const targetArg = args.find((a) => !a.startsWith("-"));

const readJsonSafe = (filePath, fallback) => {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
};

const findFirstMatchingBone = (boneNames, patterns) => {
  for (const re of patterns) {
    const match = boneNames.find((name) => re.test(name));
    if (match) return match;
  }
  return null;
};

const resolveSkelPath = (arg) => {
  if (arg) {
    const candidates = [
      path.resolve(arg),
      path.join(publicDir, arg),
      path.join(publicDir, `${arg}.skel`),
      path.join(publicDir, `${arg}_home.skel`),
    ];
    return candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile()) || null;
  }
  const files = fs
    .readdirSync(publicDir, { withFileTypes: true })
    .filter((d) => d.isFile() && /\.skel$/i.test(d.name))
    .map((d) => d.name)
    .sort();
  return files.length ? path.join(publicDir, files[0]) : null;
};

const skelPath = resolveSkelPath(targetArg);
if (!skelPath) {
  if (autoMode) {
    console.log("[init-char] --auto: No .skel file found in public/; skipping.");
    process.exit(0);
  }
  console.error("Error: No .skel file found in public/.");
  process.exit(1);
}

const skelBase = path.basename(skelPath, path.extname(skelPath));
const sidMatch = skelBase.match(/ch\d+/i);
const sid = sidMatch ? sidMatch[0].toUpperCase() : skelBase.replace(/_home$/i, "").toUpperCase();
const sidLower = sid.toLowerCase();

if (autoMode && !force) {
  const requiredFiles = ["info.json", "playRule.json", "subtitles.json"].map((f) =>
    path.join(publicDir, f),
  );
  if (requiredFiles.every((p) => fs.existsSync(p))) {
    console.log("[init-char] --auto: All JSONs already exist; skipping.");
    process.exit(0);
  }
}

const bgmDir = path.join(publicDir, "bgm");
const bgmFile = fs.existsSync(bgmDir)
  ? fs
      .readdirSync(bgmDir, { withFileTypes: true })
      .filter((d) => d.isFile() && /^Track_\d+\.ogg$/i.test(d.name))
      .map((d) => d.name)
      .sort()[0] || null
  : null;

const effectsRoot = path.join(publicDir, "effects");
let scannedEffects = [];
if (fs.existsSync(effectsRoot)) {
  const flatEffects = fs
    .readdirSync(effectsRoot, { withFileTypes: true })
    .filter((d) => d.isFile() && /\.json$/i.test(d.name))
    .map((d) => `./effects/${d.name}`)
    .sort();
  if (flatEffects.length > 0) {
    scannedEffects = flatEffects;
  } else {
    const dirEntry = fs
      .readdirSync(effectsRoot, { withFileTypes: true })
      .find((d) => d.isDirectory() && d.name.toLowerCase() === sidLower);
    if (dirEntry) {
      scannedEffects = fs
        .readdirSync(path.join(effectsRoot, dirEntry.name), { withFileTypes: true })
        .filter((d) => d.isFile() && /\.json$/i.test(d.name))
        .map((d) => `./effects/${dirEntry.name}/${d.name}`)
        .sort();
    }
  }
}

const voiceRoot = path.join(publicDir, "voice");
const voiceRegex = new RegExp(`^${sidLower}_memoriallobby_(\\d+)(?:_(\\d+))?\\.(?:ogg|wav|mp3)$`, "i");
const voiceMap = new Map();

const walkVoice = (dir, relParts = []) => {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkVoice(full, [...relParts, entry.name]);
    } else if (entry.isFile()) {
      const m = entry.name.match(voiceRegex);
      if (!m) continue;
      const key = entry.name.toLowerCase();
      const priority = relParts.length === 0 ? 2 : relParts.some((p) => p.toLowerCase() === "jp") ? 1 : 0;
      const prev = voiceMap.get(key);
      if (!prev || priority > prev.priority) {
        voiceMap.set(key, {
          file: entry.name,
          group: Number(m[1]),
          index: m[2] ? Number(m[2]) : 1,
          priority,
        });
      }
    }
  }
};
walkVoice(voiceRoot);

const voiceEntries = [...voiceMap.values()].sort(
  (a, b) => a.group - b.group || a.index - b.index || a.file.localeCompare(b.file),
);

const skelData = parseSkelFile(skelPath);
const boneNames = skelData.bones.map((b) => b.name);
const animNames = skelData.animations
  .map((a) => a.name)
  .filter((n) => !/(^|_|\/)dev($|_|\/)/i.test(n));
const hasPinch = animNames.some((n) => /pinch/i.test(n));

// --- 1. public/info.json ---
const infoPath = path.join(publicDir, "info.json");
const infoData = readJsonSafe(infoPath, {});
const prevInfo = infoData.default && typeof infoData.default === "object" ? infoData.default : {};

const scannedEffectSet = new Set(scannedEffects);
const existingOrderedEffects = Array.isArray(prevInfo.postProcessFiles)
  ? prevInfo.postProcessFiles.filter((f) => scannedEffectSet.has(f))
  : [];
const existingEffectSet = new Set(existingOrderedEffects);
const postProcessFiles = [
  ...existingOrderedEffects,
  ...scannedEffects.filter((f) => !existingEffectSet.has(f)),
];

const detectedCameraBone =
  findFirstMatchingBone(boneNames, [/^Main_Camera$/i, /camera/i]) || "";
const detectedPanBone =
  findFirstMatchingBone(boneNames, [/^BG$/i, /^01_All_Layer$/i, /^All_Layer$/i]) || "";
const cameraBone =
  !force && typeof prevInfo.cameraBone === "string"
    ? prevInfo.cameraBone
    : detectedCameraBone;
const panBone =
  !force && typeof prevInfo.panBone === "string"
    ? prevInfo.panBone
    : detectedPanBone;
const defaultMaskCameraTrack = {
  beforeZoom: { pan: true, zoom: true, absoluteZoom: false, zoomMultiplier: 1.0 },
  duringZoom: { pan: false, zoom: true, absoluteZoom: false, zoomMultiplier: 1.0 },
  afterZoom: { pan: false, zoom: false, absoluteZoom: false, zoomMultiplier: 1.0 },
};
const maskCameraTrack =
  !force && prevInfo.maskCameraTrack && typeof prevInfo.maskCameraTrack === "object"
    ? prevInfo.maskCameraTrack
    : defaultMaskCameraTrack;
const touchPointRot = boneNames.find((b) => /^touch_point_rot$/i.test(b)) || null;

const lookBone = findFirstMatchingBone(boneNames, [
  /^touch_eye_key$/i,
  /^touch_eye$/i,
  /eye.*target|look/i,
  /^head$/i,
]);

const pat1Hitbox = findFirstMatchingBone(boneNames, [
  /^touch_point(_?0?1)?$/i,
  /pat(_?0?1)?/i,
  /^head$/i,
]);

const hasPat2Anim = animNames.some((n) => /^Pat2(_\d+)?(_[MA])?$/i.test(n));
const pat2Hitbox = hasPat2Anim
  ? findFirstMatchingBone(boneNames, [
      /^touch_point_?0?2$/i,
      /pat.*2|touch.*2/i,
      /^hair_rot$/i,
    ])
  : null;

const talkBone = findFirstMatchingBone(boneNames, [/^body_3_pos$/i, /^body/i]);
const cheekBone = hasPinch
  ? findFirstMatchingBone(boneNames, [/^touch_cheek$/i, /cheek|pinch/i])
  : null;

const withRotControl = (hitbox) => {
  if (!hitbox) return null;
  if (touchPointRot && touchPointRot !== hitbox) {
    return { hitbox, control: touchPointRot };
  }
  return hitbox;
};

const nextBones = {};
if (talkBone) nextBones.talk = talkBone;
if (lookBone) nextBones.look = lookBone;
if (pat1Hitbox) nextBones.pat1 = withRotControl(pat1Hitbox);
if (pat2Hitbox) nextBones.pat2 = withRotControl(pat2Hitbox);
if (cheekBone) nextBones.cheek = withRotControl(cheekBone);

const nextBounds = {};
for (const [boneKey, boundsKey] of [
  ["pat1", "pat1Bounds"],
  ["pat2", "pat2Bounds"],
  ["talk", "talkBounds"],
  ["cheek", "cheekBounds"],
]) {
  if (!nextBones[boneKey]) continue;
  nextBounds[boundsKey] =
    !force && Array.isArray(prevInfo[boundsKey])
      ? prevInfo[boundsKey]
      : [0.12, 0.1, 0, 0, 0];
}

const nextDefaultInfo = {
  ...prevInfo,
  sid,
  resourceId: sid,
  ...(bgmFile ? { bgm: bgmFile } : {}),
  postProcessFiles,
  cameraBone,
  panBone,
  maskCameraTrack,
  scale: force || prevInfo.scale === undefined ? 1 : prevInfo.scale,
  bones: nextBones,
  ...nextBounds,
};
delete nextDefaultInfo.physicsBones;
for (const k of Object.keys(nextDefaultInfo.bones)) {
  if (/^look\d+$/i.test(k)) delete nextDefaultInfo.bones[k];
}

const nextInfoData = {
  ...infoData,
  default: nextDefaultInfo,
};

// --- 2. public/playRule.json ---
const playRulePath = path.join(publicDir, "playRule.json");
const playRuleData = readJsonSafe(playRulePath, {});
const prevPlayRule =
  playRuleData[sid] && typeof playRuleData[sid] === "object" ? playRuleData[sid] : {};

const mappedAnims = new Set();
const findAnim = (re) => animNames.find((n) => re.test(n)) || null;
const filterAnims = (re) => animNames.filter((n) => re.test(n));

const slotForAnim = (name) => (/_M$/i.test(name) ? 2 : 1);
const toRuleEntries = (names, loop, existingList = [], slotOverride = null) =>
  names.map((name) => {
    mappedAnims.add(name);
    const prev = !force && Array.isArray(existingList)
      ? existingList.find((e) => e && e.name === name)
      : null;
    const entry = {
      name,
      slot: slotOverride ?? slotForAnim(name),
      loop,
    };
    if (prev && prev.duration !== undefined) entry.duration = prev.duration;
    return entry;
  });

const buildMainEntries = (introNames, loopNames, existingList = []) => {
  const all = [...introNames, ...loopNames];
  const hasAMConflict =
    all.some((n) => /_A$/i.test(n)) && all.some((n) => /_M$/i.test(n));
  const usePairSlots =
    introNames.length > 0 && loopNames.length > 0 && !hasAMConflict;
  return [
    ...toRuleEntries(introNames, false, existingList, usePairSlots ? 1 : null),
    ...toRuleEntries(loopNames, true, existingList, usePairSlots ? 2 : null),
  ];
};

const nextDefaultRule = {};

const startIdle = findAnim(/^Start_Idle_01$/i);
const idle01 = findAnim(/^Idle_01$/i);
const prevStartList = Array.isArray(prevPlayRule.start)
  ? prevPlayRule.start
  : prevPlayRule.home?.main;
const prevIdleList = Array.isArray(prevPlayRule.idle)
  ? prevPlayRule.idle
  : prevPlayRule.home?.main;

if (startIdle) {
  mappedAnims.add(startIdle);
  const prevStart = !force
    ? prevStartList?.find((e) => e && e.name === startIdle)
    : null;
  nextDefaultRule.start = [
    {
      name: startIdle,
      slot: 0,
      loop: false,
      ...(prevStart?.effect ? { effect: prevStart.effect } : {}),
    },
  ];
} else {
  nextDefaultRule.start = [];
}

const preservedAdditional =
  !force && Array.isArray(prevPlayRule.additionalanim)
    ? prevPlayRule.additionalanim
    : [];
for (const entry of preservedAdditional) {
  if (entry?.name) mappedAnims.add(entry.name);
}
nextDefaultRule.additionalanim = preservedAdditional;

const nextIdle = [];
if (idle01) {
  mappedAnims.add(idle01);
  const prevIdle = !force
    ? prevIdleList?.find((e) => e && e.name === idle01)
    : null;
  nextIdle.push({
    name: idle01,
    slot: 0,
    loop: true,
    ...(prevIdle?.effect ? { effect: prevIdle.effect } : {}),
  });
}
if (!force && Array.isArray(prevPlayRule.idle)) {
  for (const entry of prevPlayRule.idle) {
    if (!entry || entry.name === idle01) continue;
    if ((entry.slot ?? 0) > 0 || entry.repeatDelay != null || entry.delay != null) {
      if (entry.name) mappedAnims.add(entry.name);
      nextIdle.push(entry);
    }
  }
}
nextDefaultRule.idle = nextIdle;

const idleR = findAnim(/^idle_01_r$/i);
const prevIdleR = !force ? prevPlayRule.idle_r : null;
if (idleR || prevIdleR) {
  if (idleR) mappedAnims.add(idleR);
  const nextIdleR = {};
  if (prevIdleR?.delayMs !== undefined) {
    nextIdleR.delayMs = prevIdleR.delayMs;
  }
  if (Array.isArray(prevIdleR?.pool) && prevIdleR.pool.length > 0) {
    nextIdleR.pool = prevIdleR.pool;
    for (const p of prevIdleR.pool) {
      for (const m of p?.main || []) {
        if (m?.name) mappedAnims.add(m.name);
      }
    }
  } else if (Array.isArray(prevIdleR?.main) && prevIdleR.main.length > 0) {
    nextIdleR.main = prevIdleR.main;
    for (const m of prevIdleR.main) {
      if (m?.name) mappedAnims.add(m.name);
    }
  } else if (idleR) {
    nextIdleR.main = [{ name: idleR, slot: 3, loop: false }];
  }
  if (Object.keys(nextIdleR).length > 0) {
    nextDefaultRule.idle_r = nextIdleR;
  }
}

const buildNoneEntries = (mainEntries, afterEntries) => {
  const slots = new Set(
    [...mainEntries, ...afterEntries]
      .map((e) => e?.slot)
      .filter((s) => typeof s === "number"),
  );
  if (slots.size === 0) slots.add(1);
  return [...slots].sort((a, b) => a - b).map((slot) => ({ name: "None", slot }));
};

const pat01 = filterAnims(/^Pat_01(_[AM])?$/i);
const pat02 = filterAnims(/^Pat_02(_[AM])?$/i);
const patEnd01 = filterAnims(/^PatEnd_01(_[AM])?$/i);
if (pat01.length || pat02.length || patEnd01.length) {
  const main = buildMainEntries(pat01, pat02, prevPlayRule.pat?.main);
  const afterAnims = toRuleEntries(patEnd01, false, prevPlayRule.pat?.after);
  nextDefaultRule.pat = {
    main,
    after: [...afterAnims, ...buildNoneEntries(main, afterAnims)],
  };
}

const pat201 = filterAnims(/^Pat2_01(_[AM])?$/i);
const pat202 = filterAnims(/^Pat2_02(_[AM])?$/i);
const patEnd201 = filterAnims(/^PatEnd2_01(_[AM])?$/i);
if (pat201.length || pat202.length || patEnd201.length) {
  const main = buildMainEntries(pat201, pat202, prevPlayRule.pat2?.main);
  const afterAnims = toRuleEntries(patEnd201, false, prevPlayRule.pat2?.after);
  nextDefaultRule.pat2 = {
    main,
    after: [...afterAnims, ...buildNoneEntries(main, afterAnims)],
  };
}

const look01 = filterAnims(/^Look_01(_[AM])?$/i);
const look02 = filterAnims(/^Look_02(_[AM])?$/i);
const lookEnd01 = filterAnims(/^LookEnd_01(_[AM])?$/i);
if (look01.length || look02.length || lookEnd01.length) {
  const main = buildMainEntries(look01, look02, prevPlayRule.look?.main);
  const afterAnims = toRuleEntries(lookEnd01, false, prevPlayRule.look?.after);
  nextDefaultRule.look = {
    main,
    after: [...afterAnims, ...buildNoneEntries(main, afterAnims)],
  };
}

if (hasPinch) {
  const pinchEnd = filterAnims(/pinch.*end/i);
  const pinchMainAll = filterAnims(/pinch/i).filter((n) => !/pinch.*end/i.test(n));
  const pinchLoop = pinchMainAll.filter((n) => /_0?2(_[AM])?$/i.test(n));
  const pinchIntro = pinchMainAll.filter((n) => !pinchLoop.includes(n));
  const mainEntries = pinchLoop.length
    ? buildMainEntries(pinchIntro, pinchLoop, prevPlayRule.cheek?.main)
    : toRuleEntries(pinchIntro, true, prevPlayRule.cheek?.main);
  const afterAnims = toRuleEntries(pinchEnd, false, prevPlayRule.cheek?.after);
  nextDefaultRule.cheek = {
    main: mainEntries,
    after: [...afterAnims, ...buildNoneEntries(mainEntries, afterAnims)],
  };
}

for (const name of animNames) {
  if (/^Talk_\d+(_[AM])?$/i.test(name)) mappedAnims.add(name);
}

const unmappedAnims = animNames.filter((n) => !mappedAnims.has(n));
const defaultPlayRuleFallback = {
  start: nextDefaultRule.start || [],
  additionalanim: [],
  idle: idle01 ? [{ name: idle01, slot: 0, loop: true }] : [],
  ...(nextDefaultRule.idle_r ? { idle_r: nextDefaultRule.idle_r } : {}),
  ...(nextDefaultRule.pat ? { pat: nextDefaultRule.pat } : {}),
  ...(nextDefaultRule.look ? { look: nextDefaultRule.look } : {}),
};
const hasExistingDefaultRule =
  playRuleData.default && typeof playRuleData.default === "object";
const nextPlayRuleData = {
  ...playRuleData,
  default: hasExistingDefaultRule ? playRuleData.default : defaultPlayRuleFallback,
  [sid]: nextDefaultRule,
};

// --- 3. public/subtitles.json ---
const subtitlesPath = path.join(publicDir, "subtitles.json");
const subtitlesData = readJsonSafe(subtitlesPath, {});
const existingSubs = Array.isArray(subtitlesData.default) ? subtitlesData.default : [];
const existingSubByFile = new Map(
  existingSubs
    .filter((item) => item && typeof item.file === "string")
    .map((item) => [item.file.toLowerCase(), item.subtitle]),
);

const nextSubtitlesDefault = voiceEntries.map((v) => {
  const prevText = !force ? existingSubByFile.get(v.file.toLowerCase()) : "";
  const entry = {
    anim: `Talk_${String(v.group).padStart(2, "0")}`,
    file: v.file,
    subtitle: typeof prevText === "string" && prevText.length > 0 ? prevText : "",
  };
  if (v.index > 1) entry.append = true;
  return entry;
});

const nextSubtitlesData = {
  ...subtitlesData,
  default: nextSubtitlesDefault,
};

// --- Output & Write ---
console.log(
  `[init-char] sid=${sid} skel=${path.relative(rootDir, skelPath)} bgm=${bgmFile || "none"} effects=${postProcessFiles.length} voices=${voiceEntries.length} bones=${boneNames.length} anims=${animNames.length}`,
);
for (const animName of unmappedAnims) {
  console.log(`[warn] Unmapped animation: ${animName}`);
}

if (dryRun) {
  console.log("[init-char] --dry-run enabled; no files written.");
  console.log("info.json.default.cameraBone:", JSON.stringify(nextDefaultInfo.cameraBone));
  console.log("info.json.default.panBone:", JSON.stringify(nextDefaultInfo.panBone));
  console.log("info.json.default.maskCameraTrack:", JSON.stringify(nextDefaultInfo.maskCameraTrack));
  console.log("info.json.default.bones:", JSON.stringify(nextDefaultInfo.bones));
  console.log("info.json.default.bounds:", JSON.stringify(nextBounds));
  console.log(`playRule.json.${sid} keys:`, Object.keys(nextDefaultRule).join(", "));
  for (const key of ["pat", "pat2", "look", "cheek"]) {
    const rule = nextDefaultRule[key];
    if (!rule) continue;
    const fmt = (list = []) => list.map((e) => `${e.name}:${e.slot}`).join(", ");
    console.log(`playRule.json.${sid}.${key}: main=[${fmt(rule.main)}] after=[${fmt(rule.after)}]`);
  }
  console.log("playRule.json.default preserved:", hasExistingDefaultRule);
  console.log("subtitles.json.default count:", nextSubtitlesDefault.length);
  console.log(
    "subtitles.json.default entries:",
    nextSubtitlesDefault
      .map((e) => `${e.anim}:${e.file}${e.append ? "(append)" : ""}`)
      .join(", "),
  );
} else {
  const outputs = [
    [infoPath, nextInfoData, "public/info.json"],
    [playRulePath, nextPlayRuleData, "public/playRule.json"],
    [subtitlesPath, nextSubtitlesData, "public/subtitles.json"],
  ];
  const written = [];
  for (const [filePath, data, label] of outputs) {
    if (autoMode && !force && fs.existsSync(filePath)) continue;
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
    written.push(label);
  }
  console.log(`[init-char] ${written.length ? `Updated ${written.join(", ")}.` : "No files written."}`);
}
