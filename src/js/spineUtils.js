export const HITBOX_STYLE_MAP = {
  pat1: {
    label: "PAT 1",
    editColor: "rgba(0, 220, 90, 0.35)",
    debugColor: "rgba(0, 255, 0, 0.45)",
  },
  pat2: {
    label: "PAT 2",
    editColor: "rgba(0, 200, 170, 0.35)",
    debugColor: "rgba(0, 220, 140, 0.45)",
  },
  talk: {
    label: "TALK",
    editColor: "rgba(255, 70, 70, 0.35)",
    debugColor: "rgba(255, 0, 0, 0.45)",
  },
  cheek: {
    label: "CHEEK",
    editColor: "rgba(245, 200, 0, 0.35)",
    debugColor: "rgba(255, 255, 0, 0.45)",
  },
  look: {
    label: "LOOK",
    editColor: "rgba(255, 255, 255, 0.3)",
    debugColor: "rgba(255, 255, 255, 0.3)",
  },
};

export const findBoneCaseInsensitive = (skeleton, boneName) => {
  if (!skeleton || !boneName) return null;
  const exact = skeleton.findBone(boneName);
  if (exact) return exact;
  const lower = boneName.toLowerCase();
  const matched = skeleton.data?.bones?.find(
    (b) => b.name.toLowerCase() === lower,
  );
  return matched ? skeleton.findBone(matched.name) : null;
};

export const matchSlotPattern = (slotName, pattern) => {
  if (!pattern || typeof pattern !== "string") return false;
  if (!pattern.includes("*")) return slotName === pattern;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped.replace(/\*/g, ".*")}$`, "i").test(slotName);
};

export const updateWorldTransformSafe = (skeleton, physics = "update") => {
  if (!skeleton) return;
  const Physics = window.spine?.Physics;
  if (Physics) {
    const mode = typeof physics === "string" ? Physics[physics] ?? Physics.update : physics;
    skeleton.updateWorldTransform(mode);
  } else {
    skeleton.updateWorldTransform();
  }
};
