import { clamp, loadFileBuffer, loadJsonCached } from "./effectUtils.js";
import {
  findBoneCaseInsensitive,
  matchSlotPattern,
  updateWorldTransformSafe,
  HITBOX_STYLE_MAP,
} from "./spineUtils.js";

const spineAnimationDefaultMix = 0.2;
const IDLE_R_DELAY_MS = 15000;

const boundsTransform = (bounds, viewport) => {
  if (bounds == null) return null;
  bounds[0] = bounds[0] * viewport.width;
  bounds[1] = bounds[1] * viewport.height;
  bounds[2] = bounds[2] * viewport.width;
  bounds[3] = bounds[3] * viewport.height;
  return bounds;
};

export class CharacterObject {
  constructor(data, deps) {
    this._deps = deps;
    this.resourceId = data.resourceId;
    this.sid = data.sid;
    this.spineStudent = null;
    this.spineScenes = {};
    this.sortedLayers = [];
    this.touchBoneMap = {};
    this.talkSentences = [];
    this.currentSentenceIndex = 0;
    this.touchBounds = {};
    this.bgmContext = null;
    this.bgmGainNode = null;
    this.bgmSourceNode = null;
    this.bgmBuffer = null;
    this.isBgmPlaying = false;
    this.voiceAudioMap = {};
    this.activeVoiceAudio = null;
    this.voicePausedBySystem = false;
    this.playRule = null;
    this.voiceRedirect = data.voice;
    this.currentPatType = "pat2";
    this.idleRTimer = null;
    this.scheduledEffects = [];
    this.activeFadeTransition = null;
    this.hasStartedIdle = false;
    this.isStartAnimPlaying = false;
    this.isIdleRPlaying = false;
    this.idleRTrackIndex = 3;
    this.idleAnimNames = new Set();
    this._playedAdditionalOverlays = false;
    this._idleRepeatTimers = new Set();
    this.lastIdleRPoolIndex = -1;
    this._destroyed = false;
  }
  rebuildSortedLayers() {
    const layers = [];
    if (this.spineScenes) {
      for (const scene of Object.values(this.spineScenes)) {
        if (scene) layers.push(scene);
      }
    }
    if (this.spineStudent) {
      layers.push(this.spineStudent);
    }
    layers.sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
    this.sortedLayers = layers;
  }
  destroy() {
    this._destroyed = true;
    clearTimeout(this.idleRTimer);
    this.idleRTimer = null;
    this._clearIdleRepeatTimers();
    this._deps.touchPhysics.resetTouchState();
    this.scheduledEffects = [];
    this.activeFadeTransition = null;
    this._deps.setCurrentTalkAnim("");
    this._deps.clearSubtitle();
    this.sortedLayers = [];
    if (this.spineStudent) {
      this.spineStudent.state?.clearListeners?.();
      this.spineStudent = null;
    }
    if (this.spineScenes) {
      Object.values(this.spineScenes).forEach((spineObject) => {
        spineObject?.state?.clearListeners?.();
      });
      this.spineScenes = {};
    }
    if (this.bgmSourceNode) {
      try {
        this.bgmSourceNode.stop();
      } catch (_) {}
      this.bgmSourceNode.disconnect();
      this.bgmSourceNode = null;
    }
    if (this.bgmContext && this.bgmContext.state !== "closed") {
      this.bgmContext.close().catch(() => {});
    }
    this.bgmContext = null;
    this.bgmGainNode = null;
    this.bgmBuffer = null;
    this.isBgmPlaying = false;
    if (this._unlockAudioHandler) {
      window.removeEventListener("pointerdown", this._unlockAudioHandler);
      window.removeEventListener("keydown", this._unlockAudioHandler);
      this._unlockAudioHandler = null;
    }
    Object.values(this.voiceAudioMap).forEach((audio) => {
      if (audio) {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      }
    });
    this.voiceAudioMap = {};
    this.activeVoiceAudio = null;
    this.voicePausedBySystem = false;
  }
  pauseActiveVoice() {
    if (this._destroyed) return;
    const audio = this.activeVoiceAudio;
    if (audio && !audio.paused && !audio.ended) {
      audio.pause();
      this.voicePausedBySystem = true;
    }
  }
  resumeActiveVoice() {
    if (this._destroyed) return;
    const audio = this.activeVoiceAudio;
    if (this.voicePausedBySystem && this._deps.getCurrentTalkAnim() && audio && !audio.ended) {
      this.voicePausedBySystem = false;
      audio.play().catch(() => {});
    } else {
      this.voicePausedBySystem = false;
    }
  }
  playBgm() {
    if (!this.bgmBuffer || this.isBgmPlaying) return;
    if (!this.bgmContext) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.bgmContext = new AudioCtx();
    }

    this.bgmGainNode = this.bgmContext.createGain();
    this.bgmGainNode.gain.value = clamp(
      this._deps.userConfig.bgmVolume ?? this._deps.DEFAULT_USER_CONFIG.bgmVolume,
      0,
      1,
    );
    this.bgmGainNode.connect(this.bgmContext.destination);

    this.bgmSourceNode = this.bgmContext.createBufferSource();
    this.bgmSourceNode.buffer = this.bgmBuffer;
    this.bgmSourceNode.loop = true;
    this.bgmSourceNode.connect(this.bgmGainNode);
    this.bgmSourceNode.start(0);
    this.isBgmPlaying = true;

    if (this._deps.isEffectivelyPaused()) {
      this.bgmContext.suspend().catch(() => {});
    } else if (this.bgmContext.state === "suspended") {
      this.bgmContext.resume().catch(() => {});
      if (this._unlockAudioHandler) {
        window.removeEventListener("pointerdown", this._unlockAudioHandler);
        window.removeEventListener("keydown", this._unlockAudioHandler);
      }
      this._unlockAudioHandler = () => {
        if (!this._deps.isEffectivelyPaused() && this.bgmContext?.state === "suspended") {
          this.bgmContext.resume().catch(() => {});
        }
        window.removeEventListener("pointerdown", this._unlockAudioHandler);
        window.removeEventListener("keydown", this._unlockAudioHandler);
        this._unlockAudioHandler = null;
      };
      window.addEventListener("pointerdown", this._unlockAudioHandler);
      window.addEventListener("keydown", this._unlockAudioHandler);
    }
  }
  updateAudioVolumes() {
    if (this.bgmGainNode) {
      this.bgmGainNode.gain.value = clamp(
        this._deps.userConfig.bgmVolume ?? this._deps.DEFAULT_USER_CONFIG.bgmVolume,
        0,
        1,
      );
    }
    Object.values(this.voiceAudioMap).forEach((audio) => {
      if (audio) {
        audio.volume = clamp(
          this._deps.userConfig.voiceVolume ?? this._deps.DEFAULT_USER_CONFIG.voiceVolume,
          0,
          1,
        );
      }
    });
  }
  startIdleRTimer() {
    clearTimeout(this.idleRTimer);
    this.idleRTimer = null;
    if (!this.hasStartedIdle || this._deps.userConfig.editMode) return;
    if (this._deps.isDevPureMode()) return;
    const touchState = this._deps.touchPhysics.getState();
    if (
      touchState.isDragging ||
      touchState.currentTouchBoneInfo.length > 0 ||
      this._deps.getDisableTouchEvent()
    ) {
      return;
    }

    const idleRule = this.playRule?.idle_r;
    let delayMs = IDLE_R_DELAY_MS;
    if (
      Array.isArray(idleRule?.delayMs) &&
      idleRule.delayMs.length === 2 &&
      typeof idleRule.delayMs[0] === "number" &&
      Number.isFinite(idleRule.delayMs[0]) &&
      typeof idleRule.delayMs[1] === "number" &&
      Number.isFinite(idleRule.delayMs[1])
    ) {
      const lo = Math.min(idleRule.delayMs[0], idleRule.delayMs[1]);
      const hi = Math.max(idleRule.delayMs[0], idleRule.delayMs[1]);
      delayMs = Math.round(lo + Math.random() * (hi - lo));
    }

    this.idleRTimer = setTimeout(() => {
      if (
        this._destroyed ||
        this._deps.touchPhysics.getState().isDragging ||
        this._deps.touchPhysics.getState().currentTouchBoneInfo.length > 0 ||
        this._deps.getDisableTouchEvent() ||
        this._deps.userConfig.editMode ||
        this._deps.isEffectivelyPaused() ||
        (this._deps.isDevPureMode())
      ) {
        return;
      }

      const rule = this.playRule?.idle_r;
      if (Array.isArray(rule?.pool) && rule.pool.length > 0) {
        const candidates = [];
        let totalWeight = 0;
        for (let i = 0; i < rule.pool.length; i++) {
          if (rule.pool.length > 1 && i === this.lastIdleRPoolIndex) continue;
          const entry = rule.pool[i];
          if (!entry?.main) continue;
          const weight = Number(entry.weight) > 0 ? Number(entry.weight) : 1;
          candidates.push({ index: i, main: entry.main, weight });
          totalWeight += weight;
        }
        if (candidates.length === 0) return;
        let r = Math.random() * totalWeight;
        let picked = candidates[candidates.length - 1];
        for (const c of candidates) {
          r -= c.weight;
          if (r <= 0) {
            picked = c;
            break;
          }
        }
        this.lastIdleRPoolIndex = picked.index;
        this._spinePlayAnimation(picked.main, "idle_r");
        this.isIdleRPlaying = true;
      } else if (rule?.main) {
        this._spinePlayAnimation(rule.main, "idle_r");
        this.isIdleRPlaying = true;
      }
    }, delayMs);
  }
  interruptIdleR(mixDuration = 0.2) {
    clearTimeout(this.idleRTimer);
    this.idleRTimer = null;
    if (this.spineStudent?.state) {
      const trackIdx = this.idleRTrackIndex ?? 3;
      const current = this.spineStudent.state.getCurrent(trackIdx);
      if (current && current.animation?.name !== "<empty>") {
        this.spineStudent.state.setEmptyAnimation(trackIdx, mixDuration);
      }
      this.isIdleRPlaying = false;
    }
  }
  stopIdleR(mixDuration = 0.2) {
    this.interruptIdleR(mixDuration);
  }
  async _spineObjectCreate(resourceName) {
    const skelPath = `./${resourceName}.skel`;
    const atlasPath = `./${resourceName}.atlas`;

    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        if (this._destroyed || !this._deps.getAssetManager() || !this._deps.getGl()) {
          settled = true;
          resolve();
          return;
        }
        if (this._deps.getAssetManager().isLoadingComplete()) {
          settled = true;
          if (this._deps.getAssetManager().hasErrors && this._deps.getAssetManager().hasErrors()) {
            const errors = this._deps.getAssetManager().getErrors
              ? this._deps.getAssetManager().getErrors()
              : {};
            reject(
              new Error(
                `Gagal memuat aset Spine ${resourceName}: ${JSON.stringify(errors)}`,
              ),
            );
          } else {
            resolve();
          }
        }
      };
      const onError = (path, msg) => {
        if (settled) return;
        settled = true;
        reject(new Error(`Gagal memuat aset Spine ${path}: ${msg}`));
      };

      this._deps.getAssetManager().loadBinary(skelPath, finish, onError);
      this._deps.getAssetManager().loadTextureAtlas(atlasPath, finish, onError);

      if (this._deps.getAssetManager().isLoadingComplete()) {
        finish();
      }
    });

    if (this._destroyed || !this._deps.getAssetManager() || !this._deps.getGl()) return null;

    const atlas = this._deps.getAssetManager().get(atlasPath);
    const isPma = Boolean(atlas?.pages?.some((p) => p.pma));
    const isWebGL2 =
      typeof WebGL2RenderingContext !== "undefined" &&
      this._deps.getGl() instanceof WebGL2RenderingContext;
    for (const page of atlas.pages) {
      if (page.texture && page.texture.texture) {
        const isPot =
          page.width > 0 &&
          page.height > 0 &&
          (page.width & (page.width - 1)) === 0 &&
          (page.height & (page.height - 1)) === 0;
        if (isWebGL2 || isPot) {
          this._deps.getGl().bindTexture(this._deps.getGl().TEXTURE_2D, page.texture.texture);
          this._deps.getGl().generateMipmap(this._deps.getGl().TEXTURE_2D);
          this._deps.getGl().texParameteri(
            this._deps.getGl().TEXTURE_2D,
            this._deps.getGl().TEXTURE_MIN_FILTER,
            this._deps.getGl().LINEAR_MIPMAP_LINEAR,
          );
          this._deps.getGl().texParameteri(this._deps.getGl().TEXTURE_2D, this._deps.getGl().TEXTURE_MAG_FILTER, this._deps.getGl().LINEAR);
        }
      }
    }
    const atlasLoader = new spine.AtlasAttachmentLoader(atlas);
    const skeletonBinary = new spine.SkeletonBinary(atlasLoader);
    const skeletonData = skeletonBinary.readSkeletonData(
      this._deps.getAssetManager().get(skelPath),
    );
    const skeleton = new spine.Skeleton(skeletonData);
    const stateData = new spine.AnimationStateData(skeletonData);
    stateData.defaultMix = spineAnimationDefaultMix;
    const state = new spine.AnimationState(stateData);

    skeleton.setToSetupPose();
    updateWorldTransformSafe(skeleton, "reset");

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    const vertices = [];

    for (let i = 0; i < skeleton.slots.length; i++) {
      const slot = skeleton.slots[i];
      if (!slot.bone.active) continue;
      const attachment = slot.getAttachment();
      if (!attachment) continue;

      let vertsLength = 0;
      if (attachment instanceof spine.RegionAttachment) {
        vertsLength = 8;
        attachment.computeWorldVertices(slot, vertices, 0, 2);
      } else if (attachment instanceof spine.MeshAttachment) {
        vertsLength = attachment.worldVerticesLength;
        attachment.computeWorldVertices(slot, 0, vertsLength, vertices, 0, 2);
      } else if (
        attachment instanceof spine.ClippingAttachment ||
        attachment instanceof spine.BoundingBoxAttachment
      ) {
        vertsLength = attachment.worldVerticesLength;
        attachment.computeWorldVertices(slot, 0, vertsLength, vertices, 0, 2);
      }

      for (let v = 0; v < vertsLength; v += 2) {
        const vx = vertices[v];
        const vy = vertices[v + 1];
        if (vx < minX) minX = vx;
        if (vy < minY) minY = vy;
        if (vx > maxX) maxX = vx;
        if (vy > maxY) maxY = vy;
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
      const offset = new spine.Vector2();
      const size = new spine.Vector2();
      skeleton.getBounds(offset, size, []);
      minX = offset.x;
      minY = offset.y;
      maxX = offset.x + size.x;
      maxY = offset.y + size.y;
    }

    const boundsWidth = maxX - minX;
    const boundsHeight = maxY - minY;

    const softMaskCfg = this._deps.getCharacterInfo(this.sid)?.softMask;
    let stencilMask = null;
    if (softMaskCfg !== false) {
      const drawOrder = skeleton.drawOrder;
      const bgMaskName = softMaskCfg?.bgMaskSlot || "BG_Clipping_area";
      const chaMaskName = softMaskCfg?.chaMaskSlot || "Cha_Clipping_area";
      const bgLightPrefix = softMaskCfg?.bgLightPrefix || "BG_Tank_Light_01_";
      const chaLightPrefix = softMaskCfg?.chaLightPrefix || "light_";
      const bgMaskIdx = drawOrder.findIndex((s) => s.data.name === bgMaskName);
      const chaMaskIdx = drawOrder.findIndex((s) => s.data.name === chaMaskName);
      if (bgMaskIdx >= 0 && chaMaskIdx >= 0) {
        let bgLightStart = -1;
        let bgLightEnd = -1;
        let chaLightStart = -1;
        let chaLightEnd = -1;
        for (let i = 0; i < bgMaskIdx; i++) {
          const name = drawOrder[i].data.name;
          if (name.startsWith(bgLightPrefix)) {
            if (bgLightStart < 0) bgLightStart = i;
            bgLightEnd = i;
          } else if (name.startsWith(chaLightPrefix)) {
            if (chaLightStart < 0) chaLightStart = i;
            chaLightEnd = i;
          }
        }
        if (
          bgLightStart >= 0 &&
          bgLightEnd >= bgLightStart &&
          chaLightStart >= 0 &&
          chaLightEnd >= chaLightStart
        ) {
          stencilMask = {
            bgMaskIdx,
            chaMaskIdx,
            bgLightStart,
            bgLightEnd,
            chaLightStart,
            chaLightEnd,
            scratchOrder: [],
          };
        }
      }
    }

    const spineObject = {
      skeleton,
      state,
      isPma,
      stencilMask,
      bounds: {
        x: minX,
        y: minY,
        width: boundsWidth,
        height: boundsHeight,
      },
      mvp: new spine.Matrix4(),
      zIndex: 0,
      visible: true,
      beforeUpdateWorldTransforms: null,
      cssScale: 1,
      localCenterX: minX + boundsWidth / 2,
      localCenterY: minY + boundsHeight / 2,
    };
    this._spineResize(spineObject);
    return spineObject;
  }
  _spineResize(spineObject) {
    const canvas = this._deps.canvasRef.value;
    const canvasW = canvas ? canvas.width : this._deps.getViewportSize().width * this._deps.getRenderScale();
    const canvasH = canvas ? canvas.height : this._deps.getViewportSize().height * this._deps.getRenderScale();
    if (canvasW <= 0 || canvasH <= 0) return;

    const baseScale = this._deps.userConfig.l2dScale || this._deps.DEFAULT_USER_CONFIG.l2dScale;
    const customScale = baseScale * (this._deps.getDevCanvasZoom?.() ?? 1);
    const l2dOffsetX = this._deps.userConfig.l2dOffsetX ?? this._deps.DEFAULT_USER_CONFIG.l2dOffsetX;
    const l2dOffsetY = this._deps.userConfig.l2dOffsetY ?? this._deps.DEFAULT_USER_CONFIG.l2dOffsetY;

    const skelData = spineObject.skeleton.data;
    const isCompactHeader =
      skelData.width > 100 &&
      skelData.height > 100 &&
      skelData.width <= 2560 &&
      skelData.height <= 1600;

    const baseWidth = isCompactHeader ? skelData.width : 2560;
    const baseHeight = isCompactHeader ? skelData.height : 1600;
    const localCenterX = isCompactHeader ? skelData.x + skelData.width / 2 : 0;
    const localCenterY = isCompactHeader
      ? skelData.y + skelData.height / 2
      : 800;

    const wr = canvasW / baseWidth;
    const hr = canvasH / baseHeight;
    let orthoWidth = baseWidth / customScale;
    let orthoHeight = baseHeight / customScale;

    if (wr < hr) {
      orthoWidth = orthoHeight * (canvasW / canvasH);
    } else if (wr > hr) {
      orthoHeight = orthoWidth * (canvasH / canvasW);
    }

    const cssScale = this._deps.getViewportSize().width / orthoWidth;
    const left = localCenterX - orthoWidth / 2 - l2dOffsetX / cssScale;
    const bottom = localCenterY - orthoHeight / 2 + l2dOffsetY / cssScale;

    spineObject.mvp.ortho2d(left, bottom, orthoWidth, orthoHeight);
    spineObject.cssScale = cssScale;
    spineObject.localCenterX = localCenterX;
    spineObject.localCenterY = localCenterY;
  }
  captureInitialBoneAnchors() {
    if (!this.spineStudent) return;

    const skeleton = this.spineStudent.skeleton;
    const state = this.spineStudent.state;

    skeleton.setToSetupPose();
    updateWorldTransformSafe(skeleton, "reset");

    Object.values(this.touchBoneMap).forEach((entry) => {
      if (entry && entry.bone) {
        entry.initialWorldX = entry.bone.worldX;
        entry.initialWorldY = entry.bone.worldY;
        entry.initialWorldScale = Math.hypot(entry.bone.a, entry.bone.c) || 1;
      }
    });

    state.clearTracks();
  }
  updateTransformAndBounds(options = {}) {
    if (!this.spineStudent) return;
    const { preserveSubtitle = false } = options;
    const currentInfo = this._deps.getCharacterInfo(this.sid);

    this._spineResize(this.spineStudent);

    const scenes = currentInfo.extraScenes || {};
    Object.keys(scenes).forEach((key) => {
      if (this.spineScenes[key]) {
        this._spineResize(this.spineScenes[key]);
      }
    });

    const saved = this._deps.loadSavedLayout(this);
    const savedBounds = saved?.bounds || {};

    if (!preserveSubtitle && saved?.subtitle) {
      this._deps.userConfig.subtitlePosX = saved.subtitle.posX ?? this._deps.userConfig.subtitlePosX;
      this._deps.userConfig.subtitlePosY = saved.subtitle.posY ?? this._deps.userConfig.subtitlePosY;
    }

    const resolveBounds = (actionKey, fallbackRaw) => {
      const source = savedBounds[actionKey] || fallbackRaw;
      return boundsTransform(source ? [...source] : null, this._deps.getViewportSize());
    };

    const rawPat1Bounds =
      currentInfo["pat1Bounds"] ||
      currentInfo["patBounds"] ||
      (this.touchBoneMap.pat1 ? [0.06, 0.05, 0, 0, 0] : null);
    const rawPat2Bounds =
      currentInfo["pat2Bounds"] ||
      (this.touchBoneMap.pat2 ? [0.06, 0.05, 0, 0, 0] : null);
    const rawLookBounds = currentInfo["lookBounds"] || null;
    const rawTalkBounds =
      currentInfo["talkBounds"] ||
      (this.touchBoneMap.talk ? [0.06, 0.08, 0, 0.06, 0] : null);
    const rawCheekBounds =
      currentInfo["cheekBounds"] ||
      currentInfo["chinBounds"] ||
      (this.touchBoneMap.cheek ? [0.05, 0.05, 0, 0, 0] : null);

    this.touchBounds = {
      pat1: resolveBounds("pat1", rawPat1Bounds),
      pat2: resolveBounds("pat2", rawPat2Bounds),
      look: resolveBounds("look", rawLookBounds),
      talk: resolveBounds("talk", rawTalkBounds),
      cheek: resolveBounds("cheek", rawCheekBounds),
    };

    const l2dOffsetX = this._deps.userConfig.l2dOffsetX ?? this._deps.DEFAULT_USER_CONFIG.l2dOffsetX;
    const l2dOffsetY = this._deps.userConfig.l2dOffsetY ?? this._deps.DEFAULT_USER_CONFIG.l2dOffsetY;

    Object.values(this.touchBoneMap).forEach((entry) => {
      if (entry && entry.bone) {
        entry.point = {
          x:
            this._deps.getViewportSize().width / 2 +
            l2dOffsetX +
            (entry.initialWorldX - this.spineStudent.localCenterX) *
              this.spineStudent.cssScale,
          y:
            this._deps.getViewportSize().height / 2 +
            l2dOffsetY -
            (entry.initialWorldY - this.spineStudent.localCenterY) *
              this.spineStudent.cssScale,
        };
      }
    });

    this.renderDebugBoxes();
    this._deps.syncEditBoxes();
  }
  renderDebugBoxes() {
    if (!this._deps.effectArea.value) return;
    if (!this._deps.userConfig.debugShowDragArea || this._deps.userConfig.editMode) {
      this._deps.effectArea.value.innerHTML = "";
      this._deps.effectArea.value.style.opacity = 0;
      this._deps.effectArea.value.style.backgroundColor = "#000000";
      return;
    }

    this._deps.effectArea.value.innerHTML = "";
    this._deps.effectArea.value.style.opacity = 1;
    this._deps.effectArea.value.style.backgroundColor = "rgba(0, 0, 0, 0)";

    Object.entries(this.touchBoneMap).forEach(([key, value]) => {
      if (key === "look" || value == null || !this.touchBounds[key]) return;
      const style = HITBOX_STYLE_MAP[key];
      const newDiv = document.createElement("div");
      newDiv.innerText = `${style?.label || key} (${value.bone.data.name})`;
      newDiv.style.color = "white";
      newDiv.style.fontWeight = "bold";
      newDiv.style.fontFamily = "sans-serif";
      newDiv.style.fontSize = "12px";
      newDiv.style.display = "flex";
      newDiv.style.alignItems = "center";
      newDiv.style.justifyContent = "center";
      newDiv.style.border = "2px solid white";
      newDiv.style.boxSizing = "border-box";
      newDiv.style.width = this.touchBounds[key][0] * 2 + "px";
      newDiv.style.height = this.touchBounds[key][1] * 2 + "px";
      newDiv.style.left = value.point.x - this.touchBounds[key][0] + "px";
      newDiv.style.top = value.point.y - this.touchBounds[key][1] + "px";
      newDiv.style.transform = `translate(${this.touchBounds[key][2] || 0}px,${this.touchBounds[key][3] || 0}px) rotate(${this.touchBounds[key][4] || 0}rad)`;
      newDiv.style.backgroundColor = style?.debugColor || "rgba(255, 0, 0, 0.45)";
      newDiv.style.position = "absolute";
      newDiv.style.zIndex = 4;
      this._deps.effectArea.value.appendChild(newDiv);
    });
  }
  _findSkeletonBone(boneName) {
    return findBoneCaseInsensitive(this.spineStudent?.skeleton, boneName);
  }
  _spineAnimationInit() {
    const sid = String(this.sid ?? "default");
    const currentInfo = this._deps.getCharacterInfo(this.sid);
    const rawPlayRule = this._deps.getPlayRule();
    const charKey =
      (sid !== "default" && rawPlayRule[sid] ? sid : null) ||
      (currentInfo.sid && rawPlayRule[currentInfo.sid] ? currentInfo.sid : null) ||
      (this.resourceId && rawPlayRule[this.resourceId] ? this.resourceId : null);
    const charRule = charKey ? rawPlayRule[charKey] : {};
    const defaultRule = rawPlayRule["default"] || rawPlayRule["-1"] || {};
    const extraDefaultRule = rawPlayRule["0"] || {};

    const startRule = charRule["start"] ?? defaultRule["start"];
    const additionalRule =
      charRule["additionalanim"] ?? defaultRule["additionalanim"] ?? [];
    const idleRule = charRule["idle"] ?? defaultRule["idle"];
    const legacyHomeRule = charRule["home"] || defaultRule["home"];

    this.playRule = {
      start: startRule,
      additionalanim: Array.isArray(additionalRule) ? additionalRule : [],
      idle: idleRule,
      home:
        legacyHomeRule ||
        (Array.isArray(idleRule) ? { main: idleRule } : undefined),
      idle_r:
        charRule["idle_r"] ??
        defaultRule["idle_r"] ??
        extraDefaultRule["idle_r"] ??
        null,
      pat1:
        charRule["pat1"] ||
        charRule["pat"] ||
        defaultRule["pat1"] ||
        defaultRule["pat"],
      pat2:
        "pat2" in charRule
          ? charRule["pat2"]
          : "pat2" in defaultRule
            ? defaultRule["pat2"]
            : extraDefaultRule["pat2"] || null,
      look: charRule["look"] || defaultRule["look"],
      cheek:
        charRule["cheek"] ??
        charRule["chin"] ??
        defaultRule["cheek"] ??
        defaultRule["chin"] ??
        null,
    };

    this.idleRTrackIndex =
      this.playRule.idle_r?.main?.[0]?.slot ??
      this.playRule.idle_r?.pool?.[0]?.main?.[0]?.slot ??
      3;

    const idleTrack0Names = Array.isArray(idleRule)
      ? idleRule.filter((i) => (i?.slot ?? 0) === 0 && i?.name).map((i) => i.name)
      : (legacyHomeRule?.main || [])
          .filter((i) => (i?.slot ?? 0) === 0 && i?.loop && i?.name)
          .map((i) => i.name);
    this.idleAnimNames = new Set(idleTrack0Names);

    const legacyBoneRedirect = currentInfo.redirect?.bone || {};
    const resolveLegacyBone = (standardKey, fallbackName) => {
      const entry = Object.entries(legacyBoneRedirect).find(
        ([, target]) => target.toLowerCase() === standardKey,
      );
      return entry ? entry[0] : fallbackName;
    };

    const boneConfig = currentInfo.bones || {
      pat1: resolveLegacyBone("touch_point_key", "Touch_Point_Key"),
      look: resolveLegacyBone("touch_eye_key", "Touch_Eye_Key"),
      talk: resolveLegacyBone("hip", "Hip"),
      cheek: resolveLegacyBone("right_chin", "Right_Chin"),
    };

    const actionPriority = ["pat1", "pat2", "cheek", "talk", "look"];
    const orderedKeys = [
      ...actionPriority.filter((k) => boneConfig[k]),
      ...Object.keys(boneConfig).filter(
        (k) => k !== "camera" && k !== "pan" && !actionPriority.includes(k),
      ),
    ];

    this.touchBoneMap = {};
    orderedKeys.forEach((actionKey) => {
      const cfg = boneConfig[actionKey];
      const hitboxName = typeof cfg === "object" ? cfg.hitbox : cfg;
      const controlName =
        typeof cfg === "object" ? cfg.control || cfg.hitbox : cfg;

      const hitboxBone = this._findSkeletonBone(hitboxName);
      const controlBone = this._findSkeletonBone(controlName) || hitboxBone;

      if (hitboxBone) {
        this.touchBoneMap[actionKey] = {
          bone: hitboxBone,
          controlBone: controlBone,
          initialWorldX: 0,
          initialWorldY: 0,
          initialWorldScale: 1,
          point: { x: 0, y: 0 },
        };
      }
    });

    this.spineStudent.state.addListener({
      event: (_, event) => {
        this._audioControl(event.stringValue);
      },
      end: (entry) => {
        if (this._deps.isDevPureMode()) return;
        if (entry.animation.name.includes("Start") && !this.hasStartedIdle) {
          this._onStartComplete();
        }
      },
      complete: (entry) => {
        if (this._deps.isDevPureMode()) return;
        const name = entry.animation.name;
        if (name.includes("Start") && !this.hasStartedIdle) {
          this._onStartComplete();
        }
        const idleRTrack = this.idleRTrackIndex ?? 3;
        if (this.isIdleRPlaying && entry.trackIndex === idleRTrack && name !== "<empty>") {
          this.spineStudent.state.setEmptyAnimation(
            idleRTrack,
            spineAnimationDefaultMix,
          );
          this.isIdleRPlaying = false;
          this.startIdleRTimer();
        }
        if (
          !name.includes("Idle") &&
          this.talkSentences.includes(name.substring(0, name.lastIndexOf("_")))
        ) {
          const otherSlot = entry.trackIndex === 1 ? 2 : 1;
          const otherEntry = this.spineStudent.state.getCurrent(otherSlot);
          const isOtherTalkRunning =
            otherEntry &&
            otherEntry.animation &&
            otherEntry.animation.name.startsWith("Talk_") &&
            !otherEntry.isComplete();

          if (!isOtherTalkRunning) {
            for (const trackIndex of [1, 2]) {
              const currentEntry = this.spineStudent.state.getCurrent(trackIndex);
              if (currentEntry?.animation?.name?.startsWith("Talk_")) {
                this.spineStudent.state.setEmptyAnimation(
                  trackIndex,
                  spineAnimationDefaultMix,
                );
              }
            }
            this._deps.setDisableTouchEvent(this._deps.userConfig.editMode);
            this._deps.setCurrentTalkAnim("");
            this.voicePausedBySystem = false;
            this.activeVoiceAudio = null;
            this._deps.endSubtitleSession(1800);
            this.startIdleRTimer();
          }
        }
        if (entry.modifyNextStatus) {
          this.spineAnimationControl(entry.modifyName, entry.modifyNextStatus);
        }
      },
    });
    this.spineStudent.state.data.defaultMix = spineAnimationDefaultMix;

    this.currentSentenceIndex = 0;
    this.spineStudent.skeleton.data.animations.forEach((animation) => {
      const name = animation.name;
      if (
        name.startsWith("Talk_") &&
        this.talkSentences.includes(name.substring(0, name.lastIndexOf("_"))) ==
          false
      ) {
        this.talkSentences.push(name.substring(0, name.lastIndexOf("_")));
      }
    });

    this._slotFxConfigs = [];
    this.applySlotOverrides(currentInfo.slotOverrides || {});

    this.spineStudent.beforeUpdateWorldTransforms = (delta) => {
      this._deps.touchPhysics.stepSpring(delta);

      const configs = this._slotFxConfigs;
      for (let i = 0; i < configs.length; i++) {
        const { slot, cfg } = configs[i];
        if (Math.abs(slot.color.a - slot._lastAppliedAlpha) > 0.0001) {
          slot._baseAlpha = slot.color.a;
        }

        if (cfg.visible === false) {
          slot.color.a = 0;
          slot._lastAppliedAlpha = 0;
          continue;
        }

        if (cfg.tint) {
          slot.color.r = clamp(cfg.tint[0], 0, 1);
          slot.color.g = clamp(cfg.tint[1], 0, 1);
          slot.color.b = clamp(cfg.tint[2], 0, 1);
        } else {
          slot.color.r = slot._baseR;
          slot.color.g = slot._baseG;
          slot.color.b = slot._baseB;
        }

        if (typeof cfg.forceAlpha === "number") {
          slot.color.a = cfg.forceAlpha;
        } else if (typeof cfg.alphaMult === "number") {
          slot.color.a = clamp(slot._baseAlpha * cfg.alphaMult, 0, 1);
        } else {
          slot.color.a = slot._baseAlpha;
        }

        slot._lastAppliedAlpha = slot.color.a;
      }
    };
    this.captureInitialBoneAnchors();
    this.updateTransformAndBounds();
  }
  applySlotOverrides(nextOverrides) {
    if (!this.spineStudent) return;
    if (!this._slotFxConfigs) this._slotFxConfigs = [];

    for (let i = 0; i < this._slotFxConfigs.length; i++) {
      const { slot } = this._slotFxConfigs[i];
      if (slot._baseAlpha !== undefined) {
        slot.color.r = slot._baseR;
        slot.color.g = slot._baseG;
        slot.color.b = slot._baseB;
        slot.color.a = slot._baseAlpha;
        slot._lastAppliedAlpha = slot._baseAlpha;
      }
    }
    this._slotFxConfigs.length = 0;

    const overrideEntries = Object.entries(nextOverrides || {});
    if (overrideEntries.length === 0) return;

    this.spineStudent.skeleton.slots.forEach((slot) => {
      const slotName = slot.data.name;
      if (slot._baseAlpha === undefined) {
        slot._baseAlpha = slot.data.color.a;
        slot._baseR = slot.data.color.r;
        slot._baseG = slot.data.color.g;
        slot._baseB = slot.data.color.b;
        slot._lastAppliedAlpha = slot.color.a;
      }

      const matchedOverrides = [
        ...overrideEntries.filter(
          ([pat]) => pat.includes("*") && matchSlotPattern(slotName, pat),
        ),
        ...overrideEntries.filter(
          ([pat]) => !pat.includes("*") && pat === slotName,
        ),
      ];

      if (matchedOverrides.length === 0) return;

      const cfg = {};
      matchedOverrides.forEach(([, raw]) => {
        if (typeof raw === "number") {
          cfg.alphaMult = raw;
        } else if (raw && typeof raw === "object") {
          if (typeof raw.visible === "boolean") cfg.visible = raw.visible;
          if (typeof raw.alphaMult === "number")
            cfg.alphaMult = raw.alphaMult;
          else if (typeof raw.alpha === "number") cfg.alphaMult = raw.alpha;
          if (typeof raw.forceAlpha === "number") {
            cfg.forceAlpha = clamp(raw.forceAlpha, 0, 1);
          }
          if (Array.isArray(raw.tint) && raw.tint.length >= 3) {
            cfg.tint = raw.tint;
          }
        }
      });

      if (Object.keys(cfg).length > 0) {
        this._slotFxConfigs.push({ slot, cfg });
      }
    });
  }
  _clearIdleRepeatTimers() {
    if (!this._idleRepeatTimers) return;
    this._idleRepeatTimers.forEach((id) => clearTimeout(id));
    this._idleRepeatTimers.clear();
  }
  _startRepeatingIdleAnim(targetSpine, item) {
    if (!targetSpine?.skeleton?.data?.findAnimation(item.name)) return;

    const resolveRepeatMs = () => {
      const raw = item.repeatDelay;
      if (Array.isArray(raw) && raw.length >= 2) {
        const lo = Math.max(0, Math.min(Number(raw[0]) || 0, Number(raw[1]) || 0));
        const hi = Math.max(0, Math.max(Number(raw[0]) || 0, Number(raw[1]) || 0));
        return (lo + Math.random() * (hi - lo)) * 1000;
      }
      return Math.max(0, Number(raw) || 0) * 1000;
    };

    const schedule = (waitMs) => {
      if (this._destroyed) return;
      const timerId = setTimeout(() => {
        this._idleRepeatTimers.delete(timerId);
        if (this._destroyed) return;
        if (this._deps.isEffectivelyPaused() || this._deps.isDevPureMode()) {
          schedule(250);
          return;
        }
        const entry = targetSpine.state.setAnimation(item.slot, item.name, false);
        if (!entry) return;
        if (item.mix != null) entry.mixDuration = item.mix;
        entry.listener = {
          complete: () => {
            if (!this._destroyed) schedule(resolveRepeatMs());
          },
        };
      }, Math.max(0, waitMs));
      this._idleRepeatTimers.add(timerId);
    };

    schedule((Number(item.delay) || 0) * 1000);
  }
  _onStartComplete() {
    this._deps.setDisableTouchEvent(this._deps.userConfig.editMode);
    this.isStartAnimPlaying = false;
    this.hasStartedIdle = true;
    this.startIdleRTimer();

    if (this._playedAdditionalOverlays) return;
    this._playedAdditionalOverlays = true;
    const idleOverlays = (this.playRule?.idle || []).filter(
      (i) => (i.slot ?? 0) > 0,
    );
    const normalOverlays = [];
    for (const item of idleOverlays) {
      if (item.repeatDelay != null) {
        const targetSpine = this.spineScenes[item.scene] || this.spineStudent;
        this._startRepeatingIdleAnim(targetSpine, item);
      } else {
        normalOverlays.push(item);
      }
    }
    if (normalOverlays.length > 0) {
      this._spinePlayAnimation(normalOverlays, "none");
    }
  }
  _playHomeSequence() {
    const startList = Array.isArray(this.playRule?.start)
      ? this.playRule.start
      : [];
    const additionalList = Array.isArray(this.playRule?.additionalanim)
      ? this.playRule.additionalanim
      : [];
    const idleList = Array.isArray(this.playRule?.idle)
      ? this.playRule.idle
      : null;

    if (
      idleList === null &&
      (this.playRule?.home?.main ||
        startList.some((i) => /Idle/i.test(i.name) && !/Start/i.test(i.name)))
    ) {
      const legacyList =
        startList.length > 0 ? startList : this.playRule.home.main;
      this._spinePlayAnimation(legacyList, "none");
      return;
    }

    const additionalTrack0 = additionalList.filter((i) => (i.slot ?? 0) === 0);
    const additionalOverlays = additionalList.filter((i) => (i.slot ?? 0) > 0);
    const normalAdditionalOverlays = [];
    for (const item of additionalOverlays) {
      if (item.repeatDelay != null) {
        const targetSpine = this.spineScenes[item.scene] || this.spineStudent;
        this._startRepeatingIdleAnim(targetSpine, item);
      } else {
        normalAdditionalOverlays.push(item);
      }
    }
    const idleTrack0 = (idleList || []).filter((i) => (i.slot ?? 0) === 0);
    const hasStartTrack0 = startList.some(
      (i) =>
        (i.slot ?? 0) === 0 &&
        this.spineStudent?.skeleton?.data?.findAnimation(i.name),
    );

    this.isStartAnimPlaying = hasStartTrack0;
    this._spinePlayAnimation(
      [...startList, ...additionalTrack0, ...idleTrack0, ...normalAdditionalOverlays],
      "none",
    );

    if (!hasStartTrack0) {
      this._onStartComplete();
    }
  }
  spineAnimationControl(actionKey, status) {
    if (actionKey === "none" && status === "main") {
      this._playHomeSequence();
      return;
    }

    if (
      status === "main" &&
      ["pat", "pat1", "pat2", "look", "cheek"].includes(actionKey)
    ) {
      this.interruptIdleR(0.2);
    }

    let ruleKey = actionKey === "none" ? "home" : actionKey;

    if (ruleKey === "pat1" && !this.touchBoneMap["pat2"]) {
      if (status === "main") {
        if (this.playRule["pat2"]) {
          this.currentPatType =
            this.currentPatType === "pat1" ? "pat2" : "pat1";
        } else {
          this.currentPatType = "pat1";
        }
      }
      ruleKey = this.currentPatType;
    }

    if (this.playRule[ruleKey] && this.playRule[ruleKey][status]) {
      this._spinePlayAnimation(this.playRule[ruleKey][status], actionKey);
    }
  }
  spineTalkAnimationControl() {
    this.interruptIdleR(0.2);
    if (this.talkSentences.length === 0) {
      this._deps.setDisableTouchEvent(this._deps.userConfig.editMode);
      this.startIdleRTimer();
      return;
    }
    const baseAnimName = this.talkSentences[this.currentSentenceIndex];
    const target = [
      { name: baseAnimName + "_A", slot: 1 },
      { name: baseAnimName + "_M", slot: 2 },
    ];
    this.currentSentenceIndex =
      (this.currentSentenceIndex + 1) % this.talkSentences.length;

    this.voicePausedBySystem = false;
    this.activeVoiceAudio = null;
    this._deps.setCurrentTalkAnim(baseAnimName);
    const sessionId = this._deps.nextTalkSessionCounter();
    this._deps.beginSubtitleSession(sessionId, baseAnimName);
    const initialSub = this._deps.findSubtitleEntry({ animName: baseAnimName });
    if (initialSub) {
      this._deps.showSubtitle(initialSub, { sessionId, animName: baseAnimName });
    }

    this._spinePlayAnimation(target);
  }
  _spinePlayAnimation(data, name) {
    const initializedSlots = new Set();
    data.forEach((item) => {
      let trackEntry = null;
      const targetSpine = this.spineScenes[item.scene] || this.spineStudent;
      const slotKey = `${item.scene || "student"}_${item.slot}`;

      if (item.name != "None") {
        if (!targetSpine.skeleton.data.findAnimation(item.name)) {
          console.warn(`Animation not found: ${item.name}`);
          return;
        }
        if (!initializedSlots.has(slotKey) && !item.delay) {
          if (item.slot > 0 && !targetSpine.state.getCurrent(item.slot)) {
            targetSpine.state.setEmptyAnimation(item.slot, 0);
            trackEntry = targetSpine.state.addAnimation(
              item.slot,
              item.name,
              item.loop || false,
              0,
            );
          } else {
            trackEntry = targetSpine.state.setAnimation(
              item.slot,
              item.name,
              item.loop || false,
            );
          }
          initializedSlots.add(slotKey);
        } else {
          trackEntry = targetSpine.state.addAnimation(
            item.slot,
            item.name,
            item.loop || false,
            item.delay || 0,
          );
        }
        if (item.mix != null) trackEntry.mixDuration = item.mix;
        if (item.duration) {
          const start = item.start || 0;
          trackEntry.animationStart = start;
          trackEntry.animationEnd = start + item.duration;
          trackEntry.animationLast = trackEntry.animationEnd;
        }
        if (item.start) trackEntry.animationStart = item.start;
        if (item.end) trackEntry.animationEnd = item.end;
      } else {
        trackEntry = targetSpine.state.addEmptyAnimation(
          item.slot,
          item.mix ?? spineAnimationDefaultMix,
          item.delay || 0,
        );
      }
      if (item.audio) {
        this._audioControl(item.audio.name, item.audio, trackEntry);
      }
      if (item.effect) {
        this.animationEffectControl(item.effect, trackEntry);
      }
      if (item.nextStatus && this.spineScenes[item.scene]) {
        trackEntry.modifyNextStatus = item.nextStatus;
      }
      trackEntry.modifyName = name;
    });
  }
  _applyEffect(name, value) {
    if (!this._deps.effectArea.value) return;
    const bgColor = value.color || "#FFFFFF";
    switch (name) {
      case "objectShow":
        value.target.forEach((scene) => {
          if (this.spineScenes[scene] === undefined) {
            if (this.spineStudent) this.spineStudent.visible = true;
          } else {
            this.spineScenes[scene].visible = true;
          }
        });
        break;
      case "objectHide":
        value.target.forEach((scene) => {
          if (this.spineScenes[scene] === undefined) {
            if (this.spineStudent) this.spineStudent.visible = false;
          } else {
            this.spineScenes[scene].visible = false;
          }
        });
        break;
      case "fadeIn": {
        if (this._deps.userConfig.debugShowDragArea || this._deps.userConfig.editMode) {
          this.activeFadeTransition = null;
          this._deps.effectArea.value.style.transition = "none";
          this._deps.effectArea.value.style.opacity = "0";
          this._deps.setEffectFadeAmount(0, 0);
          return;
        }
        const d = Number(value.duration);
        const durationSec = Number.isFinite(d) ? Math.max(0, d) : 0.2;
        this._deps.effectArea.value.style.backgroundColor = bgColor;
        this._deps.effectArea.value.style.transition = "none";
        this._deps.effectArea.value.style.opacity = "1";
        this._deps.effectFadeAmount.value = 1;
        if (durationSec <= 0) {
          this._deps.effectArea.value.style.opacity = "0";
          this._deps.effectFadeAmount.value = 0;
          this.activeFadeTransition = null;
        } else {
          this.activeFadeTransition = {
            startOpacity: 1,
            targetOpacity: 0,
            startFadeAmount: 1,
            targetFadeAmount: 0,
            elapsedSec: 0,
            durationSec,
          };
        }
        break;
      }
      case "fadeOut": {
        if (this._deps.userConfig.debugShowDragArea || this._deps.userConfig.editMode) {
          this.activeFadeTransition = null;
          this._deps.effectArea.value.style.transition = "none";
          this._deps.effectArea.value.style.opacity = "0";
          this._deps.setEffectFadeAmount(0, 0);
          return;
        }
        const d = Number(value.duration);
        const durationSec = Number.isFinite(d) ? Math.max(0, d) : 0.2;
        this._deps.effectArea.value.style.backgroundColor = bgColor;
        this._deps.effectArea.value.style.transition = "none";
        this._deps.effectArea.value.style.opacity = "0";
        this._deps.effectFadeAmount.value = 0;
        if (durationSec <= 0) {
          this._deps.effectArea.value.style.opacity = "1";
          this._deps.effectFadeAmount.value = 1;
          this.activeFadeTransition = null;
        } else {
          this.activeFadeTransition = {
            startOpacity: 0,
            targetOpacity: 1,
            startFadeAmount: 0,
            targetFadeAmount: 1,
            elapsedSec: 0,
            durationSec,
          };
        }
        break;
      }
    }
  }
  updateScheduledEffects(delta) {
    if (delta <= 0) return;

    if (this.scheduledEffects.length > 0) {
      const remainingQueue = [];
      const readyToRun = [];
      for (let i = 0; i < this.scheduledEffects.length; i++) {
        const item = this.scheduledEffects[i];
        item.remainingSec -= delta;
        if (item.remainingSec <= 0) {
          readyToRun.push(item);
        } else {
          remainingQueue.push(item);
        }
      }
      this.scheduledEffects = remainingQueue;
      for (let i = 0; i < readyToRun.length; i++) {
        readyToRun[i].run();
      }
    }

    if (this.activeFadeTransition) {
      const tr = this.activeFadeTransition;
      tr.elapsedSec += delta;
      const rawProgress = clamp(tr.elapsedSec / tr.durationSec, 0, 1);
      const easedProgress = rawProgress * rawProgress * (3 - 2 * rawProgress);
      const nextOpacity =
        tr.startOpacity + (tr.targetOpacity - tr.startOpacity) * easedProgress;
      const nextFadeAmount =
        tr.startFadeAmount +
        (tr.targetFadeAmount - tr.startFadeAmount) * easedProgress;

      if (this._deps.effectArea.value) {
        this._deps.effectArea.value.style.transition = "none";
        this._deps.effectArea.value.style.opacity = String(nextOpacity);
      }
      this._deps.effectFadeAmount.value = nextFadeAmount;

      if (rawProgress >= 1) {
        if (this._deps.effectArea.value) {
          this._deps.effectArea.value.style.opacity = String(tr.targetOpacity);
        }
        this._deps.effectFadeAmount.value = tr.targetFadeAmount;
        this.activeFadeTransition = null;
      }
    }
  }
  animationEffectControl(effects, trackEntry) {
    Object.entries(effects).forEach(([name, value]) => {
      const delaySec = Math.max(
        (value.delay || 0) - (trackEntry?.trackTime || 0),
        0,
      );
      if (delaySec <= 0) {
        this._applyEffect(name, value);
      } else {
        this.scheduledEffects.push({
          remainingSec: delaySec,
          run: () => this._applyEffect(name, value),
        });
      }
    });
  }
  _resolveVoiceAudio(name) {
    const key = String(name || "").toLowerCase();
    if (!key) return null;
    const exact = this.voiceAudioMap[name] || this.voiceAudioMap[key];
    if (exact) return exact;
    const stripPart1 = key.match(/^(.+_\d+)_1$/i);
    if (stripPart1 && this.voiceAudioMap[stripPart1[1]]) {
      return this.voiceAudioMap[stripPart1[1]];
    }
    if (/^(.+_\d+)$/i.test(key) && this.voiceAudioMap[`${key}_1`]) {
      return this.voiceAudioMap[`${key}_1`];
    }
    return null;
  }
  _audioControl(name, info, trackEntry) {
    if (!name) {
      if (info && info.delay && trackEntry) {
        const delaySec = Math.max(info.delay - trackEntry.trackTime, 0);
        if (delaySec > 0) {
          this.scheduledEffects.push({
            remainingSec: delaySec,
            run: () => this.playBgm(),
          });
        } else {
          this.playBgm();
        }
      } else {
        this.playBgm();
      }
      return;
    }
    const tmp = this._resolveVoiceAudio(name);
    if (tmp == null) {
      console.warn(`Unknown audio event: ${name}`);
      return;
    }
    tmp.volume = clamp(
      this._deps.userConfig.voiceVolume ?? this._deps.DEFAULT_USER_CONFIG.voiceVolume,
      0,
      1,
    );

    const triggerAudioAndSubtitle = () => {
      if (this._destroyed) return;
      this.activeVoiceAudio = tmp;
      this.voicePausedBySystem = false;
      const audioFileName = tmp.src
        ? decodeURIComponent(tmp.src.split("/").pop())
        : "";
      if (audioFileName) {
        const syncedSub = this._deps.findSubtitleEntry({
          animName: this._deps.getCurrentTalkAnim(),
          fileName: audioFileName,
        });
        if (syncedSub) {
          const audioDurationMs =
            Number.isFinite(tmp.duration) && tmp.duration > 0
              ? tmp.duration * 1000
              : null;
          this._deps.showSubtitle(syncedSub, {
            sessionId: this._deps.getTalkSessionCounter(),
            animName: this._deps.getCurrentTalkAnim(),
            fileName: audioFileName,
            audioDurationMs,
          });
        }
      }
      if (this._deps.isEffectivelyPaused()) {
        this.voicePausedBySystem = true;
      } else {
        tmp.play().catch(() => {});
      }
    };

    if (info && info.delay && trackEntry) {
      const delaySec = Math.max(info.delay - trackEntry.trackTime, 0);
      if (delaySec > 0) {
        this.scheduledEffects.push({
          remainingSec: delaySec,
          run: triggerAudioAndSubtitle,
        });
      } else {
        triggerAudioAndSubtitle();
      }
    } else {
      triggerAudioAndSubtitle();
    }
  }
  async _audioInit(bgmBytesPromise = null) {
    const events = this.spineStudent.skeleton.data.events;
    const currentInfo = this._deps.getCharacterInfo(this.sid);

    if (currentInfo["bgm"]) {
      try {
        const bgmBytes = await (bgmBytesPromise ||
          loadFileBuffer(`./bgm/${currentInfo["bgm"]}`));
        if (this._destroyed) return;
        if (bgmBytes) {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          this.bgmContext = new AudioCtx();
          this.bgmBuffer = await this.bgmContext.decodeAudioData(
            bgmBytes.buffer.slice(0),
          );
          if (this._destroyed) {
            this.bgmContext.close().catch(() => {});
            this.bgmContext = null;
            return;
          }
        }
      } catch (err) {
        if (this.bgmContext && this.bgmContext.state !== "closed") {
          this.bgmContext.close().catch(() => {});
        }
        this.bgmContext = null;
        console.warn(`Failed to load BGM: ./bgm/${currentInfo["bgm"]}`, err);
      }
    }
    if (this._destroyed) return;

    const audioPathRedirect =
      currentInfo.redirect && currentInfo.redirect.audioPath
        ? currentInfo.redirect.audioPath
        : {};
    const audioNameRedirect =
      currentInfo.redirect && currentInfo.redirect.audioName
        ? currentInfo.redirect.audioName
        : {};

    const defaultVoiceVol = clamp(
      this._deps.userConfig.voiceVolume ?? this._deps.DEFAULT_USER_CONFIG.voiceVolume,
      0,
      1,
    );

    const flatVoiceDir = "./voice/";
    const legacyVoiceDir = `./voice/${this._deps.voiceRegion}/${this.voiceRedirect || this.resourceId}/`;
    const resolveVoiceBaseDir = (sampleFile) => {
      if (this._resolvedVoiceBaseDir || !sampleFile) {
        return Promise.resolve(this._resolvedVoiceBaseDir || flatVoiceDir);
      }
      const resolvedSample = audioPathRedirect[sampleFile] || sampleFile;
      return new Promise((resolve) => {
        let settled = false;
        let timerId = null;
        let probe = null;
        const finish = (dir) => {
          if (settled) return;
          settled = true;
          if (timerId !== null) clearTimeout(timerId);
          if (probe) {
            try {
              probe.removeEventListener("loadedmetadata", onOk);
              probe.removeEventListener("canplay", onOk);
              probe.removeEventListener("error", onFail);
              probe.removeEventListener("abort", onFail);
              probe.removeAttribute("src");
              probe.load();
            } catch (_) {}
          }
          this._resolvedVoiceBaseDir = dir;
          resolve(dir);
        };
        const onOk = () => finish(flatVoiceDir);
        const onFail = () => finish(legacyVoiceDir);
        try {
          probe = new Audio();
          probe.preload = "metadata";
          probe.addEventListener("loadedmetadata", onOk, { once: true });
          probe.addEventListener("canplay", onOk, { once: true });
          probe.addEventListener("error", onFail, { once: true });
          probe.addEventListener("abort", onFail, { once: true });
          timerId = setTimeout(onFail, 1500);
          probe.src = `${flatVoiceDir}${resolvedSample}`;
          probe.load();
        } catch (_) {
          finish(legacyVoiceDir);
        }
      });
    };

    const knownVoiceByStem = new Map();
    const createVoiceAudio = (fileName, label) => {
      const resolvedFile = audioPathRedirect[fileName] || fileName;
      const m1 = resolvedFile.match(/^(.+_\d+)_1(\.[^.]+)$/i);
      const m0 = !m1 && resolvedFile.match(/^(.+_\d+)(\.[^.]+)$/i);
      const altFile = m1 ? `${m1[1]}${m1[2]}` : m0 ? `${m0[1]}_1${m0[2]}` : null;
      const primaryDir = this._resolvedVoiceBaseDir || flatVoiceDir;
      const fallbackDir = primaryDir === flatVoiceDir ? legacyVoiceDir : flatVoiceDir;
      const baseDirs = primaryDir === fallbackDir ? [primaryDir] : [primaryDir, fallbackDir];
      const candidates = [];
      const seenUrls = new Set();
      for (const dir of baseDirs) {
        for (const f of altFile ? [resolvedFile, altFile] : [resolvedFile]) {
          const url = `${dir}${f}`;
          if (!seenUrls.has(url)) {
            seenUrls.add(url);
            candidates.push({ dir, url });
          }
        }
      }
      const audio = new Audio();
      audio.preload = "metadata";
      audio.volume = defaultVoiceVol;
      let idx = 0;
      audio.addEventListener("loadedmetadata", () => {
        if (!this._resolvedVoiceBaseDir && candidates[idx]) {
          this._resolvedVoiceBaseDir = candidates[idx].dir;
        }
      });
      audio.addEventListener("error", () => {
        idx += 1;
        if (idx < candidates.length) {
          audio.src = candidates[idx].url;
          return;
        }
        console.warn(`Failed to load audio for event ${label}, path ${audio.src || candidates[0].url}`);
      });
      audio.src = candidates[0].url;
      return audio;
    };

    const subData = await loadJsonCached("./subtitles.json").catch(() => ({}));
    if (this._destroyed) return;
    const subEntries =
      subData[this.sid] || subData[this.resourceId] || subData.default || [];
    const firstSubFile = Array.isArray(subEntries)
      ? subEntries.find((item) => item?.file)?.file
      : null;
    const firstEventFile = events.find((e) => e.audioPath?.length > 0)?.audioPath;
    const sampleFile = firstSubFile
      ? String(firstSubFile).toLowerCase()
      : firstEventFile
        ? firstEventFile.substring(firstEventFile.lastIndexOf("/") + 1).replace(".wav", ".ogg").toLowerCase()
        : null;

    // Muat audio voice secara asinkron di latar belakang tanpa memblokir tampilan karakter
    (async () => {
      await resolveVoiceBaseDir(sampleFile);
      if (this._destroyed) return;
      if (Array.isArray(subEntries)) {
        for (const item of subEntries) {
          if (!item?.file) continue;
          const fileName = String(item.file).toLowerCase();
          const stem = fileName.replace(/\.[^.]+$/, "");
          if (!knownVoiceByStem.has(stem)) {
            const audio = createVoiceAudio(fileName, stem);
            knownVoiceByStem.set(stem, audio);
            this.voiceAudioMap[stem] = audio;
          }
        }
      }

      for (const event of events) {
        if (event.audioPath && event.audioPath.length > 0) {
          const tmpName = event.audioPath
            .substring(event.audioPath.lastIndexOf("/") + 1)
            .replace(".wav", ".ogg")
            .toLowerCase();
          const stem = tmpName.replace(/\.[^.]+$/, "");
          const stripPart1 = stem.match(/^(.+_\d+)_1$/i);
          const audio =
            knownVoiceByStem.get(stem) ||
            (stripPart1 && knownVoiceByStem.get(stripPart1[1])) ||
            (/^(.+_\d+)$/i.test(stem) && knownVoiceByStem.get(`${stem}_1`)) ||
            createVoiceAudio(tmpName, event.name);
          if (!knownVoiceByStem.has(stem)) knownVoiceByStem.set(stem, audio);
          const index = event.name.lastIndexOf("/");
          const name = index > 0 ? event.name.substring(index + 1) : event.name;
          const mappedName = audioNameRedirect[name] || name;
          this.voiceAudioMap[mappedName] = audio;
          this.voiceAudioMap[mappedName.toLowerCase()] = audio;
        }
      }
    })().catch(() => {});
  }
  async spineInit() {
    const currentInfo = this._deps.getCharacterInfo(this.sid);
    const scenes = currentInfo.extraScenes || {};
    const bgmPromise = currentInfo["bgm"]
      ? loadFileBuffer(`./bgm/${currentInfo["bgm"]}`).catch(() => null)
      : null;

    const studentPromise = this._spineObjectCreate(this.resourceId + "_home");
    const sceneEntries = Object.entries(scenes);
    const extraScenePromises = sceneEntries.map(async ([key, value]) => {
      const spineObject = await this._spineObjectCreate(key);
      if (!spineObject || this._destroyed) return;
      spineObject.zIndex = value.zIndex ?? 0;
      spineObject.state.addListener({
        end: (entry) => {
          const nextStatus = entry.modifyNextStatus;
          if (nextStatus) {
            entry.modifyNextStatus = null;
            this.spineAnimationControl(entry.modifyName, nextStatus);
          }
        },
        complete: (entry) => {
          const nextStatus = entry.modifyNextStatus;
          if (nextStatus) {
            entry.modifyNextStatus = null;
            this.spineAnimationControl(entry.modifyName, nextStatus);
          }
        },
      });
      this.spineScenes[key] = spineObject;
    });

    const [studentSpine] = await Promise.all([
      studentPromise,
      ...extraScenePromises,
    ]);
    if (this._destroyed || !studentSpine) return;

    studentSpine.zIndex = currentInfo.zIndex ?? 0;
    this.spineStudent = studentSpine;
    this.rebuildSortedLayers();

    await Promise.all([
      this._spineAnimationInit(),
      this._audioInit(bgmPromise),
    ]);
  }
  begin() {
    this.hasStartedIdle = false;
    this.isStartAnimPlaying = false;
    this.isIdleRPlaying = false;
    this._playedAdditionalOverlays = false;
    this._clearIdleRepeatTimers();

    this._deps.bokehElapsedTime.value = 0;
    this._deps.cameraMaskLag.reset();
    this._deps.activeCharSid.value = this.sid ?? "default";
    this._deps.activeCharInfo.value = this._deps.getCharacterInfo(this.sid);
    this._deps.syncActiveEffectConfigs(this.sid);

    this.spineAnimationControl("none", "main");
    this.animationEffectControl({ fadeIn: { duration: 0.4 } }, {});
    if (this._deps.getPostController()) {
      const currentInfo = this._deps.getCharacterInfo(this.sid);
      this._deps.getPostController().playStartIntro(currentInfo.postProcessIntroMs ?? 1400);
    }
    this.playBgm();
  }
}
