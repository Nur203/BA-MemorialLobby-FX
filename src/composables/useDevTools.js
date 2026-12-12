import {
  ref,
  shallowRef,
  defineAsyncComponent,
  defineComponent,
  h,
} from "vue";
import { clamp } from "../js/effectUtils.js";
import { updateWorldTransformSafe } from "../js/spineUtils.js";

export const saveDevFile = import.meta.env.DEV
  ? async (relPath, payload) => {
      try {
        const res = await fetch("/__dev/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: relPath, ...payload }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) {
          return { ok: false, error: data?.error || `HTTP ${res.status}` };
        }
        return { ok: true, path: data.path || relPath };
      } catch (err) {
        return { ok: false, error: err?.message || "Save failed" };
      }
    }
  : async () => ({ ok: false, error: "DEV only" });

const devJsonHandlers = import.meta.env.DEV ? new Map() : null;
if (import.meta.env.DEV && import.meta.hot) {
  import.meta.hot.on("dev:json-updated", async (payload) => {
    const file = typeof payload?.file === "string" ? payload.file : "";
    const handlers = devJsonHandlers?.get(file);
    if (!file || !handlers || handlers.size === 0) return;
    let parsed;
    try {
      const res = await fetch(`./${file}?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) return;
      parsed = await res.json();
    } catch (_) {
      return;
    }
    for (const fn of handlers) {
      try {
        fn(parsed, file);
      } catch (_) {}
    }
  });
}

export const onDevJsonUpdate = import.meta.env.DEV
  ? (file, handler) => {
      if (!file || typeof handler !== "function") return () => {};
      let set = devJsonHandlers.get(file);
      if (!set) {
        set = new Set();
        devJsonHandlers.set(file, set);
      }
      set.add(handler);
      return () => {
        set.delete(handler);
        if (set.size === 0) devJsonHandlers.delete(file);
      };
    }
  : () => () => {};

export function useDevTools(deps) {
  const {
    getActiveCharacter,
    userConfig,
    DEFAULT_USER_CONFIG,
    activeCharSid,
    voiceRegion,
    previewSubtitle,
    applyEditModeState,
    touchPhysics,
    setDisableTouchEvent,
    getCurrentTalkAnim,
  } = deps;

  const IS_DEV = import.meta.env.DEV;
  const DevBonePicker = import.meta.env.DEV
    ? defineAsyncComponent(() => import("../components/DevBonePicker.vue"))
    : null;
  const devSpineRef = import.meta.env.DEV ? shallowRef(null) : null;
  const devPlayRuleRef = import.meta.env.DEV ? shallowRef(null) : null;
  const devSubtitlesRef = import.meta.env.DEV ? shallowRef([]) : null;
  const devHitboxEdit = import.meta.env.DEV ? ref(false) : null;
  const devCanvasZoom = import.meta.env.DEV ? ref(1) : null;
  let devPureMode = false;
  const onDevSlotOverridesUpdate = import.meta.env.DEV
    ? (nextOverrides) =>
        getActiveCharacter()?.applySlotOverrides?.(nextOverrides)
    : null;

  const toggleDevHitboxEdit = import.meta.env.DEV
    ? () => {
        applyEditModeState(!userConfig.editMode);
      }
    : null;

  const onDevHitboxKeydown = import.meta.env.DEV
    ? (e) => {
        if (!e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
        if (e.key.toLowerCase() !== "h") return;
        const el = e.target;
        if (
          el &&
          (el.tagName === "INPUT" ||
            el.tagName === "TEXTAREA" ||
            el.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        toggleDevHitboxEdit();
      }
    : null;

  const DevHitboxToggle = import.meta.env.DEV
    ? defineComponent({
        setup() {
          return () =>
            h(
              "button",
              {
                type: "button",
                class: [
                  "dev-hitbox-pill",
                  { "is-active": devHitboxEdit.value },
                ],
                title: "Toggle Hitbox Edit (Alt+H)",
                onClick: toggleDevHitboxEdit,
              },
              `Hitbox Edit: ${devHitboxEdit.value ? "ON" : "OFF"} (Alt+H)`,
            );
        },
      })
    : null;

  const devControls = import.meta.env.DEV
    ? (() => {
        let devPreviewAudio = null;
        const stopDevAudio = () => {
          if (!devPreviewAudio) return;
          devPreviewAudio.pause();
          devPreviewAudio.currentTime = 0;
          devPreviewAudio = null;
        };
        const applyPoseNow = (layer) => {
          if (!layer?.state || !layer?.skeleton) return;
          layer.state.apply(layer.skeleton);
          updateWorldTransformSafe(layer.skeleton, "update");
        };
        return {
          devPlayAnim(track, animName, loop = true) {
            const layer = getActiveCharacter()?.spineStudent;
            if (!layer?.state || !animName) return;
            const entry = layer.state.setAnimation(
              track,
              animName,
              Boolean(loop),
            );
            if (entry) entry.timeScale = 1;
            applyPoseNow(layer);
          },
          devClearTrack(track) {
            const layer = getActiveCharacter()?.spineStudent;
            if (!layer?.state) return;
            layer.state.clearTrack(track);
            applyPoseNow(layer);
          },
          devSetPaused(track, paused) {
            const layer = getActiveCharacter()?.spineStudent;
            const entry = layer?.state?.getCurrent(track);
            if (entry) entry.timeScale = paused ? 0 : 1;
          },
          devSeekAnim(track, timeSec) {
            const layer = getActiveCharacter()?.spineStudent;
            const entry = layer?.state?.getCurrent(track);
            if (!entry?.animation) return;
            const duration = entry.animation.duration || 0;
            const clamped = Math.max(0, Math.min(Number(timeSec) || 0, duration));
            entry.trackTime = clamped;
            applyPoseNow(layer);
          },
          devGetTrackTime(track) {
            const layer = getActiveCharacter()?.spineStudent;
            const entry = layer?.state?.getCurrent(track);
            if (!entry?.animation) {
              return { name: "", time: 0, duration: 0, paused: false };
            }
            const duration = entry.animation.duration || 0;
            let time = entry.trackTime || 0;
            if (duration > 0) {
              time = entry.loop ? time % duration : Math.min(time, duration);
            } else {
              time = 0;
            }
            return {
              name: entry.animation.name || "",
              time: Math.max(0, time),
              duration,
              paused: entry.timeScale === 0,
            };
          },
          devResetIdle() {
            const activeCharacter = getActiveCharacter();
            const layer = activeCharacter?.spineStudent;
            if (!layer?.state) return;
            const tracks = layer.state.tracks || [];
            for (let i = 1; i < tracks.length; i++) {
              if (tracks[i]) layer.state.clearTrack(i);
            }
            const homeMain = activeCharacter.playRule?.home?.main || [];
            const idleEntry = homeMain.find((m) => m?.loop) || homeMain[0];
            const idleName = idleEntry?.name || "Idle_01";
            const entry = layer.state.setAnimation(0, idleName, true);
            if (entry) entry.timeScale = 1;
            applyPoseNow(layer);
          },
          devPreviewSubtitle({
            text = "",
            prevText = "",
            file = "",
            pin = false,
          } = {}) {
            const activeCharacter = getActiveCharacter();
            if (file) {
              stopDevAudio();
              const cleanFile = String(file).trim();
              if (cleanFile) {
                const lower = cleanFile.toLowerCase();
                const mappedAudio = Object.values(
                  activeCharacter?.voiceAudioMap || {},
                ).find(
                  (a) =>
                    a?.src &&
                    decodeURIComponent(a.src.split("/").pop()).toLowerCase() ===
                      lower,
                );
                const resId =
                  activeCharacter?.voiceRedirect ||
                  activeCharacter?.resourceId ||
                  activeCharSid.value;
                const audio =
                  mappedAudio ||
                  new Audio(`./voice/${voiceRegion}/${resId}/${cleanFile}`);
                audio.volume = clamp(
                  userConfig.voiceVolume ?? DEFAULT_USER_CONFIG.voiceVolume,
                  0,
                  1,
                );
                audio.currentTime = 0;
                devPreviewAudio = audio;
                audio.play().catch(() => {});
              }
            }
            previewSubtitle({ text, prevText, pin });
          },
          devSetPureMode(enabled) {
            const activeCharacter = getActiveCharacter();
            devPureMode = Boolean(enabled);
            if (devPureMode) {
              touchPhysics.resetTouchState();
              setDisableTouchEvent(true);
              activeCharacter?.stopIdleR?.();
              const lookEntry = activeCharacter?.touchBoneMap?.look;
              const lookBone = lookEntry?.controlBone || lookEntry?.bone;
              if (lookBone?.data) {
                lookBone.x = lookBone.data.x;
                lookBone.y = lookBone.data.y;
              }
              if (activeCharacter?.spineStudent) {
                applyPoseNow(activeCharacter.spineStudent);
              }
            } else {
              setDisableTouchEvent(
                userConfig.editMode ||
                  Boolean(getCurrentTalkAnim()) ||
                  !activeCharacter?.hasStartedIdle,
              );
              activeCharacter?.startIdleRTimer?.();
            }
          },
          devSetCanvasZoom(zoom) {
            if (!devCanvasZoom) return;
            const parsed = Number(zoom);
            const next = Number.isFinite(parsed) ? clamp(parsed, 0.25, 2.0) : 1;
            devCanvasZoom.value = next;
            getActiveCharacter()?.updateTransformAndBounds({ preserveSubtitle: true });
          },
          devApplyPlayRule(nextRule) {
            const activeCharacter = getActiveCharacter();
            if (!activeCharacter || !nextRule || typeof nextRule !== "object") return;
            const isResolved =
              "idle" in nextRule ||
              "pat1" in nextRule ||
              "pat" in nextRule ||
              "look" in nextRule ||
              "talk" in nextRule;
            let resolved = nextRule;
            if (!isResolved) {
              const sid = String(activeCharacter.sid ?? "default");
              const resId = String(activeCharacter.resourceId ?? "");
              const charRule =
                (sid !== "default" && nextRule[sid]) ||
                (resId && nextRule[resId]) ||
                {};
              const defaultRule = nextRule.default || nextRule["-1"] || {};
              const extraDefaultRule = nextRule["0"] || {};
              const idleRule = charRule.idle ?? defaultRule.idle;
              resolved = {
                start: charRule.start ?? defaultRule.start,
                additionalanim: Array.isArray(charRule.additionalanim ?? defaultRule.additionalanim)
                  ? (charRule.additionalanim ?? defaultRule.additionalanim)
                  : [],
                idle: idleRule,
                home:
                  charRule.home ||
                  defaultRule.home ||
                  (Array.isArray(idleRule) ? { main: idleRule } : undefined),
                idle_r:
                  charRule.idle_r ?? defaultRule.idle_r ?? extraDefaultRule.idle_r ?? null,
                pat1: charRule.pat1 || charRule.pat || defaultRule.pat1 || defaultRule.pat,
                pat2:
                  "pat2" in charRule
                    ? charRule.pat2
                    : "pat2" in defaultRule
                      ? defaultRule.pat2
                      : extraDefaultRule.pat2 || null,
                look: charRule.look || defaultRule.look,
                cheek:
                  charRule.cheek ??
                  charRule.chin ??
                  defaultRule.cheek ??
                  defaultRule.chin ??
                  null,
              };
            }
            activeCharacter.playRule = JSON.parse(JSON.stringify(resolved));
            devPlayRuleRef.value = activeCharacter.playRule;
          },
          stopDevAudio,
        };
      })()
    : null;

  const isDevPureMode = () => Boolean(import.meta.env.DEV && devPureMode);

  const attachDevListeners = () => {
    if (import.meta.env.DEV && onDevHitboxKeydown) {
      window.addEventListener("keydown", onDevHitboxKeydown);
    }
  };

  const clearDevCharacterRefs = () => {
    if (import.meta.env.DEV) {
      devSpineRef.value = null;
      devPlayRuleRef.value = null;
      devSubtitlesRef.value = [];
      if (devCanvasZoom) devCanvasZoom.value = 1;
    }
  };

  const disposeDevTools = () => {
    if (import.meta.env.DEV) {
      devPureMode = false;
      if (devCanvasZoom) devCanvasZoom.value = 1;
      if (onDevHitboxKeydown) {
        window.removeEventListener("keydown", onDevHitboxKeydown);
      }
      devControls?.stopDevAudio?.();
    }
  };

  return {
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
  };
}
