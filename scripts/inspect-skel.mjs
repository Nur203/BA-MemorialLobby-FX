import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");

export function parseSkelFile(skelPath) {
  const spineRuntimePath = path.join(rootDir, "public", "js", "spine-webgl-4.2.js");
  const ctx = {
    window: {},
    self: {},
    console,
    Float32Array,
    Int32Array,
    Uint8Array,
    Uint16Array,
    Int16Array,
    DataView,
    ArrayBuffer,
    Math,
    Number,
    String,
    Object,
    Array,
    Map,
    Set,
    Error,
    RegExp,
    Date,
    performance: { now: () => 0 },
  };
  ctx.window = ctx;
  ctx.self = ctx;
  vm.runInNewContext(fs.readFileSync(spineRuntimePath, "utf8"), ctx);

  const { spine } = ctx;
  const mockAtlas = {
    findRegion: () => ({
      name: "r",
      width: 1,
      height: 1,
      originalWidth: 1,
      originalHeight: 1,
      offsetX: 0,
      offsetY: 0,
      degrees: 0,
      u: 0,
      v: 0,
      u2: 1,
      v2: 1,
      texture: {},
      page: {},
    }),
  };
  const sb = new spine.SkeletonBinary(new spine.AtlasAttachmentLoader(mockAtlas));
  return sb.readSkeletonData(new Uint8Array(fs.readFileSync(skelPath)));
}

const isCliEntry = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isCliEntry) {
  const arg = process.argv[2];
  if (!arg) {
    console.error("Usage: npm run inspect:skel <path-or-resourceId>");
    process.exit(1);
  }

  const candidates = [
    path.resolve(arg),
    path.join(rootDir, "public", arg),
    path.join(rootDir, "public", `${arg}.skel`),
    path.join(rootDir, "public", `${arg}_home.skel`),
  ];
  const skelPath = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
  if (!skelPath) {
    console.error(`Error: .skel file not found for "${arg}".`);
    console.error("Usage: npm run inspect:skel <path-or-resourceId>");
    process.exit(1);
  }

  const skelData = parseSkelFile(skelPath);

const findBoneCI = (names) => {
  for (const target of names) {
    const lower = target.toLowerCase();
    const match = skelData.bones.find((b) => b.name.toLowerCase() === lower);
    if (match) return match;
  }
  return null;
};

const findBoneRegex = (regex) => skelData.bones.find((b) => regex.test(b.name)) || null;

const getAnimatedMixMap = (animPrefixRegex) => {
  const tcMix = new Map();
  const ikMix = new Map();
  for (const anim of skelData.animations) {
    if (!animPrefixRegex.test(anim.name)) continue;
    for (const tl of anim.timelines) {
      const name = tl.constructor.name;
      if (name === "TransformConstraintTimeline") {
        const idx = tl.constraintIndex;
        let peak = tcMix.get(idx) || 0;
        for (let i = 1; i < tl.frames.length; i += 7) {
          const m = Math.max(
            Math.abs(tl.frames[i] ?? 0),
            Math.abs(tl.frames[i + 1] ?? 0),
            Math.abs(tl.frames[i + 2] ?? 0),
          );
          if (m > peak) peak = m;
        }
        tcMix.set(idx, peak);
      } else if (name === "IkConstraintTimeline") {
        const idx = tl.constraintIndex;
        let peak = ikMix.get(idx) || 0;
        for (let i = 1; i < tl.frames.length; i += 6) {
          const m = Math.abs(tl.frames[i] ?? 0);
          if (m > peak) peak = m;
        }
        ikMix.set(idx, peak);
      }
    }
  }
  return { tcMix, ikMix };
};

const resolveControlBone = (hitboxBone, animPrefixRegex) => {
  if (!hitboxBone) return null;
  const { tcMix, ikMix } = animPrefixRegex
    ? getAnimatedMixMap(animPrefixRegex)
    : { tcMix: new Map(), ikMix: new Map() };

  const drivers = [];
  skelData.transformConstraints.forEach((c, idx) => {
    if (!c.bones.some((b) => b.name === hitboxBone.name)) return;
    const setupMix = Math.max(Math.abs(c.mixX), Math.abs(c.mixY), Math.abs(c.mixRotate));
    const animMix = tcMix.get(idx) || 0;
    const peakMix = Math.max(setupMix, animMix);
    if (peakMix > 0 && c.target && c.target.name !== hitboxBone.name) {
      drivers.push({ target: c.target, peakMix, animated: animMix > 0 });
    }
  });
  skelData.ikConstraints.forEach((c, idx) => {
    if (!c.bones.some((b) => b.name === hitboxBone.name)) return;
    const setupMix = Math.abs(c.mix);
    const animMix = ikMix.get(idx) || 0;
    const peakMix = Math.max(setupMix, animMix);
    if (peakMix > 0 && c.target && c.target.name !== hitboxBone.name) {
      drivers.push({ target: c.target, peakMix, animated: animMix > 0 });
    }
  });

  if (drivers.length === 0) return hitboxBone.name;
  drivers.sort((a, b) => Number(b.animated) - Number(a.animated) || b.peakMix - a.peakMix);
  const top = drivers[0];
  if (!top.animated && top.peakMix < 0.8) return hitboxBone.name;
  return { hitbox: hitboxBone.name, control: top.target.name };
};

// --- a) Meta ---
console.log(`=== META (${path.relative(rootDir, skelPath)}) ===`);
console.log(`Spine Version : ${skelData.version}`);
console.log(
  `Canvas Bounds : x=${skelData.x}, y=${skelData.y}, w=${skelData.width}, h=${skelData.height}`,
);
console.log(
  `Counts        : bones=${skelData.bones.length}, slots=${skelData.slots.length}, anims=${skelData.animations.length}, events=${skelData.events.length}`,
);
console.log(
  `Constraints   : IK=${skelData.ikConstraints.length}, Transform=${skelData.transformConstraints.length}, Physics=${skelData.physicsConstraints.length}`,
);

// --- b) Touch Bone Resolver ---
const hitboxCandidates = {
  pat1: findBoneCI(["Touch_Point_Key", "Touch_Point"]),
  pat2: findBoneRegex(/^touch_point_2/i),
  look: findBoneCI(["Touch_Eye_Key", "Touch_Eye"]),
  talk: findBoneCI(["Hip", "spine_03_pos"]),
  cheek: findBoneCI(["Right_Chin"]) || findBoneRegex(/chin|cheek/i),
};
const cameraBone = findBoneRegex(/camera/i);
const panBone = findBoneCI(["01_All_Layer", "All_Layer"]);

const bonesSnippet = {};
const warnings = [];
const animRegexByAction = {
  pat1: /^Pat/i,
  pat2: /^Pat/i,
  look: /^Look/i,
  cheek: /^(Chin|Cheek)/i,
};

for (const [key, hitbox] of Object.entries(hitboxCandidates)) {
  if (!hitbox) continue;
  const resolved =
    key === "talk" ? hitbox.name : resolveControlBone(hitbox, animRegexByAction[key]);
  bonesSnippet[key] = resolved;
  const ctrlName = typeof resolved === "object" ? resolved.control : resolved;
  const ctrlBone = findBoneCI([ctrlName]);
  if (ctrlBone && (Math.abs(ctrlBone.x) > 0.001 || Math.abs(ctrlBone.y) > 0.001)) {
    warnings.push(
      `Control bone "${ctrlBone.name}" (${key}) has non-zero setup pose: (${ctrlBone.x.toFixed(2)}, ${ctrlBone.y.toFixed(2)})`,
    );
  }
}

console.log("\n=== BONES ===");
if (cameraBone) console.log(`cameraBone    : ${cameraBone.name}`);
if (panBone) console.log(`panBone       : ${panBone.name}`);
if (warnings.length > 0) {
  console.log("Warnings:");
  warnings.forEach((w) => console.log(`  ! ${w}`));
}
console.log("info.json -> bones:");
console.log(JSON.stringify(bonesSnippet, null, 2));

// --- b2) Bone Roles & Constraints ---
const interactiveAnimRegex = /^(Pat|PatEnd|Look|LookEnd|Chin|Cheek)/i;
const tcActiveAnims = new Map();
const ikActiveAnims = new Map();
for (const anim of skelData.animations) {
  if (!interactiveAnimRegex.test(anim.name)) continue;
  for (const tl of anim.timelines) {
    const typeName = tl.constructor.name;
    if (typeName === "TransformConstraintTimeline") {
      for (let i = 1; i < tl.frames.length; i += 7) {
        if (
          Math.max(
            Math.abs(tl.frames[i] ?? 0),
            Math.abs(tl.frames[i + 1] ?? 0),
            Math.abs(tl.frames[i + 2] ?? 0),
          ) > 0
        ) {
          if (!tcActiveAnims.has(tl.constraintIndex)) {
            tcActiveAnims.set(tl.constraintIndex, new Set());
          }
          tcActiveAnims.get(tl.constraintIndex).add(anim.name);
          break;
        }
      }
    } else if (typeName === "IkConstraintTimeline") {
      for (let i = 1; i < tl.frames.length; i += 6) {
        if (Math.abs(tl.frames[i] ?? 0) > 0) {
          if (!ikActiveAnims.has(tl.constraintIndex)) {
            ikActiveAnims.set(tl.constraintIndex, new Set());
          }
          ikActiveAnims.get(tl.constraintIndex).add(anim.name);
          break;
        }
      }
    }
  }
}

const activeTargetNames = new Set();
for (const idx of tcActiveAnims.keys()) {
  const t = skelData.transformConstraints[idx]?.target;
  if (t) activeTargetNames.add(t.name);
}
for (const idx of ikActiveAnims.keys()) {
  const t = skelData.ikConstraints[idx]?.target;
  if (t) activeTargetNames.add(t.name);
}

const boneRoleRegex = /touch|eye|chin|cheek|pat|hip|camera|all_layer/i;
const roleBones = skelData.bones.filter(
  (b) => boneRoleRegex.test(b.name) || activeTargetNames.has(b.name),
);

console.log("\n=== BONE ROLES & CONSTRAINTS ===");
for (const b of roleBones) {
  const drives = [];
  const drivenBy = [];
  const activeIn = new Set();

  skelData.transformConstraints.forEach((c, idx) => {
    const animSet = tcActiveAnims.get(idx);
    const setupMix = Math.max(Math.abs(c.mixX), Math.abs(c.mixY), Math.abs(c.mixRotate));
    if (c.target?.name === b.name) {
      drives.push(`Transform[${c.name}] -> [${c.bones.map((x) => x.name).join(", ")}]`);
      animSet?.forEach((a) => activeIn.add(a));
    }
    if (c.bones.some((x) => x.name === b.name) && c.target?.name !== b.name) {
      const warn = animSet || setupMix >= 0.8 ? " [WARN: overwritten -> use target as control]" : "";
      drivenBy.push(`Transform[${c.name}] <- ${c.target.name}${warn}`);
      animSet?.forEach((a) => activeIn.add(a));
    }
  });

  skelData.ikConstraints.forEach((c, idx) => {
    const animSet = ikActiveAnims.get(idx);
    const setupMix = Math.abs(c.mix);
    if (c.target?.name === b.name) {
      drives.push(`IK[${c.name}] -> [${c.bones.map((x) => x.name).join(", ")}]`);
      animSet?.forEach((a) => activeIn.add(a));
    }
    if (c.bones.some((x) => x.name === b.name) && c.target?.name !== b.name) {
      const warn = animSet || setupMix >= 0.8 ? " [WARN: overwritten -> use target as control]" : "";
      drivenBy.push(`IK[${c.name}] <- ${c.target.name}${warn}`);
      animSet?.forEach((a) => activeIn.add(a));
    }
  });

  console.log(`${b.name} (setup: ${b.x.toFixed(1)}, ${b.y.toFixed(1)})`);
  if (drives.length > 0) console.log(`  drives  : ${drives.join("; ")}`);
  if (drivenBy.length > 0) console.log(`  drivenBy: ${drivenBy.join("; ")}`);
  if (activeIn.size > 0) console.log(`  activeIn: ${[...activeIn].sort().join(", ")}`);
}

// --- c) Animation Categorizer ---
const anims = skelData.animations;
const fmtList = (list) =>
  list.map((a) => `${a.name} (${a.duration.toFixed(2)}s)`).join(", ") || "none";

const startAnims = anims.filter((a) => /^Start_/i.test(a.name));
const idleAnims = anims.filter((a) => /^Idle_/i.test(a.name) && !/_R$/i.test(a.name));
const idleRAnims = anims.filter((a) => /_R$/i.test(a.name));
const patAnims = anims.filter((a) => /^Pat_/i.test(a.name));
const patEndAnims = anims.filter((a) => /^PatEnd_/i.test(a.name));
const lookAnims = anims.filter((a) => /^Look_/i.test(a.name));
const lookEndAnims = anims.filter((a) => /^LookEnd_/i.test(a.name));
const cheekAnims = anims.filter((a) => /^(Chin|Cheek)_/i.test(a.name));
const talkAnims = anims.filter((a) => /^Talk_/i.test(a.name));
const talkBases = [
  ...new Set(talkAnims.map((a) => a.name.replace(/_[AM]$/i, ""))),
];

console.log("\n=== ANIMATIONS ===");
console.log(`Start_*       : ${fmtList(startAnims)}`);
console.log(`Idle_*        : ${fmtList(idleAnims)}`);
console.log(`*_R           : ${fmtList(idleRAnims)}`);
console.log(`Pat_*         : ${fmtList(patAnims)}`);
console.log(`PatEnd_*      : ${fmtList(patEndAnims)}`);
console.log(`Look_*        : ${fmtList(lookAnims)}`);
console.log(`LookEnd_*     : ${fmtList(lookEndAnims)}`);
console.log(`Chin/Cheek_*  : ${fmtList(cheekAnims)}`);
console.log(`Talk_*        : ${talkBases.length} bases (${talkBases.join(", ") || "none"})`);

const toSlotEntries = (list, loop) => {
  const hasM = list.some((a) => /_M$/i.test(a.name));
  return list.map((a) => ({
    name: a.name,
    slot: /_A$/i.test(a.name) && hasM ? 2 : 1,
    loop,
  }));
};

const playRuleSnippet = {};
if (idleRAnims.length === 1) {
  playRuleSnippet.idle_r = {
    main: [{ name: idleRAnims[0].name, slot: 3, loop: false }],
  };
} else if (idleRAnims.length > 1) {
  playRuleSnippet.idle_r = {
    delayMs: [8000, 16000],
    pool: idleRAnims.map((a) => ({
      weight: 1,
      main: [{ name: a.name, slot: 3, loop: false }],
    })),
  };
}

if (patAnims.length > 0 || patEndAnims.length > 0) {
  const p1Main = patAnims.filter((a) => /^Pat_01_/i.test(a.name));
  const p1Loop = patAnims.filter((a) => /^Pat_02_/i.test(a.name));
  const p1End = patEndAnims.filter((a) => /^PatEnd_01_/i.test(a.name));
  const mainAnims = p1Main.length || p1Loop.length ? [...p1Main, ...p1Loop] : patAnims;
  playRuleSnippet.pat1 = {
    main: [
      ...toSlotEntries(p1Main, false),
      ...toSlotEntries(p1Loop.length ? p1Loop : mainAnims.filter((a) => !p1Main.includes(a)), true),
    ],
    after: toSlotEntries(p1End.length ? p1End : patEndAnims, false),
  };
}

if (lookAnims.length > 0 || lookEndAnims.length > 0) {
  playRuleSnippet.look = {
    main: toSlotEntries(lookAnims, true),
    after: toSlotEntries(lookEndAnims, false),
  };
}

console.log("\nplayRule.json snippet:");
console.log(JSON.stringify(playRuleSnippet, null, 2));

// --- d) Audio Events ---
const audioEvents = new Map();
for (const ev of skelData.events) {
  if (!ev.name) continue;
  const ogg = ev.audioPath
    ? path.basename(ev.audioPath).replace(/\.wav$/i, ".ogg").toLowerCase()
    : "(none)";
  audioEvents.set(ev.name, ogg);
}
console.log("\n=== AUDIO EVENTS ===");
if (audioEvents.size === 0) {
  console.log("none");
} else {
    for (const [evName, ogg] of audioEvents.entries()) {
      console.log(`${evName} -> ${ogg}`);
    }
  }
}
