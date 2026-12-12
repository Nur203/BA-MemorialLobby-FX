<script setup>
import { ref, reactive, onUnmounted } from "vue";
import { clamp } from "../js/effectUtils.js";

defineProps({
  debugState: { type: Object, required: true },
  validPointCounts: { type: Object, required: true },
  elapsedTime: { type: Number, default: 0 },
  getLayerSpacing: { type: Function, required: true },
  getLayerShape: { type: Function, required: true },
});

const emit = defineEmits([
  "close",
  "setViewScale",
  "selectPhase",
  "spacingInput",
  "setShape",
  "resetSpacing",
  "copyMaskAll",
  "resetMaskDefault",
  "clearMask",
  "exportMask",
  "saveMask",
  "saveAllMasks",
  "setManualMode",
  "clearManual",
  "rebuildPools",
  "stepSeed",
  "rerollSeed",
  "copyJson",
  "saveJson",
  "setSizeScale",
  "setOpacityScale",
  "resetPhaseScales",
  "setCrossLayerMinDist",
]);

const IS_DEV = import.meta.env.DEV;
const hudRef = ref(null);

const hudPos = reactive({
  x: 16,
  y: 16,
  dragging: false,
  offsetX: 0,
  offsetY: 0,
});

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
  if (!IS_DEV || !hudPos.dragging) return;
  const hudEl = hudRef.value;
  const maxW = window.innerWidth - (hudEl ? hudEl.offsetWidth : 310) - 8;
  const maxH = window.innerHeight - (hudEl ? hudEl.offsetHeight : 510) - 8;
  hudPos.x = clamp(e.clientX - hudPos.offsetX, 8, Math.max(8, maxW));
  hudPos.y = clamp(e.clientY - hudPos.offsetY, 8, Math.max(8, maxH));
};

const onHudDragEnd = () => {
  hudPos.dragging = false;
  window.removeEventListener("pointermove", onHudDragMove);
  window.removeEventListener("pointerup", onHudDragEnd);
};

onUnmounted(() => {
  if (IS_DEV) {
    window.removeEventListener("pointermove", onHudDragMove);
    window.removeEventListener("pointerup", onHudDragEnd);
  }
});
</script>

<template>
  <div
    v-if="IS_DEV && debugState.open"
    ref="hudRef"
    class="bokeh-hud"
    :style="{ left: `${hudPos.x}px`, top: `${hudPos.y}px` }"
    @pointerdown.stop
  >
    <div
      class="hud-header is-draggable"
      title="Drag to move"
      @pointerdown="onHudDragStart"
    >
      <strong>Bokeh Inspector [B]</strong>
      <button class="hud-close" @click="emit('close')">×</button>
    </div>

    <div class="hud-section">
      <div class="hud-label">
        Viewport Zoom:
        <span class="hud-num">{{ Math.round(debugState.viewScale * 100) }}%</span>
      </div>
      <div class="hud-row">
        <input
          type="range"
          min="0.35"
          max="1"
          step="0.05"
          :value="debugState.viewScale"
          @input="emit('setViewScale', $event.target.value)"
        />
        <button class="hud-btn" @click="emit('setViewScale', 0.5)">50%</button>
        <button class="hud-btn" @click="emit('setViewScale', 1.0)">100%</button>
      </div>
    </div>

    <div class="hud-section">
      <div class="hud-label">
        Phase Mask (<span class="hud-num">{{
          validPointCounts[debugState.activeMaskPhase]
        }}</span>
        px)
      </div>
      <div class="hud-row hud-seg">
        <button
          class="hud-btn tab-btn"
          :class="{ active: debugState.activeMaskPhase === 'beforeZoom' }"
          @click="emit('selectPhase', 'beforeZoom')"
        >
          Before
        </button>
        <button
          class="hud-btn tab-btn"
          :class="{ active: debugState.activeMaskPhase === 'duringZoom' }"
          @click="emit('selectPhase', 'duringZoom')"
        >
          During
        </button>
        <button
          class="hud-btn tab-btn"
          :class="{ active: debugState.activeMaskPhase === 'afterZoom' }"
          @click="emit('selectPhase', 'afterZoom')"
        >
          After
        </button>
      </div>

      <div class="hud-row">
        <span class="layer-tag large">
          Large
          <strong class="hud-num">{{
            getLayerSpacing("large", debugState.activeMaskPhase).toFixed(2)
          }}</strong>
        </span>
        <input
          type="range"
          min="0.1"
          max="2.0"
          step="0.05"
          :value="getLayerSpacing('large', debugState.activeMaskPhase)"
          @input="emit('spacingInput', 'large', $event.target.value)"
        />
        <div class="hud-seg">
          <button
            class="hud-btn shape-btn"
            :class="{
              active:
                getLayerShape('large', debugState.activeMaskPhase) === 'solid',
            }"
            title="Solid disc"
            @click="emit('setShape', 'large', 'solid')"
          >
            Solid
          </button>
          <button
            class="hud-btn shape-btn"
            :class="{
              active:
                getLayerShape('large', debugState.activeMaskPhase) ===
                'gradient',
            }"
            title="Radial gradient"
            @click="emit('setShape', 'large', 'gradient')"
          >
            Grad
          </button>
        </div>
        <button
          class="hud-btn"
          title="Reset Large spacing for this phase"
          @click="emit('resetSpacing', 'large')"
        >
          Reset
        </button>
      </div>

      <div class="hud-row">
        <span class="layer-tag small">
          Small
          <strong class="hud-num">{{
            getLayerSpacing("small", debugState.activeMaskPhase).toFixed(2)
          }}</strong>
        </span>
        <input
          type="range"
          min="0.1"
          max="2.0"
          step="0.05"
          :value="getLayerSpacing('small', debugState.activeMaskPhase)"
          @input="emit('spacingInput', 'small', $event.target.value)"
        />
        <div class="hud-seg">
          <button
            class="hud-btn shape-btn"
            :class="{
              active:
                getLayerShape('small', debugState.activeMaskPhase) === 'solid',
            }"
            title="Solid disc"
            @click="emit('setShape', 'small', 'solid')"
          >
            Solid
          </button>
          <button
            class="hud-btn shape-btn"
            :class="{
              active:
                getLayerShape('small', debugState.activeMaskPhase) ===
                'gradient',
            }"
            title="Radial gradient"
            @click="emit('setShape', 'small', 'gradient')"
          >
            Grad
          </button>
        </div>
        <button
          class="hud-btn"
          title="Reset Small spacing for this phase"
          @click="emit('resetSpacing', 'small')"
        >
          Reset
        </button>
      </div>

      <div class="hud-row">
        <span class="layer-tag">
          Cross-Layer Dist
          <strong class="hud-num">{{
            debugState.crossLayerMinDist.toFixed(2)
          }}</strong>
        </span>
        <input
          type="range"
          min="0"
          max="1.5"
          step="0.05"
          :value="debugState.crossLayerMinDist"
          @input="emit('setCrossLayerMinDist', $event.target.value)"
        />
      </div>

      <div class="hud-row">
        <button class="hud-btn full" @click="emit('copyMaskAll')">
          Copy Mask to All Phases
        </button>
      </div>
    </div>

    <div class="hud-section">
      <div class="hud-label">
        Scale &amp; Opacity ({{ debugState.activeMaskPhase }})
      </div>
      <div class="hud-row">
        <span class="layer-tag large">
          L Size
          <strong class="hud-num">{{
            debugState.sizeScale.large[debugState.activeMaskPhase].toFixed(2)
          }}</strong>
        </span>
        <input
          type="range"
          min="0.25"
          max="3"
          step="0.05"
          :value="debugState.sizeScale.large[debugState.activeMaskPhase]"
          @input="emit('setSizeScale', 'large', $event.target.value)"
        />
      </div>
      <div class="hud-row">
        <span class="layer-tag large">
          L Opacity
          <strong class="hud-num">{{
            debugState.opacityScale.large[debugState.activeMaskPhase].toFixed(2)
          }}</strong>
        </span>
        <input
          type="range"
          min="0"
          max="3"
          step="0.05"
          :value="debugState.opacityScale.large[debugState.activeMaskPhase]"
          @input="emit('setOpacityScale', 'large', $event.target.value)"
        />
      </div>
      <div class="hud-row">
        <span class="layer-tag small">
          S Size
          <strong class="hud-num">{{
            debugState.sizeScale.small[debugState.activeMaskPhase].toFixed(2)
          }}</strong>
        </span>
        <input
          type="range"
          min="0.25"
          max="3"
          step="0.05"
          :value="debugState.sizeScale.small[debugState.activeMaskPhase]"
          @input="emit('setSizeScale', 'small', $event.target.value)"
        />
      </div>
      <div class="hud-row">
        <span class="layer-tag small">
          S Opacity
          <strong class="hud-num">{{
            debugState.opacityScale.small[debugState.activeMaskPhase].toFixed(2)
          }}</strong>
        </span>
        <input
          type="range"
          min="0"
          max="3"
          step="0.05"
          :value="debugState.opacityScale.small[debugState.activeMaskPhase]"
          @input="emit('setOpacityScale', 'small', $event.target.value)"
        />
      </div>
      <div class="hud-row">
        <button class="hud-btn full" @click="emit('resetPhaseScales')">
          Reset Phase Scales
        </button>
      </div>
    </div>

    <div class="hud-section">
      <div class="hud-label">Mask Brush</div>
      <div class="hud-row hud-seg">
        <button
          class="hud-btn tab-btn"
          :class="{ active: debugState.brushMode === 'paint' }"
          @click="debugState.brushMode = 'paint'"
        >
          Paint
        </button>
        <button
          class="hud-btn tab-btn"
          :class="{ active: debugState.brushMode === 'erase' }"
          @click="debugState.brushMode = 'erase'"
        >
          Erase
        </button>
      </div>
      <div class="hud-row">
        <span>
          Brush Size: <strong class="hud-num">{{ debugState.brushSize }}</strong>
        </span>
        <input
          type="range"
          min="3"
          max="45"
          v-model.number="debugState.brushSize"
        />
      </div>
      <div class="hud-row">
        <button class="hud-btn" @click="emit('resetMaskDefault')">
          Default
        </button>
        <button class="hud-btn danger" @click="emit('clearMask')">Clear</button>
        <button class="hud-btn" @click="emit('exportMask')">Export PNG</button>
      </div>
      <div class="hud-row">
        <button class="hud-btn" @click="emit('saveMask')">Save Mask</button>
        <button class="hud-btn" @click="emit('saveAllMasks')">Save All Masks</button>
      </div>
    </div>

    <div class="hud-section">
      <div class="hud-label">
        Manual Placement ({{ debugState.activeMaskPhase }}) (<span
          class="hud-num"
          >{{
            debugState.manualPoints.filter(
              (p) => p.phase === debugState.activeMaskPhase,
            ).length
          }}</span
        >)
      </div>
      <div class="hud-row">
        <button
          class="hud-btn"
          :class="{ active: debugState.manualMode === 'place' }"
          title="Shift+Click: Small"
          @click="emit('setManualMode', 'place')"
        >
          Place
        </button>
        <button
          class="hud-btn"
          :class="{ active: debugState.manualMode === 'delete' }"
          @click="emit('setManualMode', 'delete')"
        >
          Delete
        </button>
        <button class="hud-btn danger" @click="emit('clearManual')">Clear</button>
        <span class="hud-hint">Shift: Small</span>
      </div>
    </div>

    <div class="hud-section">
      <div class="hud-label">Seed</div>
      <div class="hud-row">
        <input
          type="number"
          class="hud-input hud-num"
          v-model.number="debugState.seed"
          @change="emit('rebuildPools')"
        />
        <button class="hud-btn" @click="emit('stepSeed', -1)">-1</button>
        <button class="hud-btn" @click="emit('stepSeed', 1)">+1</button>
        <button class="hud-btn primary" @click="emit('rerollSeed')">
          Random
        </button>
      </div>
    </div>

    <div class="hud-section">
      <div class="hud-label">
        Playback (<span class="hud-num">{{ elapsedTime.toFixed(1) }}s</span>)
      </div>
      <div class="hud-row">
        <select class="hud-select" v-model="debugState.phaseLock">
          <option value="auto">Auto (Timeline)</option>
          <option value="beforeZoom">Lock: beforeZoom</option>
          <option value="duringZoom">Lock: duringZoom</option>
          <option value="afterZoom">Lock: afterZoom</option>
        </select>
        <button
          class="hud-btn"
          :class="{ active: debugState.freezeParticles }"
          @click="debugState.freezeParticles = !debugState.freezeParticles"
        >
          {{ debugState.freezeParticles ? "Resume" : "Freeze" }}
        </button>
      </div>
      <div class="hud-row">
        <label class="hud-check">
          <input type="checkbox" v-model="debugState.showMaskOverlay" />
          Show Mask
        </label>
        <label class="hud-check">
          <input type="checkbox" v-model="debugState.showClearanceRings" />
          Show Bounds
        </label>
      </div>
    </div>

    <div class="hud-footer">
      <div class="hud-row">
        <button class="hud-btn primary" @click="emit('copyJson')">
          Copy bokeh.json
        </button>
        <button class="hud-btn primary" @click="emit('saveJson')">
          Save bokeh.json
        </button>
      </div>
      <div v-if="debugState.statusMsg" class="hud-status">
        {{ debugState.statusMsg }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.bokeh-hud {
  position: fixed;
  z-index: 20;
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

.hud-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid #324259;
  user-select: none;
}

.hud-header.is-draggable {
  cursor: grab;
}

.hud-header.is-draggable:active {
  cursor: grabbing;
}

.hud-close {
  background: transparent;
  border: none;
  color: #8fa3bd;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
}

.hud-close:hover {
  color: #e8eff7;
}

.hud-section {
  margin-bottom: 8px;
  padding-bottom: 7px;
  border-bottom: 1px solid #263447;
}

.hud-label {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #8fa3bd;
  margin-bottom: 5px;
}

.hud-row {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 5px;
}

.hud-row:last-child {
  margin-bottom: 0;
}

.hud-row input[type="range"] {
  min-width: 0;
  flex: 1;
}

.hud-seg {
  display: flex;
  gap: 0;
}

.hud-seg .hud-btn {
  border-radius: 0;
  margin-left: -1px;
}

.hud-seg .hud-btn:first-child {
  margin-left: 0;
  border-top-left-radius: 3px;
  border-bottom-left-radius: 3px;
}

.hud-seg .hud-btn:last-child {
  border-top-right-radius: 3px;
  border-bottom-right-radius: 3px;
}

.hud-seg .hud-btn.active {
  position: relative;
  z-index: 1;
}

.hud-num {
  font-family: monospace;
  font-variant-numeric: tabular-nums;
}

.hud-hint {
  margin-left: auto;
  font-size: 10px;
  color: #8fa3bd;
}

.layer-tag {
  min-width: 78px;
  font-size: 11px;
}

.layer-tag.large {
  color: #8fc7ff;
}

.layer-tag.small {
  color: #c6d4e5;
}

.hud-btn {
  padding: 4px 7px;
  border-radius: 3px;
  border: 1px solid #324259;
  background: #222e40;
  color: #e8eff7;
  font-size: 11px;
  cursor: pointer;
}

.hud-btn.shape-btn {
  padding: 3px 6px;
  font-size: 10px;
}

.hud-btn:hover {
  background: #2b3a52;
}

.hud-btn.tab-btn {
  flex: 1;
  text-align: center;
  font-weight: 600;
}

.hud-btn.active,
.hud-btn.primary {
  background: #128afa;
  border-color: #3da5ff;
  color: #ffffff;
  font-weight: 600;
}

.hud-btn.danger {
  background: #3d2229;
  border-color: #8a3a47;
  color: #f2b8c0;
}

.hud-btn.full {
  width: 100%;
  padding: 5px;
}

.hud-input,
.hud-select {
  flex: 1;
  padding: 4px 6px;
  border-radius: 3px;
  border: 1px solid #324259;
  background: #121923;
  color: #e8eff7;
  font-size: 11px;
}

.hud-check {
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.hud-status {
  margin-top: 6px;
  text-align: center;
  color: #4ade80;
  font-weight: 600;
}
</style>
