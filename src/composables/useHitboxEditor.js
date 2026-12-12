import { ref } from "vue";
import { clamp } from "../js/effectUtils.js";
import { HITBOX_STYLE_MAP } from "../js/spineUtils.js";
import { saveDevFile } from "./useDevTools.js";

const STORAGE_PREFIX = "ba_l2d_layout_";

const serializeBoundsRatio = (b, viewportW, viewportH) => [
  Number((b[0] / viewportW).toFixed(4)),
  Number((b[1] / viewportH).toFixed(4)),
  Number(((b[2] || 0) / viewportW).toFixed(4)),
  Number(((b[3] || 0) / viewportH).toFixed(4)),
  Number((b[4] || 0).toFixed(4)),
];

export function useHitboxEditor(deps) {
  const {
    getActiveCharacter,
    userConfig,
    getViewportSize,
    setDisableTouchEvent,
    devHitboxEdit,
    getCurrentTalkAnim,
    syncBaClickFx,
    defaultSubtitlePos,
  } = deps;

  const editBoxes = ref([]);
  const editStatusText = ref("");
  let activeEditAction = null;
  let statusTimer = null;

  const getStorageKey = (character = getActiveCharacter()) => {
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
    const activeCharacter = getActiveCharacter();
    if (!activeCharacter) return;
    const key = getStorageKey(activeCharacter);
    if (!key) return;

    const { width: viewportW, height: viewportH } = getViewportSize();
    const boundsRatio = {};
    Object.entries(activeCharacter.touchBounds).forEach(([actionKey, b]) => {
      if (!b || actionKey === "look") return;
      boundsRatio[actionKey] = serializeBoundsRatio(b, viewportW, viewportH);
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

  const flashEditStatus = (msg) => {
    clearTimeout(statusTimer);
    editStatusText.value = msg;
    statusTimer = setTimeout(() => {
      editStatusText.value = "";
    }, 2500);
  };

  const syncEditBoxes = () => {
    const activeCharacter = getActiveCharacter();
    if (!userConfig.editMode || !activeCharacter) {
      editBoxes.value = [];
      return;
    }

    const list = [];
    Object.entries(activeCharacter.touchBoneMap).forEach(([key, value]) => {
      if (key === "look") return;
      const b = activeCharacter.touchBounds[key];
      if (!value || !b) return;
      const style = HITBOX_STYLE_MAP[key];
      list.push({
        key,
        label: `${style?.label || key.toUpperCase()} (${value.bone.data.name})`,
        left: value.point.x - b[0] + (b[2] || 0),
        top: value.point.y - b[1] + (b[3] || 0),
        width: b[0] * 2,
        height: b[1] * 2,
        angle: b[4] || 0,
        color: style?.editColor || "rgba(255, 255, 255, 0.3)",
      });
    });
    editBoxes.value = list;
  };

  const resetCharacterLayout = () => {
    const activeCharacter = getActiveCharacter();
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

  const buildBoundsOutput = () => {
    const activeCharacter = getActiveCharacter();
    if (!activeCharacter) return null;
    const { width: viewportW, height: viewportH } = getViewportSize();
    const keyMap = {
      pat1: "pat1Bounds",
      pat2: "pat2Bounds",
      talk: "talkBounds",
      cheek: "cheekBounds",
    };
    const output = {};
    Object.entries(activeCharacter.touchBounds).forEach(([actionKey, b]) => {
      if (
        !b ||
        actionKey === "look" ||
        !activeCharacter.touchBoneMap[actionKey]
      )
        return;
      const targetKey = keyMap[actionKey] || `${actionKey}Bounds`;
      output[targetKey] = serializeBoundsRatio(b, viewportW, viewportH);
    });
    return output;
  };

  const copyBoundsConfig = async () => {
    const output = buildBoundsOutput();
    if (!output) return;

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

  const saveBoundsConfig = import.meta.env.DEV
    ? async () => {
        const activeCharacter = getActiveCharacter();
        const output = buildBoundsOutput();
        if (!activeCharacter || !output) return;
        const sid = String(activeCharacter.sid || "default");
        let existing = {};
        try {
          const res = await fetch("./info.json", { cache: "no-store" });
          if (res.ok) existing = await res.json();
        } catch (_) {}
        const targetKey = existing[sid] ? sid : "default";
        const merged = {
          ...existing,
          [targetKey]: {
            ...(existing[targetKey] || {}),
            ...output,
          },
        };
        const result = await saveDevFile("info.json", { content: merged });
        flashEditStatus(
          result.ok ? "Saved bounds -> public/info.json" : `Save failed: ${result.error}`,
        );
      }
    : undefined;

  const onEditPointerMove = (e) => {
    const activeCharacter = getActiveCharacter();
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
      const { width: viewportW, height: viewportH } = getViewportSize();
      const nextX = activeEditAction.origPosX + (dx / viewportW) * 100;
      const nextY = activeEditAction.origPosY - (dy / viewportH) * 100;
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

  const onEditPointerDown = (e, targetType, key, mode = "move") => {
    const activeCharacter = getActiveCharacter();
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

  const onEditHitboxWheel = (e, key) => {
    const activeCharacter = getActiveCharacter();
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

  const applyEditModeState = (enabled) => {
    const next = Boolean(enabled);
    userConfig.editMode = next;
    if (import.meta.env.DEV && devHitboxEdit) {
      devHitboxEdit.value = next;
    }
    if (!next) {
      activeEditAction = null;
      window.removeEventListener("pointermove", onEditPointerMove);
      window.removeEventListener("pointerup", onEditPointerUp);
    }
    const activeCharacter = getActiveCharacter();
    setDisableTouchEvent(
      next || Boolean(getCurrentTalkAnim?.()) || !activeCharacter?.hasStartedIdle,
    );
    syncBaClickFx();
    if (activeCharacter) {
      if (next) {
        activeCharacter.stopIdleR();
      } else {
        activeCharacter.startIdleRTimer();
      }
    }
    syncEditBoxes();
  };

  const disposeHitboxEditor = () => {
    activeEditAction = null;
    clearTimeout(statusTimer);
    statusTimer = null;
    window.removeEventListener("pointermove", onEditPointerMove);
    window.removeEventListener("pointerup", onEditPointerUp);
  };

  return {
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
  };
}
