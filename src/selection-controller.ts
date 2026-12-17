import { noteAction } from "./diagnostics";
import { app, bumpPixelVersion, flashStatus } from "./appState.svelte.js";
import type { PxRect } from "./dirty-rect";
import { isWithin, type Layer, type LayerManager } from "./layers";
import { meshStepBlock } from "./mesh-size";
import type { Selection, SelectionRect } from "./selection";
import { pushPixelEdit } from "./undo";

interface SelectionUI {
  readonly refPaintRefused: string;
  readonly layers: LayerManager;
  readonly selection: Selection;
  endGesture(): void;
  selecting(): boolean;
  selectTool(): void;
  paintBlock(layer: Layer): string;
  inkBounds(layer: Layer): PxRect | null;
  refHandlesBlock(layer: Layer): string;
  hasRefHandles(): boolean;
  storeRefPlacement(): void;
  canPaste(): boolean;
  clearOutline(): void;
  scheduleComposite(): void;
  bumpLayerVersion(): void;
}

export function createSelectionController(ui: SelectionUI) {
  const {
    endGesture,
    paintBlock,
    inkBounds,
    refHandlesBlock,
    storeRefPlacement,
    canPaste,
    scheduleComposite,
    bumpLayerVersion,
  } = ui;
  let pending: { layer: Layer; before: ImageData } | null = null;
  let selectionMode: "create" | "drag" | null = null;

  function lift(): boolean {
    const { selection, layers } = ui;
    const layer = layers.active;
    const why = paintBlock(layer);
    if (why) return (flashStatus(why), false);
    const before = layers.getSnapshot();
    const lifted = selection.liftPixels(layer.ctx, layers.pixelRatio);
    if (!lifted) return (flashStatus("Couldn’t lift the selection — try a smaller area"), false);
    pending = { layer, before };
    selection.beginTransform(lifted);
    layers.composite();
    return true;
  }

  /** Nothing selected: the transform actions take the whole active layer, as Photoshop's Ctrl+T —
   *  a marquee around its pixels, so the handles hug the art rather than the page. False (and says
   *  why) when there is nothing it could take. A reference is left to its own handles. */
  function selectLayerContent(): boolean {
    const { selection, layers } = ui;
    if (!selection || !layers) return false;
    if (selection.active) return true;
    const layer = layers.active;
    if (layers.activeIsGroup) return (flashStatus(paintBlock(layer)), false);
    if (layer.ref) return false;
    if (layers.isLocked(layer)) return (flashStatus("Layer is locked"), false);
    if (layers.isHidden(layer)) return (flashStatus("Layer is hidden"), false);
    const b = inkBounds(layer);
    if (!b) return (flashStatus("The layer is empty — nothing to transform"), false);
    const s = layer.canvas.width / app.docWidth; // layer px per doc unit (the pixel ratio)
    const x = Math.floor(b.x / s);
    const y = Math.floor(b.y / s);
    selection.selectRect({
      x,
      y,
      w: Math.ceil((b.x + b.w) / s) - x,
      h: Math.ceil((b.y + b.h) / s) - y,
    });
    return true;
  }

  function enterFreeTransform() {
    const { selection, layers } = ui;
    if (!selection || !layers) return;
    endGesture();
    // A reference shows its handles whenever it is active; say why when it can't.
    if (layers.activeRef) {
      const why = refHandlesBlock(layers.activeRef);
      if (why) flashStatus(why);
      return;
    }
    if (!selectLayerContent() || selection.state !== "selected") return;
    lift();
  }

  /**
   * Enter warp/mesh mode at the requested grid resolution.
   * - From 'selected', lifts pixels and goes straight to warping.
   * - From 'transforming', initializes the grid from the current matrix.
   * - From 'warping' at a different density, resamples (preserves edits via bilinear).
   */
  function enterWarp(rows: number, cols: number) {
    const { selection, layers } = ui;
    if (!selection || !layers) return;
    endGesture();
    if (ui.hasRefHandles() || layers.activeRef) {
      return flashStatus("A reference moves, scales and rotates only — Bake it to warp it");
    }
    if (!selectLayerContent()) return;
    if (selection.state === "selected" && !lift()) return;
    if (selection.state === "transforming") {
      noteAction("warp");
      selection.beginWarp(rows, cols);
    } else if (selection.state === "warping") {
      // W / M / Distort / Mesh while warping: finer carries the bends over, coarser would average
      // them away (a 5×5 bent mesh went to 2×2 on W), so it is refused once a point has moved —
      // the same rule as the mesh stepper's −.
      if (rows < selection.warpRows && !selection.warpUntouched)
        return flashStatus(
          `${rows === 2 ? "Distort" : "Mesh"} — only before you bend it: fewer points would lose the bends`,
        );
      selection.densifyWarp(rows, cols);
    }
  }

  /**
   * W / M: the Distort / Mesh buttons of the Select row, through the same checks — so with
   * no marquee they take the whole layer, and a group row, a locked or hidden layer say why. A float
   * lives on Select only (its Apply/Cancel are in their row; a tool switch applies it), so
   * from another tool they act only on a marquee, switching to Select first as Paste does. They
   * used to lift a float under the Brush, Fill or Outline, whose strokes then drew into the hole
   * (undo lost the art), and lifted from Background with a group row selected (2026-10-17 review).
   */
  function warpFromKey(n: number) {
    const { selection, layers } = ui;
    if (!selection || !layers) return;
    const tool = app.currentTool;
    if (tool !== "select") {
      if (ui.hasRefHandles()) return enterWarp(n, n); // says a reference doesn't warp
      if (selection.state !== "selected") return;
      const why = paintBlock(layers.active) || (layers.active.ref ? ui.refPaintRefused : "");
      if (why) return flashStatus(why);
      ui.selectTool();
    }
    enterWarp(n, n);
  }

  function pointer(p: { x: number; y: number }, press: boolean, done: boolean) {
    const { selection, layers } = ui;
    const layer = layers.active;
    if (press) {
      const handle = selection.hitTest(p.x, p.y);
      if (layer.ref) {
        // A reference without handles (loading, locked or hidden) can't be selected from.
        flashStatus(refHandlesBlock(layer) || ui.refPaintRefused);
        return;
      } else if (selection.state === "selected" && handle === "move") {
        if (lift()) {
          selectionMode = "drag";
          selection.startDrag("move", p.x, p.y);
        }
      } else if ((selection.state === "transforming" || selection.state === "warping") && handle) {
        selectionMode = "drag";
        selection.startDrag(handle, p.x, p.y);
      } else {
        // Outside any selection (or idle) → start a new one.
        if (selection.hasFloating) selection.commit();
        else if (selection.active) selection.cancel();
        selectionMode = "create";
        // From the tool's shape, not a stored mode: a reference's handles (pasteFloat) set it to
        // rect, and a reload restored the Lasso tool without it — lasso drags made rectangles.
        selection.mode = app.selectShape;
        selection.startCreate(p.x, p.y);
      }
      return;
    }
    // The pointerup sample is not a move event; skipping it left the handle or marquee edge
    // where the last move landed, short of the Pencil.
    if (selectionMode === "create") selection.updateCreate(p.x, p.y);
    else if (selectionMode === "drag") selection.updateDrag(p.x, p.y);
    if (!done) return;
    if (selectionMode === "create") selection.endCreate();
    // A drag of a lifted selection drew from the drag's copies (`compositeLive`): end it in an
    // ordinary redraw, which lets them go (up to three document-sized canvases, kept until
    // some other redraw otherwise — 2026-11-11 review).
    const floatDrag = selectionMode === "drag" && selection.hasFloating;
    selection.endDrag();
    selectionMode = null;
    if (floatDrag) scheduleComposite();
  }

  function onLayerChange() {
    const { selection, layers } = ui;
    const floatLayer = pending?.layer;
    if (!selection?.hasFloating || !floatLayer || layers.activeId === floatLayer.id) return;
    if (!layers.findLayer(floatLayer.id)) return selection.cancel();
    // Said out loud, so the switch doesn't apply it silently (undo takes it back).
    const name = floatLayer.name;
    if (ui.selecting()) endGesture(); // a drag on the float ends with it
    selection.commit();
    flashStatus(`Applied the transform to ${name} — undo to take it back`);
  }
  function beforeShut(id: number) {
    const { selection, layers } = ui;
    const floatLayer = pending?.layer;
    // A float lifted from a layer being locked or hidden is applied first, with a word: it
    // was applied into the locked or hidden layer later (an edit the lock should refuse).
    if (!selection?.hasFloating || !floatLayer) return;
    if (!isWithin(layers.tree, floatLayer.id, id)) return;
    const name = floatLayer.name;
    endGesture();
    resolveFloat(true);
    flashStatus(`Applied the transform to ${name} first — undo to take it back`);
  }
  /** Mirror the selection. A plain selection is lifted first (same as Free transform), so the flip
   *  shows as a float with handles; lift + commit stay one undo step. */
  function flipSelection(axis: "h" | "v") {
    const { selection, layers } = ui;
    if (!selection) return;
    endGesture();
    if (layers.activeRef) {
      if (!ui.hasRefHandles()) return enterFreeTransform(); // says why there are no handles
      selection.flip(axis);
      storeRefPlacement();
      return;
    }
    if (!selectLayerContent()) return;
    if (selection.state === "selected") enterFreeTransform();
    selection.flip(axis);
    // An ordinary redraw, not the float's own (`compositeLive`): nothing follows a flip to let go
    // of a drag's copies — up to three document-sized canvases stayed allocated.
    scheduleComposite();
  }

  /** Row 2's − / +: a mesh one point finer or coarser a side (coarser only while unbent). */
  function stepMesh(dir: 1 | -1) {
    const { selection } = ui;
    if (
      !selection ||
      selection.state !== "warping" ||
      (selection.warpRows === 2 && selection.warpCols === 2)
    )
      return;
    const why = meshStepBlock(selection.warpRows, dir, selection.warpUntouched);
    if (why) return flashStatus(`Mesh — ${why}`);
    const n = selection.warpRows + dir;
    endGesture(); // a point held by the pen ends where it got to (as W/M do)
    selection.densifyWarp(n, n);
    scheduleComposite();
  }
  function selectAll() {
    const { selection } = ui;
    if (!selection) return;
    endGesture();
    if (selection.hasFloating) selection.commit(); // as starting a new marquee does
    selection.selectRect({ x: 0, y: 0, w: app.docWidth, h: app.docHeight });
  }

  function deselect() {
    const { selection } = ui;
    endGesture();
    if (selection?.state === "selected") selection.cancel();
  }

  function deleteBlock(layer: Layer) {
    return paintBlock(layer) || (layer.ref ? ui.refPaintRefused : "");
  }

  function deleteSelection() {
    const { selection, layers } = ui;
    endGesture();
    if (!selection || selection.state !== "selected" || !layers) return;
    ui.clearOutline();
    const layer = layers.active;
    const why = deleteBlock(layer);
    if (why) return flashStatus(why);
    const dpr = layers.pixelRatio;
    const before = layers.getSnapshot();
    selection.clearRegion(layer.ctx, dpr);
    selection.cancel(); // drop the marquee
    if (!pushPixelEdit(layers, layer, before)) return;
    layers.composite();
    bumpPixelVersion(layer.id);
  }

  /** Float `pixels` at `rect` on the active layer with transform handles; Enter/Esc resolves it. */
  function startPasteFloat(pixels: HTMLCanvasElement, rect: SelectionRect): boolean {
    const { selection, layers } = ui;
    if (!selection || !layers) return false;
    if (!canPaste()) return false;
    const why = paintBlock(layers.active);
    if (why) return (flashStatus(why), false);
    if (layers.active.ref) {
      flashStatus("This layer is a reference — pick a drawing layer to paste onto");
      return false;
    }
    // Leaving a float applies it (undoable; Cancel isn't). setTool only does that when the tool
    // CHANGES, so on Select the float was cancelled below and a transform was lost.
    // A press still down (a marquee being drawn on Select, where setTool below changes nothing)
    // finishes first: its later events would act on the float.
    endGesture();
    if (selection.hasFloating) selection.commit();
    ui.selectTool();
    if (selection.active) selection.cancel(); // a plain marquee
    pending = { layer: layers.active, before: layers.getSnapshot() };
    selection.pasteFloat(pixels, rect);
    noteAction("paste");
    return true;
  }

  /** Enter/Esc and ✓/✗: apply or cancel the selection. */
  function resolveFloat(apply: boolean) {
    const { selection } = ui;
    if (!selection) return;
    if (apply) selection.commit();
    else selection.cancel();
  }

  function drawApplied(layer: Layer, before: ImageData) {
    // Compositing a lasso over its own hole would fade the antialiased edge.
    if (ui.selection.liftUntouched) ui.layers.restoreTo(layer, before);
    else ui.selection.renderFloatingTo(layer.ctx);
  }

  function withFloatApplied<T>(fn: () => T): T {
    const { selection, layers } = ui;
    if (!pending || !selection.hasFloating) return fn();
    const { layer } = pending;
    const snap = layers.snapshotOf(layer);
    try {
      drawApplied(layer, pending.before);
      return fn();
    } finally {
      layers.restoreTo(layer, snap);
    }
  }

  function bind() {
    const { selection, layers } = ui;
    pending = null;
    selectionMode = null;
    // Detach before compositing. During onCommit, hasFloating is still true.
    selection.onCommit = () => {
      if (!pending) return;
      const { layer, before } = pending;
      // Keep Cancel available if rendering fails. A failed undo snapshot after drawing
      // needs a full rollback, otherwise a retry would draw the pixels twice.
      drawApplied(layer, before);
      try {
        if (!selection.liftUntouched) pushPixelEdit(layers, layer, before);
      } catch (error) {
        selection.cancel();
        throw error;
      }
      pending = null;
      layers.composite();
      bumpLayerVersion();
    };

    selection.onCancel = () => {
      if (!pending) return;
      const { layer, before } = pending;
      layers.restoreTo(layer, before);
      pending = null;
      layers.composite();
      bumpLayerVersion();
    };
    layers.floatPreview = () =>
      pending && selection.hasFloating
        ? { layerId: pending.layer.id, render: (c) => selection.renderFloatingTo(c) }
        : null;
  }
  return {
    bind,
    pointer,
    onLayerChange,
    beforeShut,
    withFloatApplied,
    resetForDocument() {
      // The old tree has already been replaced. Drop its snapshot without writing it back.
      pending = null;
      selectionMode = null;
      if (ui.selection.active) ui.selection.cancel();
    },
    floatingId: () => pending?.layer.id ?? null,
    selectAll,
    deselect,
    deleteBlock,
    deleteSelection,
    startPasteFloat,
    enterFreeTransform,
    enterWarp,
    warpFromKey,
    resolveFloat,
    flipSelection,
    stepMesh,
  };
}
