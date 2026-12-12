import { ref, computed } from "vue";
import { clamp } from "../js/effectUtils.js";

export function useSubtitles(deps) {
  const {
    userConfig,
    viewportRefScale,
    isEffectivelyPaused,
    getActiveCharacter,
    getCurrentTalkAnim,
    getTalkSessionCounter,
  } = deps;

  const subtitleLines = ref([]);
  let subtitleList = {};
  let subtitleTimer = null;
  let subtitleTypeInterval = null;
  let subtitleTimerDeadline = 0;
  let subtitleTimerRemainingMs = 0;
  let subtitleTimerCallback = null;
  let subtitleTimerPending = false;
  let activeSubtitleSession = {
    sessionId: 0,
    animName: "",
    lastFile: "",
    lastTriggerAt: 0,
    linesHistory: [],
  };

  const scaledFontSize = computed(() =>
    Math.max(12, Math.round(userConfig.subtitleSize * (viewportRefScale?.value ?? 1))),
  );

  const subtitleWrapperStyle = computed(() => ({
    left: `${userConfig.subtitlePosX}%`,
    bottom: `${userConfig.subtitlePosY}%`,
    maxWidth: `${Math.max(20, 100 - userConfig.subtitlePosX * 2)}vw`,
    minHeight: `${Math.ceil(scaledFontSize.value * 1.42 * 2 + 16)}px`,
  }));

  const subtitleTextStyle = computed(() => ({
    fontSize: `${scaledFontSize.value}px`,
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
      options.sessionId ??
      activeSubtitleSession.sessionId ??
      getTalkSessionCounter();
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
          getCurrentTalkAnim() ||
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
      currentLines[targetLineIndex].displayed = formattedText.slice(
        0,
        charIndex,
      );

      if (charIndex >= formattedText.length) {
        clearInterval(subtitleTypeInterval);
        subtitleTypeInterval = null;
        scheduleAutoHide();
      }
    }, charSpeedMs);
  };

  const findSubtitleEntry = ({ animName = "", fileName = "" }) => {
    const activeCharacter = getActiveCharacter();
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

  const setSubtitleList = (list) => {
    subtitleList = list || {};
  };

  const getSubtitleList = () => subtitleList;

  const beginSubtitleSession = (sessionId, animName) => {
    activeSubtitleSession = {
      sessionId,
      animName: animName.replace(/_[AM]$/i, "").toLowerCase(),
      lastFile: "",
      lastTriggerAt: 0,
      linesHistory: [],
    };
  };

  const endSubtitleSession = (hideDelayMs = 1800) => {
    activeSubtitleSession.sessionId = 0;
    if (
      subtitleLines.value.length > 0 &&
      subtitleTimer === null &&
      subtitleTimerCallback === null &&
      subtitleTypeInterval === null
    ) {
      startSubtitleTimer(hideDelayMs, () => {
        subtitleLines.value = [];
      });
    }
  };

  const previewSubtitle = ({ text = "", prevText = "", pin = false } = {}) => {
    const mainLine = formatSubtitleLine(text);
    const firstLine = formatSubtitleLine(prevText);
    if (!mainLine && !firstLine) {
      clearSubtitle();
      return;
    }
    clearSubtitleTimers();
    activeSubtitleSession.sessionId = 0;
    if (firstLine && mainLine) {
      subtitleLines.value = [
        { full: firstLine, displayed: firstLine },
        { full: mainLine, displayed: mainLine },
      ];
    } else {
      const single = mainLine || firstLine;
      subtitleLines.value = [{ full: single, displayed: single }];
    }
    if (!pin) {
      startSubtitleTimer(4800, () => {
        subtitleLines.value = [];
      });
    }
  };

  const disposeSubtitles = clearSubtitle;

  return {
    subtitleLines,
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
  };
}
