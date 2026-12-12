import BAClickFX from "../vendor/ba-click-fx/ba-click-fx.canvas2d.js";

export function useBaClickFx(deps) {
  const { baFxCanvasRef, userConfig, isEffectivelyPaused } = deps;

  let baClickFx = null;
  const baClickFxPointer = { active: new Set() };

  const destroyBaClickFx = () => {
    baClickFx?.destroy();
    baClickFx = null;
    baClickFxPointer.active.clear();
  };

  const syncBaClickFx = () => {
    const enabled =
      userConfig.baClickFx && !userConfig.editMode && !isEffectivelyPaused();
    baClickFx?.setPaused(!enabled, { clear: !enabled });
  };

  const createBaClickFx = () => {
    destroyBaClickFx();
    const canvas = baFxCanvasRef.value;
    if (!canvas || !userConfig.baClickFx) return;
    baClickFx = new BAClickFX({ target: canvas, autoLoop: false });
    baClickFx.resize(window.innerWidth, window.innerHeight, 1);
  };

  const handleBaClickResize = () =>
    baClickFx?.resize(window.innerWidth, window.innerHeight, 1);

  const handleBaClickPointerDown = (event) => {
    if (
      !baClickFx ||
      !userConfig.baClickFx ||
      userConfig.editMode ||
      isEffectivelyPaused()
    )
      return;
    if (!userConfig.baClickFxClick && !userConfig.baClickFxTrail) return;
    if (!userConfig.baClickFxTrail) {
      if (userConfig.baClickFxClick) {
        baClickFx.boom(event.clientX, event.clientY);
        baClickFx.drawNow();
      }
      return;
    }
    baClickFx.pointerDown({
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
    });
    baClickFx.drawNow();
    baClickFxPointer.active.add(event.pointerId);
  };

  const handleBaClickPointerMove = (event) => {
    if (
      !baClickFx ||
      !userConfig.baClickFxTrail ||
      !baClickFxPointer.active.has(event.pointerId)
    )
      return;
    baClickFx.pointerMove({
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
    });
  };

  const handleBaClickPointerUp = (event) => {
    if (
      !baClickFx ||
      !userConfig.baClickFxTrail ||
      !baClickFxPointer.active.has(event.pointerId)
    )
      return;
    baClickFx.pointerUp(event.pointerId);
    baClickFxPointer.active.delete(event.pointerId);
  };

  const ensureBaClickFx = () => {
    if (userConfig.baClickFx) {
      if (!baClickFx) createBaClickFx();
      syncBaClickFx();
    } else {
      destroyBaClickFx();
    }
  };

  const initBaClickFx = () => {
    try {
      createBaClickFx();
      syncBaClickFx();
    } catch (error) {
      console.warn("[ba-click-fx] initialization skipped", error);
      destroyBaClickFx();
    }
  };

  const tickBaClickFx = (now) => {
    baClickFx?.tick(now);
  };

  const attachBaClickFxListeners = () => {
    window.addEventListener("resize", handleBaClickResize);
    window.addEventListener("pointerdown", handleBaClickPointerDown);
    window.addEventListener("pointermove", handleBaClickPointerMove);
    window.addEventListener("pointerup", handleBaClickPointerUp);
    window.addEventListener("pointercancel", handleBaClickPointerUp);
  };

  const disposeBaClickFx = () => {
    window.removeEventListener("resize", handleBaClickResize);
    window.removeEventListener("pointerdown", handleBaClickPointerDown);
    window.removeEventListener("pointermove", handleBaClickPointerMove);
    window.removeEventListener("pointerup", handleBaClickPointerUp);
    window.removeEventListener("pointercancel", handleBaClickPointerUp);
    destroyBaClickFx();
  };

  return {
    syncBaClickFx,
    ensureBaClickFx,
    initBaClickFx,
    tickBaClickFx,
    attachBaClickFxListeners,
    disposeBaClickFx,
  };
}
