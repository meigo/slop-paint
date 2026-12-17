<script lang="ts">
  import Toolbar from "./lib/Toolbar.svelte";
  import { stepSize } from "./brush-size";
  import LayerPanel from "./lib/LayerPanel.svelte";
  import StatusBar from "./lib/StatusBar.svelte";
  import NewDocDialog from "./lib/NewDocDialog.svelte";
  import SettingsDialog from "./lib/SettingsDialog.svelte";
  import ResizeDocDialog from "./lib/ResizeDocDialog.svelte";
  import { interpolationSpacing, setupInput, type InputPoint } from "./input";
  import { clampPress, drawStroke, widthRange, type BrushSettings } from "./brush";
  import { deviceRect, pointsBox, strokePad, unionBox, type Box, type PxRect } from "./dirty-rect";
  import { pathSmoothRadius, REST_PX, STAMP_MIN_ROPE_PX, STILL_PX } from "./stroke-smoothing";
  import { settledIndex } from "./stroke-freeze";
  import type { PressureCurve } from "./pressure-curve";
  import { dragBlock } from "./lib/layer-drop";
  import { drawInkStroke } from "./ink-brush";
  import { drawDryStroke, rng } from "./dry-brush";
  import { drawWatercolorStroke } from "./watercolor-brush";
  import { drawCalligraphyStroke, nibSemiAxes } from "./calligraphy-brush";
  import { drawStampStrokeIncremental, resetStampState, rewindStamps } from "./stamp-brush";
  import {
    HOLD_PX,
    LOCK_PX,
    isStraight,
    linePoints,
    pressureProfile,
    snapEnd,
    withoutRest,
  } from "./straight-line";
  import { strokeSeed } from "./wobble";
  import type { BrushType } from "./brush-textures";
  import { drawBlendStrokeIncremental, resetBlendState } from "./blend-brush";
  import {
    LayerManager,
    adjacentRow,
    canvasBacked,
    isWithin,
    layersToMove,
    topSelection,
    type Layer,
    type RefPlacement,
    type RefSource,
    type StructSnapshot,
  } from "./layers";
  import {
    cornersFromMatrix,
    cornersFromRect,
    isParallelogram,
    matrixFromCorners,
    type Corners,
  } from "./ref-placement";
  import { decodeRefSource } from "./ref-image";
  import { buildTextSource } from "./text-ref";
  import {
    addFontFile,
    fontLibraryReady,
    fontSource,
    libraryFonts,
    removeLibraryFont,
  } from "./text-fonts";
  import {
    DEFAULT_TEXT_SPEC,
    fontKey,
    fontLabel,
    refitCorners,
    refitToLayout,
    textLayerName,
    type TextSpec,
  } from "./text-layout";
  import TextDialog from "./lib/TextDialog.svelte";
  import { cropPixels } from "./history";
  import FilterDialog from "./lib/FilterDialog.svelte";
  import {
    FILTER_DEFAULTS,
    FILTER_TITLES,
    applyFilter,
    AREA_FILTERS,
    filterMaxReach,
    filterReach,
    filterRect,
    filterShared,
    lumaHistogram,
    sameRect,
    releaseFilterBuffers,
    type FilterKind,
    type FilterSpec,
  } from "./filters";
  import type { Lens } from "./spherize";
  import { refFocusChange } from "./ref-tool";
  import {
    enclosedFillRegion,
    fillRegionBehind,
    floodFill,
    hexToRgba,
    MAX_SOFT_EDGE,
    rgbToHex,
  } from "./fill";
  import { clampGap } from "./fill-holes";
  import {
    alphaBounds,
    stripBounds,
    bleedColor,
    buildNoisePlanes,
    localDepth,
    outlineMask,
    signedDistanceField,
    OUTLINE_MARGIN,
    type OutlineNoisePlanes,
  } from "./outline";
  import { clampPanelWidth, panelBesideToolOptions } from "./panel-layout";
  import { isTextEntry } from "./lib/text-entry";
  import { nameFromFile, sanitizeFilename } from "./filename";
  import { Selection, type SelectionRect } from "./selection";
  import { MESH_MIN, meshStepBlock } from "./mesh-size";
  import {
    matchesCopy,
    imageUrlFromClipboard,
    placeExternalImage,
    placeInternalPaste,
    referenceLayerName,
    REFERENCE_OPACITY,
  } from "./paste";
  import { Viewport, rotationDegrees, wheelPx, wheelZoomFactor } from "./viewport";
  import { setupTouchGestures } from "./touch-gestures";
  import {
    exportPsd,
    savePsd,
    loadPsd,
    preparePsd,
    prepareImageDocument,
    isPsdBuffer,
    psdBuffer,
  } from "./export-psd";
  import {
    keepLatestAutosave,
    LATEST_KEY,
    listAutosaves,
    loadAutosave,
    saveAutosave,
    setLatestAside,
    type AutosaveEntry,
  } from "./persist/autosave";
  import {
    probeSize,
    carryPendingLayer,
    formatBytes,
    IPAD_MEMORY_WARN_BYTES,
    layerMemoryBytes,
    looksBlanked,
  } from "./persist/autosave-plan";
  import { layerPixelRatio, MAX_DOC_PX } from "./resize";
  import {
    history,
    pushLayersEdit,
    pushPixelEdit,
    pushRefEdit,
    pushRegionsEdit,
    pushStrokeEdit,
    setOnHistoryApplied,
    shiftLoss,
    StrokeBackup,
    structuralEdit,
  } from "./undo";
  import { touchAllThumbs } from "./lib/thumb-stamp";
  import {
    canShareFile,
    isAppleTouch,
    isStandalone,
    saveToFilesAvailable,
    shareFile,
  } from "./share";
  import {
    fileAccessAvailable,
    isAbort,
    pickOpenFile,
    pickSaveFile,
    writeFile,
  } from "./file-access";
  import { downloadBlob } from "./download";
  import ShareReadyDialog from "./lib/ShareReadyDialog.svelte";
  import RestoreDialog from "./lib/RestoreDialog.svelte";
  import { untrack } from "svelte";
  import {
    app,
    pressureCurves,
    activePressureCurve,
    isStrokeTool,
    bumpLayerVersion as bumpRows,
    bumpPixelVersion,
    bumpSelectionVersion,
    flashStatus,
    clearSticky,
    type SelectShape,
    type Tool,
    type BrushKind,
  } from "./appState.svelte.js";
  import {
    allSlots,
    parseSlot,
    parseTypes,
    readSlot,
    resetTypeColours,
    seedTypes,
    slotFor,
    swapSlots,
    switchType,
    typesForSave,
    writeSlot,
    type PaintType,
    type SlotName,
    type StrokeSlot,
    type TypeStore,
  } from "./tool-settings";

  // --- Canvas refs ---
  let canvasContainerEl: HTMLDivElement;
  let canvasEl: HTMLCanvasElement;
  let selectionOverlayEl: HTMLCanvasElement;
  let canvasClipEl = $state() as HTMLDivElement;
  let workspaceEl: HTMLDivElement;
  let viewportW = $state(window.innerWidth);
  // Toolbar row 1 always spans the full width. The layer panel starts right under it, beside the
  // tool-options row, when that row still fits next to it (desktop); otherwise it starts below the
  // options row too (iPad). Re-evaluated as the window turns or the panel is dragged wider.
  const panelBeside = $derived(panelBesideToolOptions(viewportW, app.layerPanelWidth));
  let fileInputEl: HTMLInputElement;
  let imageInputEl: HTMLInputElement;

  // --- Core objects (imperative, not $state) ---
  let viewport = $state.raw() as Viewport;
  let layers = $state.raw() as LayerManager;
  let selection = $state.raw() as Selection;

  // --- Expose layers for child components ---
  let layersReady = $state(false);
  let showNewDocDialog = $state(false);
  let showSettingsDialog = $state(false);
  let showResizeDialog = $state(false);

  /** Rebuild the layer rows AND redraw every thumbnail from its layer at that rebuild: for
   *  anything here that may have changed pixels. `bumpRows` alone — the panel's own bumps, and the
   *  tree's (`LayerManager.onChange`) — reuses the kept thumbnails (`lib/thumb-stamp.ts`). */
  function bumpLayerVersion() {
    touchAllThumbs();
    bumpRows();
  }

  // --- Batched composite: coalesce multiple composite calls per frame ---
  let compositeScheduled = false;
  /** What the next batched composite redraws: the union of the boxes asked for, or all of it once
   *  any caller asked without one. */
  let compositeBox: Box | null = null;
  let compositeAll = false;
  /** Every ask this frame came from a lifted selection's handles: only the float changed, so the
   *  rest is drawn from a drag's copies (`compositeLive`). */
  let compositeFloatOnly = true;
  function scheduleComposite(box?: Box | null, fromFloat = false) {
    if (box) compositeBox = unionBox(compositeBox, box);
    else compositeAll = true;
    if (!fromFloat) compositeFloatOnly = false;
    if (compositeScheduled) return;
    compositeScheduled = true;
    requestAnimationFrame(() => {
      const part = compositeAll ? null : compositeBox;
      const floatOnly = compositeFloatOnly;
      compositeScheduled = false;
      compositeAll = false;
      compositeBox = null;
      compositeFloatOnly = true;
      if (!layers) return;
      const float = floatOnly ? layers.floatPreview?.() : null;
      if (float) {
        const id = new Set([float.layerId]);
        if (layers.compositeLive(id, id)) return; // its layer's pixels stay put under the float
      }
      layers.composite(part);
    });
  }

  // --- Selection state ---
  let preSelectionSnapshot: ImageData | null = null;
  /** The layer a float was lifted from (or pasted onto): Apply draws back onto IT and Cancel
   *  restores IT, whichever layer is active by then (see the effect that applies it on a switch). */
  let floatLayer: Layer | null = null;
  let selectionMode: "create" | "drag" | null = null;

  // --- Drawing state ---
  /** The open stroke's "before" pixels, tile by tile as it reaches them (see `StrokeBackup`). */
  let strokeBackup: StrokeBackup | null = null;
  // Fast canvas backup for smooth brush (GPU-accelerated drawImage vs slow putImageData)
  let preStrokeCanvas: HTMLCanvasElement | null = null;
  /** The copy is let go this long after a full-redraw stroke ends (2026-11-13): a layer-sized
   *  canvas outside the layer-memory figure, it was kept for the session. Not at the stroke's end:
   *  the next stroke of a run would allocate it again at its press (not measured; the idle wait
   *  costs nothing while drawing). */
  const PRE_STROKE_IDLE_MS = 5000;
  let preStrokeIdle: ReturnType<typeof setTimeout> | undefined;
  function releasePreStroke() {
    clearTimeout(preStrokeIdle);
    if (preStrokeCanvas) preStrokeCanvas.width = 0; // WebKit holds its pixels until collected
    preStrokeCanvas = null;
  }
  // Batched smooth brush rendering — only redraw once per frame, from the LATEST points.
  // Null once the stroke ends, so a frame still pending at pen-up can't redraw the unfinished stroke.
  let smoothPendingPoints: InputPoint[] | null = null;
  /** What a brush/eraser stroke draws with, fixed at its press. */
  type StrokeSetup = {
    /** The layer it started on. The stroke stays on it to the end: the active layer can change
     *  under an open stroke (↑/↓, a finger on the layer panel), and re-reading it drew the first
     *  layer's pre-stroke copy over the new one, with the wrong undo `before`. */
    layer: Layer;
    /** The brush type and settings, so a finger on the brush-type menu, a size preset, the swatch
     *  or [ / ] can't change the stroke under way: a stamp tip turned Smooth restored another
     *  stroke's pre-stroke copy, and Watercolour re-drew only near the pen (a seam). */
    kind: BrushKind;
    settings: BrushSettings;
    sizeRange: number;
  };
  /**
   * The canvas gesture of the press in progress (one pen or mouse contact), decided at the PRESS —
   * which tool it belongs to and, for a stroke, its setup — and null between presses. Every later
   * event of the press goes to it, whatever the tool, the active layer or a reference's handles are
   * by then: re-reading them mid-press sent the rest of a refused press, a Select or Move drag or a
   * reference drag to the brush without its pre-stroke copy, which wiped the layer with no undo step
   * (2026-10-17 review). `endGesture` finishes it early (a tool switch); the rest of the press is
   * then ignored. "none": a refused press, or Outline's (it only starts a preview).
   */
  type Gesture = {
    kind: "brush" | "fill" | "select" | "move" | "ref" | "eyedropper" | "none";
    points: InputPoint[];
    curve: PressureCurve;
    stroke: StrokeSetup | null;
    /** `curvedFrom`'s points through `curve`, so far (`curvedPoints`). */
    curved: InputPoint[];
    curvedFrom: InputPoint[] | null;
    line: LineState | null;
  };
  /** A stroke drawn as a straight line (see `straight-line.ts`), from its first point to the pen. */
  type LineState = {
    /** The pressure spread along it; null: whatever the press has had so far (Shift + drag). */
    profile: number[] | null;
    /** Where the stroke was held: the end stays there until the pen leaves it. Null once it has. */
    heldAt: { x: number; y: number } | null;
    /** The pixels from before the freehand stroke the line replaces (its own undo step). */
    under?: StrokeBackup;
  };
  let gesture: Gesture | null = null;

  /** Null when the copy didn't get its memory (an iPad refuses a canvas over its limit without
   *  an error, `canvasBacked`): the stroke must not start — each frame restores the stroke's box
   *  from the copy, and an empty one erased the art under it. Checked when the canvas is made. */
  function saveLayerToCanvas(layer: {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
  }): HTMLCanvasElement | null {
    clearTimeout(preStrokeIdle);
    if (
      !preStrokeCanvas ||
      preStrokeCanvas.width !== layer.canvas.width ||
      preStrokeCanvas.height !== layer.canvas.height
    ) {
      releasePreStroke();
      const made = document.createElement("canvas");
      made.width = layer.canvas.width;
      made.height = layer.canvas.height;
      if (!canvasBacked(made)) {
        made.width = 0;
        return null;
      }
      preStrokeCanvas = made;
    }
    const ctx = preStrokeCanvas.getContext("2d")!;
    ctx.clearRect(0, 0, preStrokeCanvas.width, preStrokeCanvas.height);
    ctx.drawImage(layer.canvas, 0, 0);
    return preStrokeCanvas;
  }

  /**
   * Freezing a long stroke (2026-10-01). Ink and Calligraphy redraw the whole stroke every frame
   * (a piecewise draw would composite edge pixels many times and harden them), so a frame cost
   * more the longer the stroke: at ~20 s of Pencil (4800 points) 14–16 ms on a Mac, laggy on
   * iPad. For an OPAQUE stroke the settled part — far enough behind the pen that new points can no
   * longer change it — is now baked into `preStrokeCanvas` every `FREEZE_STEP` points, so each
   * frame's restore brings it back and only the rest is redrawn. The engines draw a RANGE of the
   * stroke from geometry worked out over the whole of it, so the baked part is the same pixels;
   * each draw starts `FREEZE_OVERLAP` points early, so the cut lies inside paint and can't show as
   * a seam (opaque paint drawn twice looks the same). Translucent strokes keep the full redraw:
   * drawn twice, the overlap would darken.
   */
  let frozenTo = 0;
  const FREEZE_STEP = 300;
  const FREEZE_OVERLAP = 8;

  /** Put the pre-stroke copy back — the whole layer, or only `rect` (canvas px): a frame's redraw
   *  touches only the stroke's box, and copying the whole layer back every frame is what made a
   *  large document slow to draw on (2026-11-04). */
  function restoreLayerFromCanvas(
    layer: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D },
    rect: PxRect | null = null,
  ) {
    if (!preStrokeCanvas) return;
    layer.ctx.save();
    layer.ctx.resetTransform();
    if (rect) {
      const { x, y, w, h } = rect;
      layer.ctx.clearRect(x, y, w, h);
      layer.ctx.drawImage(preStrokeCanvas, x, y, w, h, x, y, w, h);
    } else {
      layer.ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
      layer.ctx.drawImage(preStrokeCanvas, 0, 0);
    }
    layer.ctx.restore();
  }

  /** The points' part of the layer at the last frame of a full-redraw stroke (document units; see
   *  `redrawFrame`); null between strokes. */
  let strokeBox: Box | null = null;
  /** How many points the stamp/Blend stroke had at its last draw: the next draw's screen box
   *  starts one before (a stamp can land anywhere along the segment from there). */
  let stampDrawnTo = 0;
  /** The parts of the layer (canvas px) a straight line of stamps covered at its last draw. */
  let lineRects: PxRect[] = [];
  /** Everything the open stroke has touched (document units): the undo step compares only there. */
  let strokeArea: Box | null = null;

  /** The screen at a stroke's end: only the stroke's area (a whole redraw copied the whole changed
   *  layer, 40–70 ms on a 4000×6000 document in WebKit) — unless other tinted layers were drawn
   *  from the stroke's cache, when the whole screen is redrawn with fresh tints (a change to one
   *  of them mid-stroke shows now, as `setLiveLayer` promises). */
  function endStrokeComposite() {
    if (!layers) return;
    if (layers.tintsCached || !strokeArea) {
      layers.setLiveLayer(null);
      layers.composite();
    } else {
      layers.composite(strokeArea); // a part: each layer's part is read, tinted or not
      layers.setLiveLayer(null);
    }
  }

  /** `strokeArea` in the layer's canvas px, for the thumbnail's redraw. */
  function strokeAreaPx(layer: Layer): PxRect | null {
    if (!strokeArea || !layers) return null;
    const { width: w, height: h } = layer.canvas;
    return deviceRect(strokeArea, w / layers.docWidth, w, h) ?? { x: 0, y: 0, w: 0, h: 0 };
  }

  // --- Brush cursor ---
  let brushCursorEl: HTMLDivElement;
  let brushDotEl: HTMLDivElement;
  let brushCursorVisible = false;
  let isDrawing = false;

  /** The brush outline under the pointer, as slop-animator's BrushCursor: the nominal stroke width
   *  (the size slider; light pressure draws thinner and full pressure wider, by Press), drawn as the
   *  actual nib for Calligraphy — flattened, and turned by the nib angle plus the view's own
   *  rotation — dashed for the eraser, with a dot on the exact point. Shown anywhere in the canvas
   *  area (a stroke can start off the page); hidden where no stroke can land (locked/hidden layer). */
  function updateBrushCursor(screenX: number, screenY: number) {
    if (!brushCursorEl || !brushDotEl || !canvasClipEl || !viewport || !layers) return;
    const isBrushTool = isStrokeTool(app.currentTool);
    if (!isBrushTool || spaceHeld || viewport.panning || isDrawing) return hideBrushCursor();
    const layer = layers.active;
    if (refTransform) {
      hideBrushCursor(); // a drag moves the reference: handleCursorMove shows the handle cursors
      return;
    }
    if (paintBlock(layer) || layer.ref) {
      hideBrushCursor();
      canvasClipEl.style.cursor = "not-allowed";
      return;
    }
    const rect = canvasClipEl.getBoundingClientRect();
    const x = screenX - rect.left;
    const y = screenY - rect.top;
    const diameter = app.brushSettings.size * viewport.zoom;
    let height = diameter;
    let turn = 0;
    if (app.brushType === "calligraphy") {
      height = nibSemiAxes(diameter / 2, app.brushSettings.nibFlatness ?? 0).b * 2;
      turn = (app.brushSettings.nibAngle ?? 0) + (viewport.rotation * 180) / Math.PI;
    }
    const at = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    brushCursorEl.style.width = diameter + "px";
    brushCursorEl.style.height = height + "px";
    brushCursorEl.style.transform = `${at} rotate(${turn}deg)`;
    brushCursorEl.style.borderStyle = app.currentTool === "eraser" ? "dashed" : "solid";
    brushDotEl.style.transform = at;
    brushCursorEl.style.display = "block";
    brushDotEl.style.display = "block";
    canvasClipEl.style.cursor = "none";
    brushCursorVisible = true;
  }

  function hideBrushCursor() {
    if (brushCursorEl && brushCursorVisible) {
      brushCursorEl.style.display = "none";
      brushDotEl.style.display = "none";
      brushCursorVisible = false;
    }
  }

  // --- Where pixels may land ---
  const GROUP_SELECTED = "A group is selected — pick a layer to draw on";

  /** Why a pixel edit can't land on `layer` (the active one), or "": a group row selected (the
   *  active layer then falls back to the bottom one — strokes landed on Background), a lock, or
   *  the layer out of sight (a hidden layer or group: edits you can't see, with undo steps). */
  function paintBlock(layer: Layer): string {
    if (!layers) return "";
    if (layers.activeIsGroup) return GROUP_SELECTED;
    if (layers.isLocked(layer)) return "Layer is locked";
    if (layers.isHidden(layer)) return "Layer is hidden";
    return "";
  }

  // --- Layer resolution ---
  /** Pixels per document unit the layers (and the display canvas) are kept at: the screen's
   *  density (a whole ratio) with Sharp layers on, else 1. Saves and exports are document pixels either way, so
   *  the extra is only on screen — and 4× the memory at 2×. The selection overlay stays at the
   *  screen's density regardless (crisp handles). */
  function docDpr(): number {
    // The ratio the layers ARE at: it changes only with setPixelRatio (startup, the toggle), never
    // with the window's density — browser zoom or another monitor changed the ratio under 2×
    // canvases, and fills, lifts and new layers landed at the wrong scale.
    return layers ? layers.pixelRatio : wantedDpr();
  }

  /** The ratio Sharp layers asks for on this screen: a whole one (`layerPixelRatio`). */
  function wantedDpr(): number {
    return app.hiResLayers ? layerPixelRatio(window.devicePixelRatio || 1) : 1;
  }

  /** Edit ▸ Settings ▸ Sharp layers: resample the open document to the new resolution. */
  function setLayerResolution(hi: boolean) {
    if (!layers || hi === app.hiResLayers) return;
    app.hiResLayers = hi;
    // A 1× screen: same resolution, keep undo — the setting is still saved (it wasn't: the toggle
    // came back as it was after a reload).
    if (wantedDpr() === layers.pixelRatio) return debouncedSave();
    if (!confirmResize(app.docWidth, app.docHeight, wantedDpr())) {
      app.hiResLayers = !hi;
      return;
    }
    endGesture(); // a press still down finishes at the old resolution (see newDocument)
    if (selection?.hasFloating) resolveFloat(true); // a float is at the old resolution
    if (outlineActive()) cancelOutline();
    try {
      layers.setPixelRatio(wantedDpr());
    } catch {
      app.hiResLayers = !hi;
      return flashStatus(
        "Couldn’t change resolution — the original layers are intact. Try a smaller document.",
        10000,
      );
    }
    history.clear(); // snapshots are the old resolution
    resizeCanvas();
    layers.composite();
    bumpLayerVersion();
    markResampled(); // resampling can drop a faint layer's last pixels: a new baseline
    debouncedSave();
    flashStatus(
      hi
        ? "Layers are at screen resolution now — undo history cleared"
        : "Layers are at document pixels now — undo history cleared",
      6000,
    );
  }

  // --- Eyedropper ---
  let eyedropperSwatchEl: HTMLDivElement;

  /** Colour of the composited document at canvas coords, or null off-canvas / on transparency. */
  function sampleColor(x: number, y: number): string | null {
    const dpr = docDpr();
    const px = Math.floor(x * dpr);
    const py = Math.floor(y * dpr);
    if (px < 0 || py < 0 || px >= canvasEl.width || py >= canvasEl.height) return null;
    const [r, g, b, a] = canvasEl.getContext("2d")!.getImageData(px, py, 1, 1).data;
    return a === 0 ? null : rgbToHex(r, g, b);
  }

  function showEyedropperSwatch(x: number, y: number, color: string | null) {
    if (!color) {
      eyedropperSwatchEl.style.display = "none";
      return;
    }
    const s = viewport.canvasToScreen(x, y);
    const rect = canvasClipEl.getBoundingClientRect();
    // Above-left of the point so a finger or Pencil tip doesn't cover it
    eyedropperSwatchEl.style.left = s.x - rect.left - 48 + "px";
    eyedropperSwatchEl.style.top = s.y - rect.top - 48 + "px";
    eyedropperSwatchEl.style.background = color;
    eyedropperSwatchEl.style.display = "block";
  }

  // --- Panning state ---
  let spaceHeld = false;

  // --- Temporary eraser ---
  let toolBeforeEraser: Tool | null = null;
  /** The tool the one-finger double-tap came from, to go back to (as slop-animator). */
  let toolBeforeEraserToggle: Tool | null = null;
  let toolBeforeEyedropper: Tool = "brush";
  let toolBeforeOutline: Tool = "brush";

  // --- Per-tool stroke settings ---
  // The active tool's values live in `app` (the toolbar binds there); this holds the other tools'.
  const strokeSlots: Record<SlotName, StrokeSlot> = {
    brush: readSlot(app),
    eraser: { ...readSlot(app), size: 8 },
    // Its type is never read (a Blend tool stroke is always Blend); "blend" keeps the menus honest.
    blend: { ...readSlot(app), brushType: "blend", size: 20, smoothing: 0 },
  };
  /** Each brush type's own size, opacity, smoothing, Stream, Press, curve and colour (`switchType`).
   *  The current type's entry is stale while it is in use: its values live in `app` / the slot. */
  let brushTypes: TypeStore = seedTypes(
    readSlot(app),
    pressureCurves.brush,
    app.brushSettings.color,
  );

  /** The type menu. For the brush it brings in that type's own settings; the eraser has one set. */
  function setBrushType(type: PaintType) {
    if (slotFor(app.currentTool) !== "brush") {
      app.brushType = type;
    } else {
      switchType(app, pressureCurves.brush, brushTypes, type, app.colourPerType);
      pressureCurves.brush.buildLUT();
    }
    debouncedSave();
  }

  /** Settings ▸ Each brush type keeps its own colour. */
  function setColourPerType(on: boolean) {
    if (on) resetTypeColours(brushTypes, app.brushSettings.color);
    app.colourPerType = on;
    debouncedSave();
  }

  // --- Settings persistence ---
  const STORAGE_KEY = "drawingAppSettings";

  interface SavedSettings {
    tool: string;
    brushType: string;
    size: number;
    opacity: number;
    smoothing: number;
    color: string;
    sizeRange: number;
    streamline?: number;
    curveCp1: { x: number; y: number };
    curveCp2: { x: number; y: number };
    /** Absent in settings saved before the eraser got its own curve: it falls back to the brush's. */
    eraserCurveCp1?: { x: number; y: number };
    eraserCurveCp2?: { x: number; y: number };
    taper?: boolean;
    sharpCorners?: boolean;
    drawBehind?: boolean;
    fillExpand?: number;
    fillSoftEdge?: number;
    keepProportions?: boolean;
    selectShape?: SelectShape;
    spineTools?: boolean;
    colourPerType?: boolean;
    holdLine?: boolean;
    hiResLayers?: boolean;
    fillEnclosedGap?: number;
    fillColor?: string;
    projectName?: string;
    fillOpacity?: number;
    layerPanelWidth?: number;
    nibAngle?: number;
    nibFlatness?: number;
    dwellPool?: number;
    dryness?: number;
    dryTaper?: number;
    washEdge?: number;
    washGrain?: number;
    washWobble?: number;
    washMultiply?: boolean;
    smoothWobble?: number;
    nibWobble?: number;
    pencilGrade?: string;
    charcoalTexture?: string;
    blendSmear?: number;
    blendTip?: string;
    /** Each brush type's own settings (2026-11-23); absent before: every type gets the brush's. */
    brushTypes?: TypeStore;
    /** Eraser's own stroke settings; the top-level size/opacity/... fields are the brush's. */
    eraser?: StrokeSlot;
    /** Blend's own (a tool since 2026-10-24) and its curve; absent before, see `loadSettings`. */
    blend?: StrokeSlot;
    blendCurveCp1?: { x: number; y: number };
    blendCurveCp2?: { x: number; y: number };
  }

  function saveSettings() {
    const slots = allSlots(app, strokeSlots, app.currentTool);
    const data: SavedSettings = {
      // The eyedropper and Outline are transient; reopen on the tool they will return to.
      tool:
        app.currentTool === "eyedropper"
          ? toolBeforeEyedropper
          : app.currentTool === "outline"
            ? toolBeforeOutline
            : app.currentTool,
      brushType: slots.brush.brushType,
      size: slots.brush.size,
      opacity: slots.brush.opacity,
      smoothing: slots.brush.smoothing,
      color: app.brushSettings.color,
      fillColor: app.fillColor,
      projectName: app.projectName,
      fillOpacity: app.fillOpacity,
      sizeRange: slots.brush.sizeRange,
      streamline: slots.brush.streamline,
      brushTypes: typesForSave(
        brushTypes,
        slots.brush,
        pressureCurves.brush,
        app.brushSettings.color,
      ),
      eraser: slots.eraser,
      blend: slots.blend,
      blendCurveCp1: { ...pressureCurves.blend.cp1 },
      blendCurveCp2: { ...pressureCurves.blend.cp2 },
      curveCp1: { ...pressureCurves.brush.cp1 },
      curveCp2: { ...pressureCurves.brush.cp2 },
      eraserCurveCp1: { ...pressureCurves.eraser.cp1 },
      eraserCurveCp2: { ...pressureCurves.eraser.cp2 },
      taper: app.brushSettings.taper,
      sharpCorners: app.brushSettings.sharpCorners,
      drawBehind: app.brushSettings.drawBehind,
      fillExpand: app.fillSettings.expand,
      fillSoftEdge: app.fillSettings.softEdge,
      keepProportions: app.keepProportions,
      selectShape: app.selectShape,
      spineTools: app.spineTools,
      colourPerType: app.colourPerType,
      holdLine: app.holdLine,
      hiResLayers: app.hiResLayers,
      fillEnclosedGap: app.fillEnclosedGap,
      layerPanelWidth: app.layerPanelWidth,
      nibAngle: app.brushSettings.nibAngle,
      nibFlatness: app.brushSettings.nibFlatness,
      dwellPool: app.brushSettings.dwellPool,
      dryness: app.brushSettings.dryness,
      dryTaper: app.brushSettings.dryTaper,
      washEdge: app.brushSettings.washEdge,
      washGrain: app.brushSettings.washGrain,
      washWobble: app.brushSettings.washWobble,
      washMultiply: app.brushSettings.washMultiply,
      smoothWobble: app.brushSettings.smoothWobble,
      nibWobble: app.brushSettings.nibWobble,
      pencilGrade: app.brushSettings.pencilGrade,
      charcoalTexture: app.brushSettings.charcoalTexture,
      blendSmear: app.brushSettings.blendSmear,
      blendTip: app.brushSettings.blendTip,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      /* quota exceeded */
    }
  }

  let saveTimer: ReturnType<typeof setTimeout>;
  function debouncedSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveSettings, 300);
  }

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data: SavedSettings = JSON.parse(raw);

      if (data.tool) app.currentTool = data.tool as Tool;
      if (
        data.selectShape === "rect" ||
        data.selectShape === "ellipse" ||
        data.selectShape === "lasso"
      )
        app.selectShape = data.selectShape;
      // Lasso was a tool of its own until 2026-11-24: it opens as Select with the Lasso shape.
      if ((data.tool as string) === "lasso") {
        app.currentTool = "select";
        app.selectShape = "lasso";
      }
      if (data.brushType) app.brushType = data.brushType as BrushKind;
      if (data.size != null) app.brushSettings.size = data.size;
      if (data.opacity != null) app.brushSettings.opacity = data.opacity;
      if (data.smoothing != null) app.brushSettings.smoothing = data.smoothing;
      if (data.color) app.brushSettings.color = data.color;
      // Fill got its own colour later: a save without one starts from the brush's, so nothing changes.
      app.fillColor = data.fillColor ?? data.color ?? app.fillColor;
      if (data.fillOpacity != null) app.fillOpacity = data.fillOpacity;
      if (data.projectName) app.projectName = data.projectName;
      if (data.sizeRange != null) app.sizeRange = clampPress(data.sizeRange);
      if (data.streamline != null) app.streamline = data.streamline;
      if (data.drawBehind != null) app.brushSettings.drawBehind = data.drawBehind;
      if (data.fillExpand != null) app.fillSettings.expand = data.fillExpand;
      if (typeof data.fillSoftEdge === "number")
        app.fillSettings.softEdge = Math.max(0, Math.min(MAX_SOFT_EDGE, data.fillSoftEdge));
      if (typeof data.keepProportions === "boolean") app.keepProportions = data.keepProportions;
      if (typeof data.spineTools === "boolean") app.spineTools = data.spineTools;
      if (typeof data.holdLine === "boolean") app.holdLine = data.holdLine;
      if (typeof data.colourPerType === "boolean") app.colourPerType = data.colourPerType;
      if (typeof data.hiResLayers === "boolean") app.hiResLayers = data.hiResLayers;
      if (data.fillEnclosedGap != null) app.fillEnclosedGap = clampGap(data.fillEnclosedGap);
      if (data.layerPanelWidth != null) {
        app.layerPanelWidth = clampPanelWidth(data.layerPanelWidth, window.innerWidth);
      }
      if (data.nibAngle != null) app.brushSettings.nibAngle = data.nibAngle;
      if (data.nibFlatness != null) app.brushSettings.nibFlatness = data.nibFlatness;
      if (data.dwellPool != null) app.brushSettings.dwellPool = data.dwellPool;
      if (data.dryness != null) app.brushSettings.dryness = data.dryness;
      if (data.dryTaper != null) app.brushSettings.dryTaper = data.dryTaper;
      if (data.washEdge != null) app.brushSettings.washEdge = data.washEdge;
      if (data.washGrain != null) app.brushSettings.washGrain = data.washGrain;
      if (data.washWobble != null) app.brushSettings.washWobble = data.washWobble;
      if (data.washMultiply != null) app.brushSettings.washMultiply = data.washMultiply;
      if (data.smoothWobble != null) app.brushSettings.smoothWobble = data.smoothWobble;
      if (data.nibWobble != null) app.brushSettings.nibWobble = data.nibWobble;
      if (data.pencilGrade != null) app.brushSettings.pencilGrade = data.pencilGrade;
      if (data.charcoalTexture != null) app.brushSettings.charcoalTexture = data.charcoalTexture;
      if (data.blendSmear != null) app.brushSettings.blendSmear = data.blendSmear;
      if (data.blendTip != null) app.brushSettings.blendTip = data.blendTip;
      if (data.curveCp1 && data.curveCp2) {
        pressureCurves.brush.cp1 = data.curveCp1;
        pressureCurves.brush.cp2 = data.curveCp2;
        pressureCurves.brush.buildLUT();
      }
      // Settings saved before the split carry one curve: give the eraser the brush's.
      const eCp1 = data.eraserCurveCp1 ?? data.curveCp1;
      const eCp2 = data.eraserCurveCp2 ?? data.curveCp2;
      if (eCp1 && eCp2) {
        pressureCurves.eraser.cp1 = eCp1;
        pressureCurves.eraser.cp2 = eCp2;
        pressureCurves.eraser.buildLUT();
      }
      if (typeof data.taper === "boolean") app.brushSettings.taper = data.taper;
      if (typeof data.sharpCorners === "boolean")
        app.brushSettings.sharpCorners = data.sharpCorners;
      // Blend was a brush type for a day (2026-10-23): a brush saved as Blend hands its values to
      // the Blend tool, which it opens on, and the brush goes back to Smooth.
      const wasBlendType = (app.brushType as string) === "blend";
      if (wasBlendType) app.brushType = "smooth";
      const bCp1 = data.blendCurveCp1 ?? data.curveCp1;
      const bCp2 = data.blendCurveCp2 ?? data.curveCp2;
      if (bCp1 && bCp2) {
        pressureCurves.blend.cp1 = bCp1;
        pressureCurves.blend.cp2 = bCp2;
        pressureCurves.blend.buildLUT();
      }
      strokeSlots.brush = readSlot(app);
      brushTypes = parseTypes(
        data.brushTypes,
        seedTypes(strokeSlots.brush, pressureCurves.brush, app.brushSettings.color),
      );
      strokeSlots.eraser = parseSlot(data.eraser, strokeSlots.eraser);
      strokeSlots.blend = {
        ...(data.blend
          ? parseSlot(data.blend, strokeSlots.blend)
          : wasBlendType
            ? strokeSlots.brush
            : strokeSlots.blend),
        brushType: "blend",
      };
      if (wasBlendType && app.currentTool === "brush") app.currentTool = "blend";
      if (app.currentTool === "eraser") writeSlot(app, strokeSlots.eraser);
      if (app.currentTool === "blend") writeSlot(app, strokeSlots.blend);
      app.brushSettings.isEraser = app.currentTool === "eraser";
    } catch {
      /* corrupted */
    }
  }

  // --- Undo / Redo ---
  function undo() {
    if (!layers) return;
    // Not under an open gesture: a stroke's pre-stroke copy still holds the step, so the release
    // would put the undone pixels back and lose the step for good (a two-finger tap while the Pencil
    // draws); a Move drag's release would write its press-time placement over the undo.
    if (gesture) return;
    // A live Outline preview looks like an edit already made, and undo is the artist taking it
    // back. Cancel it and stop there, or the undo would also take back the edit before it.
    if (outlineActive()) {
      cancelOutline();
      return;
    }
    if (selection?.hasFloating) {
      selection.cancel();
      return;
    }
    history.undo();
  }

  function redo() {
    if (!layers) return;
    if (gesture) return;
    if (outlineActive()) {
      cancelOutline();
      return;
    }
    if (selection?.hasFloating) {
      selection.cancel();
      return;
    }
    history.redo();
  }

  /**
   * Enter free transform mode (scale/rotate/skew handles). From 'selected',
   * lifts pixels into a floating canvas. No-op if already transforming/warping
   * or if there's nothing to transform.
   */
  /** Nothing selected: the transform actions take the whole active layer, as Photoshop's Ctrl+T —
   *  a marquee around its pixels, so the handles hug the art rather than the page. False (and says
   *  why) when there is nothing it could take. A reference is left to its own handles. */
  function selectLayerContent(): boolean {
    if (!selection || !layers) return false;
    if (selection.active) return true;
    const layer = layers.active;
    if (layers.activeIsGroup) return (flashStatus(GROUP_SELECTED), false);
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
    if (!selection || !layers) return;
    endGesture();
    // A reference shows its handles whenever it is active; say why when it can't.
    if (layers.activeRef) {
      const why = refHandlesBlock(layers.activeRef);
      if (why) flashStatus(why);
      return;
    }
    if (!selectLayerContent() || selection.state !== "selected") return;
    const layer = layers.active;
    const why = paintBlock(layer);
    if (why) return flashStatus(why);
    const dpr = docDpr();
    preSelectionSnapshot = layers.getSnapshot();
    floatLayer = layers.active;
    const lifted = selection.liftPixels(layer.ctx, dpr);
    if (!lifted) return;
    selection.beginTransform(lifted);
    layers.composite();
  }

  /**
   * Enter warp/mesh mode at the requested grid resolution.
   * - From 'selected', lifts pixels and goes straight to warping.
   * - From 'transforming', initializes the grid from the current matrix.
   * - From 'warping' at a different density, resamples (preserves edits via bilinear).
   */
  function enterWarp(rows: number, cols: number) {
    if (!selection || !layers) return;
    endGesture();
    if (refTransform || layers.activeRef) {
      return flashStatus("A reference moves, scales and rotates only — Bake it to warp it");
    }
    if (!selectLayerContent()) return;
    if (selection.state === "selected") {
      // A marquee kept from another layer: nothing to lift from a group row (the active layer then
      // falls back to Background), a locked or a hidden layer — as a drag inside it refuses.
      const layer = layers.active;
      const why = paintBlock(layer);
      if (why) return flashStatus(why);
      const dpr = docDpr();
      preSelectionSnapshot = layers.getSnapshot();
      floatLayer = layers.active;
      const lifted = selection.liftPixels(layer.ctx, dpr);
      if (!lifted) return;
      selection.beginTransform(lifted);
      layers.composite();
    }
    if (selection.state === "transforming") {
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
    if (!selection || !layers) return;
    const tool = app.currentTool;
    if (tool !== "select") {
      if (refTransform) return enterWarp(n, n); // says a reference doesn't warp
      if (selection.state !== "selected") return;
      const why = paintBlock(layers.active) || (layers.active.ref ? REF_PAINT_REFUSED : "");
      if (why) return flashStatus(why);
      setTool("select");
    }
    enterWarp(n, n);
  }

  function clearLayer() {
    if (!layers) return;
    const why = paintBlock(layers.active);
    if (why) return flashStatus(why);
    if (layers.active.ref) return flashStatus(REF_PAINT_REFUSED);
    if (outlineActive()) cancelOutline();
    // A lifted float is applied first, as Duplicate and Merge down do: its Apply/Cancel snapshot is
    // from before the clear, so Cancel brought the cleared art back with the Clear still on the
    // stack, and undoing both left the lifted region a hole (2026-10-17 review).
    endGesture();
    if (selection?.hasFloating) resolveFloat(true);
    const layer = layers.active;
    const before = layers.snapshotOf(layer);
    layer.ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
    if (!pushPixelEdit(layers, layer, before)) return flashStatus("The layer is already empty");
    layers.composite();
    bumpPixelVersion(layer.id);
  }

  /** Run `fn` (a save, an export, the blank-layers probe) on the document as it stands without
   *  pending edits: a lifted float drawn into its layer, as Apply would draw it, and a live Outline
   *  preview taken back out; then put the layer back. A lift leaves a hole in the layer until it is applied, and a save
   *  stored that hole: an autosave during a transform — every reference import starts as one —
   *  lost the lifted pixels if the tab closed before Enter. */
  function withPendingResolved<T>(fn: () => T): T {
    if (!layers) return fn();
    // A live Outline preview is written INTO its layer but isn't an edit until Apply: a save taken
    // meanwhile stored the hollowed layer, and Cancel (no layerVersion bump) never replaced it. So
    // saves see the layer as it was before the preview.
    if (outlineLayer && outlineBefore) {
      const layer = outlineLayer;
      const preview = layers.snapshotOf(layer);
      layer.ctx.putImageData(outlineBefore, 0, 0);
      try {
        return fn(); // (no float can be live: Outline and a float are on different tools)
      } finally {
        layer.ctx.putImageData(preview, 0, 0);
      }
    }
    if (!selection?.hasFloating) return fn();
    const layer = floatLayer ?? layers.active;
    const snap = layers.snapshotOf(layer);
    selection.renderFloatingTo(layer.ctx);
    try {
      return fn();
    } finally {
      layers.restoreTo(layer, snap);
    }
  }

  function saveImage() {
    if (!layers) return;
    const tmp = withPendingResolved(() => composeImage());
    const name = `${sanitizeFilename(app.projectName)}.png`;
    if (saveToFilesAvailable()) {
      // iPad: to the share sheet (Save to Files), as the PSD export — a download lands in
      // Downloads in the browser, and does nothing at all in the Home Screen app.
      tmp.toBlob((b) => {
        if (b) void sendToFiles(new File([b], name, { type: "image/png" }));
        else flashStatus("Couldn't export the PNG", 10000);
      }, "image/png");
      return;
    }
    const link = document.createElement("a");
    link.download = name;
    link.href = tmp.toDataURL("image/png");
    link.click();
  }

  /** The document flattened at document size, as the screen composites it. */
  function composeImage(): HTMLCanvasElement {
    const w = app.docWidth;
    const h = app.docHeight;
    const tmp = document.createElement("canvas");
    tmp.width = w;
    tmp.height = h;
    // The screen's own compositing (group visibility and opacity, blend modes), at document size.
    layers.drawTree(tmp.getContext("2d")!, w, h);
    return tmp;
  }

  function doExportPsd() {
    if (!layers) return;
    // "-export": the trimmed Spine PSD must not overwrite the project saved under the same name.
    const name = `${sanitizeFilename(app.projectName)}-export.psd`;
    if (saveToFilesAvailable()) {
      const buffer = withPendingResolved(() => psdBuffer(layers, true));
      void sendToFiles(new File([buffer], name, { type: "application/octet-stream" }));
      return;
    }
    withPendingResolved(() => exportPsd(layers, name));
  }

  // --- Save / Save as ---
  // Where the browser lets a page write to a file the user picks (Chrome and Edge on desktop), the
  // document keeps the file it was saved to or opened from: Save writes back to it, Save as picks
  // another. Elsewhere (Safari, iPad) Save downloads a copy, as it always did. The link is for the
  // session only — after a reload the first Save asks again.
  let docFile: FileSystemFileHandle | null = null;
  /** Counts the documents that took the place of another (New, Open, a restore). A save waits on a
   *  file dialog or a permission prompt before it encodes: with another document there by then,
   *  it wrote the new one over the old one's file, and Save as linked it to that file. */
  let docGeneration = 0;
  let replacing = $state(false);
  let startupDone: Promise<void> = Promise.resolve();
  let pendingSave: Promise<boolean> = Promise.resolve(true);
  let protectedSource: FileSystemFileHandle | null = null;
  let openRequest = 0;

  function beginOpen() {
    const request = ++openRequest;
    const doc = docGeneration;
    return () => request === openRequest && doc === docGeneration;
  }

  function doSavePsd() {
    if (!layers) return;
    // The Home Screen app can't download at all: Save goes to the share sheet there.
    if (saveToFilesAvailable() && isStandalone()) return void doSaveToFiles();
    if (!fileAccessAvailable()) {
      withPendingResolved(() => savePsd(layers, `${sanitizeFilename(app.projectName)}.psd`));
      return;
    }
    if (docFile) void writeDocTo(docFile);
    else void doSaveAs();
  }

  /** Ask for a file and save there; the document belongs to that file from now on, and takes its
   *  name. Without file access (Safari, iPad) it's a plain Save, a download. */
  async function doSaveAs() {
    if (!layers) return;
    if (!fileAccessAvailable()) return doSavePsd();
    const doc = docGeneration;
    let handle: FileSystemFileHandle | null;
    try {
      handle = await pickSaveFile(
        `${sanitizeFilename(app.projectName)}${protectedSource ? "-copy" : ""}.psd`,
      );
      if (handle && protectedSource && (await handle.isSameEntry(protectedSource))) {
        flashStatus(
          "Choose another file to preserve the original PSD’s unsupported features.",
          10000,
        );
        return;
      }
    } catch (e) {
      flashStatus(`Couldn't save — ${e instanceof Error ? e.message : String(e)}`, 10000);
      return;
    }
    if (!handle || !(await writeDocTo(handle, doc))) return;
    if (doc !== docGeneration) return; // replaced during the write: that file isn't this document's
    protectedSource = null;
    docFile = handle;
    app.projectName = nameFromFile(handle.name);
  }

  /** Write the project over `handle`; whether it was written (a dismissed prompt says nothing).
   *  `doc` is the document the save was asked for: replaced meanwhile, nothing is written. */
  async function writeDocTo(handle: FileSystemFileHandle, doc = docGeneration): Promise<boolean> {
    if (!layers) return false;
    try {
      await writeFile(handle, () => {
        if (doc !== docGeneration) throw new Error("another document was opened meanwhile");
        return withPendingResolved(() => psdBuffer(layers, false));
      });
      flashStatus(`Saved ${handle.name}`);
      return true;
    } catch (e) {
      if (!isAbort(e)) {
        console.error(`saving "${handle.name}" failed`, e);
        flashStatus(
          `Couldn't save ${handle.name} — ${e instanceof Error ? e.message : String(e)}`,
          10000,
        );
      }
      return false;
    }
  }

  // --- Save to Files (iPad/iPhone) ---
  // A web page can only put a file where the user chooses via the share sheet: Safari has no save
  // picker, and a download always lands in Downloads as a new copy.
  let shareFileReady = $state<File | null>(null);

  async function doSaveToFiles() {
    if (!layers) return;
    const name = `${sanitizeFilename(app.projectName)}.psd`;
    const file = new File([withPendingResolved(() => psdBuffer(layers, false))], name, {
      type: "application/octet-stream",
    });
    await sendToFiles(file);
  }

  /** Hand a finished file to the share sheet (iPad/iPhone: Save to Files). Used by Save to Files
   *  and, there, by both exports and the Home Screen app's Save. */
  async function sendToFiles(file: File) {
    if (!canShareFile(file)) {
      // This browser won't share the file type: fall back to a download.
      downloadBlob(file, file.name);
      flashStatus(`Downloaded ${file.name}`);
      return;
    }
    // Try to ride the tap that started this. Building the PSD can outlast Safari's idea of a
    // "recent" tap, and then the sheet is refused — the dialog gives it a fresh one.
    const r = await shareFile(file);
    if (r.outcome === "shared") {
      flashStatus(`Sent ${file.name} to the share sheet`);
      return;
    }
    if (r.outcome === "dismissed") {
      flashStatus("Not saved — the share sheet was closed");
      return;
    }
    shareFileReady = file;
  }

  async function newDocument(width: number, height: number, name: string) {
    if (!layers || replacing) return;
    const current = beginOpen();
    let bg: Layer, top: Layer;
    try {
      bg = layers.createLayer("Background", width, height);
      top = layers.createLayer("Layer 1", width, height);
      for (const l of [bg, top]) {
        l.ctx.resetTransform();
        if (!canvasBacked(l.canvas)) throw new Error();
        l.ctx.scale(docDpr(), docDpr());
      }
      bg.ctx.fillStyle = "#ffffff";
      bg.ctx.fillRect(0, 0, width, height);
    } catch {
      return flashStatus("Not enough memory to create this document. Try a smaller size.", 10000);
    }
    try {
      await keepOutgoing(true);
    } catch (e) {
      bg.canvas.width = top.canvas.width = 0;
      showNewDocDialog = false;
      return replacementFailed(e);
    }
    if (!current()) return;
    if (outlineActive()) cancelOutline();
    docFile = null;
    app.projectName = name.trim() || "untitled";
    protectedSource = null;
    docGeneration++;
    app.docWidth = width;
    app.docHeight = height;
    layers.tree = [bg, top];
    layers.activeId = top.id;
    layers.docWidth = width;
    layers.docHeight = height;
    resizeCanvas();
    history.clear(); // a new document starts with nothing to undo
    layers.composite();
    bumpLayerVersion();
    markResampled();
    fitDocumentInView();
    showNewDocDialog = false;
  }

  function confirmResize(w: number, h: number, dpr: number) {
    const count = layers.flatLayers().length;
    const bytes =
      layerMemoryBytes(count, w, h, dpr) +
      layerMemoryBytes(count, app.docWidth, app.docHeight, docDpr());
    return (
      bytes <= (onAppleTouch ? IPAD_MEMORY_WARN_BYTES : 2 * 1024 ** 3) ||
      window.confirm(
        `Resizing keeps the original layers until the new ones are ready. This may need ${formatBytes(bytes)} or more. Continue?`,
      )
    );
  }

  function resizeDocument(
    width: number,
    height: number,
    anchorX: number,
    anchorY: number,
    mode: "canvas" | "scale" = "canvas",
  ) {
    if (!layers) return;
    // The same size changes nothing in either mode: keep the undo history it would clear.
    if (width === app.docWidth && height === app.docHeight) {
      showResizeDialog = false;
      return flashStatus("Same size — nothing changed");
    }
    if (!confirmResize(width, height, docDpr())) return;
    endGesture(); // a press still down finishes at the old size (see newDocument)
    if (outlineActive()) cancelOutline();
    // A float and its Cancel snapshot are in the old canvas's coordinates: Apply landed off by the
    // anchor shift, Cancel wrote the old snapshot back at 0,0. Apply it first, as Sharp layers does.
    if (selection?.hasFloating) resolveFloat(true);
    try {
      if (mode === "scale") layers.scaleDocument(width, height);
      else layers.setDocumentSize(width, height, anchorX, anchorY);
    } catch {
      return flashStatus(
        "Resize failed — the original layers are intact. Try a smaller size or turn off Sharp layers.",
        10000,
      );
    }
    app.docWidth = width;
    app.docHeight = height;
    history.clear(); // snapshots are the old canvas size
    resizeCanvas();
    layers.composite();
    bumpLayerVersion();
    markResampled(); // a crop that empties layers is deliberate, not a blanking
    fitDocumentInView();
    showResizeDialog = false;
  }

  /** Open a project: through the file dialog where the page can keep the file (then Save writes
   *  back to it), else the plain file input. */
  async function doOpenPsd() {
    if (replacing) return;
    if (!fileAccessAvailable()) {
      fileInputEl?.click();
      return;
    }
    const current = beginOpen();
    try {
      const handle = await pickOpenFile();
      if (handle && current()) openProjectFile(await handle.getFile(), handle, current);
    } catch (e) {
      if (!current()) return;
      flashStatus(`Couldn't open — ${e instanceof Error ? e.message : String(e)}`, 10000);
    }
  }

  function handleFileLoad() {
    const file = fileInputEl?.files?.[0];
    fileInputEl.value = "";
    if (file && !replacing) openProjectFile(file, null);
  }

  /** Load a PSD as the document, or an image as a new document at its size. `handle` is the file it
   *  came from (Chrome/Edge), which Save then writes back to — a PSD's only: Save would write a PSD
   *  over the image; null for the file input, whose files can't be written. */
  function openProjectFile(file: File, handle: FileSystemFileHandle | null, current = beginOpen()) {
    if (!layers || replacing || !current()) return;
    const reader = new FileReader();
    // A file that can't be read or parsed said nothing at all before: say what went wrong.
    const failed = (e: unknown) => {
      if (!current()) return;
      console.error(`opening "${file.name}" failed`, e);
      flashStatus(
        `Couldn't open ${file.name}${e instanceof Error && e.message ? ` — ${e.message}` : ""}`,
        10000,
      );
    };
    reader.onerror = () => failed(reader.error);
    reader.onload = async () => {
      if (!current()) return;
      const buffer = reader.result as ArrayBuffer;
      const psd = isPsdBuffer(buffer);
      // An image is decoded before anything changes, so one the browser can't read (or too big
      // for a document) leaves the open document as it was.
      let image: ImageBitmap | null = null;
      if (!psd) {
        try {
          image = await createImageBitmap(new Blob([buffer]));
        } catch {
          return failed(new Error("not a PSD or an image this browser can open"));
        }
        if (image.width > MAX_DOC_PX || image.height > MAX_DOC_PX) {
          const [w, h] = [image.width, image.height];
          image.close();
          return failed(new Error(`${w}×${h} px — a document is at most ${MAX_DOC_PX} a side`));
        }
      }
      if (!layers || replacing || !current()) return image?.close();
      let copy = false;
      let size: { width: number; height: number };
      // `readPsd` parses the whole file before `loadPsd` touches the layers, so a damaged file
      // fails here with the open document unchanged.
      endGesture(); // a press still down finishes on the old document, not the new one
      // A dialog opened while the file was read or decoded works on the layers this replaces: it
      // is cancelled once the file has loaded, just before the swap — a file that fails to load
      // leaves the dialog and its work alone. Then the outgoing document's unsaved edits are
      // autosaved and that copy set aside, while its layers are still there.
      try {
        const commit = image
          ? prepareImageDocument(image, layers)
          : preparePsd(buffer, layers, docDpr(), bumpLayerVersion, refDecodeFailed, {
              checkMemory(bytes) {
                const limit = onAppleTouch ? IPAD_MEMORY_WARN_BYTES : 2 * 1024 ** 3;
                if (
                  bytes > limit &&
                  !window.confirm(
                    `Opening this PSD may use ${formatBytes(bytes)} or more and could close this tab. Open anyway?`,
                  )
                )
                  throw new Error("cancelled before decoding layers");
              },
              requireCopy() {
                copy = true;
              },
            });
        if (filterDialog) cancelFilter();
        if (textDialog) cancelText();
        await keepOutgoing();
        if (!current()) return;
        size = commit();
      } catch (e) {
        failed(e);
        return;
      } finally {
        image?.close();
      }
      if (outlineActive()) cancelOutline();
      app.projectName = nameFromFile(file.name);
      protectedSource = copy ? handle : null;
      docFile = psd && !copy ? handle : null;
      if (copy)
        flashStatus(
          "Some PSD features cannot be preserved. Save a copy to keep the original intact.",
          12000,
        );
      docGeneration++;
      const { width, height } = size;
      history.clear(); // the stack's commands point at the layers this just replaced
      // Update document size from PSD dimensions
      app.docWidth = width;
      app.docHeight = height;
      layers.docWidth = width;
      layers.docHeight = height;
      resizeCanvas();
      layers.composite();
      bumpLayerVersion();
      markResampled();
      fitDocumentInView();
    };
    reader.readAsArrayBuffer(file);
  }

  function resetView() {
    if (!viewport) return;
    fitDocumentInView();
  }

  function fitDocumentInView() {
    if (!viewport || !canvasClipEl) return;
    viewport.resetView();
    const clipRect = canvasClipEl.getBoundingClientRect();
    const padding = 40;
    const scaleX = (clipRect.width - padding * 2) / app.docWidth;
    const scaleY = (clipRect.height - padding * 2) / app.docHeight;
    const zoom = Math.min(scaleX, scaleY, 1); // don't zoom past 100%
    viewport.zoom = zoom;
    viewport.panX = (clipRect.width - app.docWidth * zoom) / 2;
    viewport.panY = (clipRect.height - app.docHeight * zoom) / 2;
    viewport.applyTransformPublic();
    updateZoomDisplay();
  }

  /** Reset to 1:1 (100%) zoom, centered, rotation cleared. */
  function resetTo100Percent() {
    if (!viewport || !canvasClipEl) return;
    viewport.resetView();
    const clipRect = canvasClipEl.getBoundingClientRect();
    viewport.zoom = 1;
    viewport.panX = (clipRect.width - app.docWidth) / 2;
    viewport.panY = (clipRect.height - app.docHeight) / 2;
    viewport.applyTransformPublic();
    updateZoomDisplay();
  }

  function updateZoomDisplay() {
    if (!viewport) return;
    const zt = Math.round(viewport.zoom * 100) + "%";
    const deg = rotationDegrees(viewport.rotation);
    app.zoomText = deg !== 0 ? `${zt} ${deg}\u00B0` : zt;
  }

  function resizeCanvas() {
    if (!canvasEl || !selectionOverlayEl || !layers) return;
    const dpr = docDpr();
    const docW = app.docWidth;
    const docH = app.docHeight;
    // Display canvas = document size (CSS transform handles zoom/pan)
    canvasEl.width = Math.round(docW * dpr);
    canvasEl.height = Math.round(docH * dpr);
    canvasEl.style.width = docW + "px";
    canvasEl.style.height = docH + "px";
    if (selection) selection.pageSize = { w: docW, h: docH }; // new selections stay on the page
    // Size the transform container to the document
    canvasContainerEl.style.width = docW + "px";
    canvasContainerEl.style.height = docH + "px";
    layers.composite();
  }

  // --- Stroke handler ---
  // --- Move tool (2026-10-02) ---
  // Moves whole layers: the rows picked in the layer panel, else the active layer, or every layer
  // in the active group. During the drag the compositor only DRAWS them offset (`moveOffset`); the
  // release shifts their pixels by whole device pixels (no resampling) and moves references by
  // their corners, one undo step for all. Not the marquee machinery, which is built around one
  // layer. Content dragged past the canvas edge is cut off at the release (undo brings it back).
  let moveGesture: {
    start: { x: number; y: number };
    layers: Layer[];
    /** References among them, with their pixels and placement from before the press: the preview
     *  re-draws them, so undo can't read "before" at the release. */
    refs: { layer: Layer; refBefore: RefPlacement }[];
    dx: number;
    dy: number;
  } | null = null;
  let moveFrame = 0;

  /** What a Move drag would take now: the picked rows, else the active layer or group. In Select
   *  mode the pick is exactly what the checks show, even none (as the panel's Group and Delete). */
  function moveTargets() {
    if (!layers) return { ids: [] as number[], locked: 0, hidden: 0 };
    const picks = app.layerSelection.filter((id) => layers!.findNode(id));
    return layersToMove(
      layers.tree,
      app.layerSelecting || picks.length > 0 ? picks : [layers.activeId],
    );
  }

  /** The Move box (2026-10-02): the painted bounds of what a drag would move, in page units — the
   *  only on-canvas sign of it on iPad, which has no hover cursor. Worked out when the layers, the
   *  tool or the pick change (an effect below), and only SHIFTED while dragging. */
  let moveBoxBase: { x: number; y: number; w: number; h: number } | null = null;
  /** Set by a Move release, which shifts the box itself: the next layer change needn't measure. */
  let moveBoxKept = false;

  function measureMoveBox() {
    moveBoxBase = null;
    if (!layers || app.currentTool !== "move") return;
    const dpr = docDpr();
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const id of moveTargets().ids) {
      const layer = layers.findLayer(id);
      if (!layer) continue;
      const b = inkBounds(layer);
      if (!b) continue;
      x0 = Math.min(x0, b.x);
      y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.w);
      y1 = Math.max(y1, b.y + b.h);
    }
    if (x0 < x1) moveBoxBase = { x: x0 / dpr, y: y0 / dpr, w: (x1 - x0) / dpr, h: (y1 - y0) / dpr };
  }

  function showMoveBox(dx = 0, dy = 0) {
    const b = moveBoxBase;
    selection?.setMoveBox(b ? { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h } : null);
  }

  $effect(() => {
    void app.layerVersion;
    void app.pixelVersion;
    void app.currentTool;
    void app.layerSelection;
    untrack(() => {
      if (!layersReady) return;
      if (moveBoxKept) moveBoxKept = false;
      else measureMoveBox();
      showMoveBox();
      selection?.setMarqueeHidden(app.currentTool === "move");
    });
  });

  /** A reference's corners moved by (dx, dy). */
  const shiftedCorners = (ref: RefPlacement, dx: number, dy: number) =>
    ref.corners.map((c) => ({ x: c.x + dx, y: c.y + dy })) as Corners;

  /** Draw the drag as it stands: plain layers just drawn offset; references RE-DRAWN from their
   *  originals at the moved corners (fast) — their pixels are cut at the canvas edge, so shifting
   *  them lost whatever had been dragged off the page until the release re-drew it (2026-10-02). */
  function drawMovePreview() {
    moveFrame = 0;
    const g = moveGesture;
    if (!g || !layers) return;
    for (const r of g.refs)
      layers.renderRef(r.layer, shiftedCorners(r.refBefore, g.dx, g.dy), true);
    const drawn = new Set(g.refs.map((r) => r.layer));
    layers.moveOffset = {
      ids: new Set(g.layers.filter((l) => !drawn.has(l)).map((l) => l.id)),
      dx: g.dx,
      dy: g.dy,
    };
    // Only the moving layers change: the rest from a drag's copies. A reference's pixels are
    // re-drawn each frame; a plain layer's stay put (drawn offset).
    const ids = new Set(g.layers.map((l) => l.id));
    const still = new Set(g.layers.filter((l) => !drawn.has(l)).map((l) => l.id));
    if (!layers.compositeLive(ids, still)) layers.composite();
    showMoveBox(g.dx, g.dy);
  }

  function moveStroke(points: InputPoint[], done: boolean) {
    if (!layers) return;
    const p = points[points.length - 1];
    if (!moveGesture) {
      if (points.length !== 1 || done) return; // a refused press: ignore the rest of it
      const found = moveTargets();
      const left = found.locked + found.hidden;
      if (found.ids.length === 0) {
        return flashStatus(
          found.locked > 0
            ? "Locked — nothing to move"
            : found.hidden > 0
              ? "Hidden — nothing to move"
              : app.layerSelecting && app.layerSelection.length === 0
                ? "Pick the rows to move first"
                : "Nothing to move — the group is empty",
        );
      }
      if (left > 0) {
        flashStatus(`Moving ${found.ids.length}; leaving ${left} locked or hidden`);
      }
      // A lifted selection or an Outline preview is unfinished pixels on one of them: settle first.
      if (selection?.hasFloating) resolveFloat(true);
      if (outlineActive()) cancelOutline();
      const moving = found.ids.map((id) => layers!.findLayer(id)!);
      moveGesture = {
        start: p,
        layers: moving,
        // Re-drawn from the original — once it is decoded. One still decoding (or that can't be,
        // or distorted in Photoshop) has only its saved pixels: they shift as a plain layer's, its placement along with them.
        // Shifting the placement alone left the pixels behind, and a save then stored the two apart.
        refs: moving
          .filter((l) => l.ref?.src.image && isParallelogram(l.ref.corners))
          .map((l) => ({ layer: l, refBefore: l.ref! })),
        dx: 0,
        dy: 0,
      };
      return;
    }
    // Whole device pixels, so the release shifts pixels without resampling them.
    const dpr = docDpr();
    const g = moveGesture;
    g.dx = Math.round((p.x - g.start.x) * dpr) / dpr;
    g.dy = Math.round((p.y - g.start.y) * dpr) / dpr;
    if (!done) {
      if (!moveFrame) moveFrame = requestAnimationFrame(drawMovePreview);
      return;
    }
    cancelAnimationFrame(moveFrame);
    moveFrame = 0;
    moveGesture = null;
    layers.moveOffset = null;
    const { dx, dy } = g;
    if (dx === 0 && dy === 0) {
      // Put back the references the preview may have re-drawn (fast) at their own place.
      for (const r of g.refs) layers.renderRef(r.layer);
      layers.composite();
      touchAllThumbs(); // a rebuild mid-drag may have kept a thumbnail of the fast preview
      return;
    }
    const refs = new Map(g.refs.map((r) => [r.layer, r]));
    const sx = Math.round(dx * dpr);
    const sy = Math.round(dy * dpr);
    const edits = g.layers.map((layer) => {
      const r = refs.get(layer);
      if (r) {
        layer.ref = { src: r.refBefore.src, corners: shiftedCorners(r.refBefore, dx, dy) };
        layers!.renderRef(layer);
        return { layer, refBefore: r.refBefore, redrawn: true };
      }
      // Only what the shift carries off the canvas is read, a layer at a time: a whole snapshot
      // of every layer, all held until the step was pushed, was ~1.9 GB for 20 layers at 4000×6000.
      const lost = shiftLoss(layer, sx, sy);
      const refBefore = layer.ref; // a reference not decoded yet (or distorted)
      if (refBefore) layer.ref = { src: refBefore.src, corners: shiftedCorners(refBefore, dx, dy) };
      layers!.shiftPixels(layer, sx, sy);
      return { layer, lost, refBefore };
    });
    pushLayersEdit(layers, edits, sx, sy);
    layers.composite();
    // The box moves with the layers, cut at the page edge as their pixels are: the re-measure the
    // version bump would run (every target layer read whole and scanned) is skipped. It can be a
    // little larger than the art where the cut trimmed it on the other axis too.
    const b = moveBoxBase;
    if (b) {
      const x0 = Math.max(b.x + dx, 0);
      const y0 = Math.max(b.y + dy, 0);
      const x1 = Math.min(b.x + dx + b.w, layers.docWidth);
      const y1 = Math.min(b.y + dy + b.h, layers.docHeight);
      moveBoxBase = x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
    }
    moveBoxKept = true;
    bumpLayerVersion();
  }

  function handleStroke(rawPoints: InputPoint[], done: boolean) {
    if (rawPoints.length === 0 || !layers) return;
    // The pen is down until its release, even when a tool switch already ended its gesture: a palm
    // landing then is still a resting hand (touch-gestures), not a two-finger undo.
    isDrawing = !done;
    if (!done) hideBrushCursor();
    if (rawPoints.length === 1 && !done) gesture = startGesture(rawPoints);
    const g = gesture;
    if (!g) return; // the rest of a press whose gesture was ended early (see endGesture)
    g.points = rawPoints;
    // Cleared BEFORE it runs: a release that switches tool (the eyedropper's) ends no gesture twice.
    if (done) gesture = null;
    runGesture(g, rawPoints, done);
  }

  /** The pen rests mid-stroke: a roughly straight stroke is finished as drawn — its own undo step —
   *  and the rest of the press draws a straight line in its place, its end following the pen. */
  function holdStroke() {
    const g = gesture;
    if (!g?.stroke || g.kind !== "brush" || g.stroke.kind === "blend" || g.line) return;
    if (!app.holdLine || !layers || !strokeBackup || viewport.zoom <= 0) return;
    const px = 1 / viewport.zoom;
    const points = g.points;
    if (!isStraight(points, px)) return;
    const { layer, kind, settings, sizeRange } = g.stroke;
    const profile = pressureProfile(curvedPoints(g, points));
    const pad = strokePad(widthRange(settings.size, sizeRange).max);
    const under = strokeBackup;
    runGesture(g, kind === "ink" ? withoutRest(points, HOLD_PX * px) : points, true);
    strokeBackup = under.again();
    under.putBack(null);
    // The copy is the layer's size already, so it can't be refused; frozen paint goes out of it.
    if (preStrokeCanvas && isFullRedraw(kind)) saveLayerToCanvas(layer);
    frozenTo = 0;
    strokeBox = pointsBox(points, pad); // the line's first frame redraws where the stroke was
    layers.setLiveLayer(layer.id);
    const last = points[points.length - 1];
    g.line = { profile, heldAt: { x: last.x, y: last.y }, under };
    flashStatus("Straight line — move to aim it; undo brings the stroke back");
    runGesture(g, points, false);
  }

  /** The straight line a press draws now, as stroke points. */
  function lineOf(g: Gesture, line: LineState, rawPoints: InputPoint[]): InputPoint[] {
    const curved = curvedPoints(g, rawPoints);
    const pen = rawPoints[rawPoints.length - 1];
    const held = line.heldAt;
    if (held && Math.hypot(pen.x - held.x, pen.y - held.y) * viewport.zoom > LOCK_PX)
      line.heldAt = null;
    const end = snapEnd(curved[0], line.heldAt ?? pen);
    const profile = line.profile ?? pressureProfile(curved);
    return linePoints(curved[0], end, profile, interpolationSpacing(viewport.zoom));
  }

  /** The brushes that redraw the whole stroke each frame from a pre-stroke copy; the stamp tips and
   *  Blend draw incrementally. A per-segment redraw would re-composite each overlap and harden the
   *  antialiased edges (see the engines' own notes). */
  function isFullRedraw(kind: BrushKind): boolean {
    return (
      kind === "smooth" ||
      kind === "ink" ||
      kind === "calligraphy" ||
      kind === "dry" ||
      kind === "watercolor"
    );
  }

  /** Who owns a new press, and a stroke's setup. A refused press is "none" to its release. */
  function startGesture(rawPoints: InputPoint[]): Gesture {
    const g: Gesture = {
      kind: "none",
      points: rawPoints,
      curve: activePressureCurve(),
      stroke: null,
      curved: [],
      curvedFrom: null,
      line: null,
    };
    const tool = app.currentTool;
    if (tool === "eyedropper") g.kind = "eyedropper";
    else if (tool === "move") g.kind = "move";
    // A reference with its handles showing: any tool's drag moves/scales it (as slop-animator).
    else if (refTransform) g.kind = "ref";
    else if (tool === "select") g.kind = "select";
    else if (isStrokeTool(tool) || tool === "fill") {
      const layer = layers.active;
      // A reference is drawn from its original, so paint on it would be wiped by its next move:
      // brush, eraser and fill are refused until it is baked.
      const why =
        paintBlock(layer) || (layer.ref ? refHandlesBlock(layer) || REF_PAINT_REFUSED : "");
      if (why) {
        flashStatus(why);
        return g;
      }
      if (tool === "fill") {
        g.kind = "fill";
        return g;
      }
      g.kind = "brush";
      // Mouse input has no pressure: draw at the nominal width instead of the widest.
      const sizeRange = (rawPoints[0].hasPressure ?? true) ? app.sizeRange : 1;
      g.stroke = {
        layer,
        // The Blend tool always blends, whatever its slot holds; the brush and eraser never do.
        kind: tool === "blend" ? "blend" : app.brushType === "blend" ? "smooth" : app.brushType,
        sizeRange,
        settings: {
          ...app.brushSettings,
          alphaLock: layer.alphaLock,
          // Smooth is a distance on screen, so it averages the same hand wobble at any zoom.
          pathSmoothRadius: pathSmoothRadius(app.brushSettings.smoothing, viewport.zoom),
          // A resting pen's jitter is on screen too (`holdRestPressure`).
          restRadius: viewport.zoom > 0 ? REST_PX / viewport.zoom : 0,
          // And a pausing one's, for Sharp corners: the same stillness Stream's pause uses.
          pauseRadius: viewport.zoom > 0 ? STILL_PX / viewport.zoom : undefined,
        },
      };
      if (selection?.shiftHeld && tool !== "blend") g.line = { profile: null, heldAt: null };
    }
    return g;
  }

  /** Finish the open gesture now, as its release would (a stroke is committed, a drag lands where
   *  it got to); the rest of the press is then ignored. The eyedropper picks nothing. Run by a tool
   *  switch, and first thing by the selection actions (Delete, Cut, Enter/Esc, Select all, Deselect,
   *  Free transform, Distort/Mesh, Flip): mid-stroke, Delete's step came before the stroke's while
   *  the stroke's pre-stroke copy put the deleted pixels back, and W/M lifted the half-drawn stroke
   *  into a float and drew it again under it (2026-10-17 review). */
  function endGesture() {
    const g = gesture;
    if (!g) return;
    gesture = null;
    if (g.kind === "eyedropper") eyedropperSwatchEl.style.display = "none";
    else runGesture(g, g.points, true);
  }

  /** `rawPoints` through the gesture's pressure curve. Only the points added since the last event
   *  are mapped — the input appends to ONE array per press: mapping all of them on every event
   *  (an object each) made a long stroke quadratic. */
  function curvedPoints(g: Gesture, rawPoints: InputPoint[]): InputPoint[] {
    if (g.curvedFrom !== rawPoints || g.curved.length > rawPoints.length) {
      g.curvedFrom = rawPoints;
      g.curved = [];
    }
    for (let i = g.curved.length; i < rawPoints.length; i++) {
      const p = rawPoints[i];
      g.curved.push({ ...p, pressure: g.curve.evaluate(p.pressure) });
    }
    return g.curved;
  }

  function runGesture(g: Gesture, rawPoints: InputPoint[], done: boolean) {
    const points = g.line ? lineOf(g, g.line, rawPoints) : curvedPoints(g, rawPoints);

    // Eyedropper: reads the composite, so it ignores the active layer's lock.
    // Picks on RELEASE — drag to slide the sample point out from under the pen tip.
    if (g.kind === "eyedropper") {
      const p = points[points.length - 1];
      const color = sampleColor(p.x, p.y);
      if (!done) {
        showEyedropperSwatch(p.x, p.y, color);
        return;
      }
      eyedropperSwatchEl.style.display = "none";
      if (color) {
        if (app.eyedropperTarget === "fill") app.fillColor = color;
        else app.brushSettings.color = color;
        setTool(toolBeforeEyedropper, true);
      }
      return;
    }

    if (g.kind === "move") {
      moveStroke(points, done);
      return;
    }

    if (g.kind === "ref") {
      refGesture(points, done);
      canvasClipEl.style.cursor = selection.getCursor(
        selection.hitTest(points[points.length - 1].x, points[points.length - 1].y) ?? "move",
      );
      return;
    }

    const press = rawPoints.length === 1 && !done;
    if (g.kind === "none") {
      // Outline is driven from the toolbar; a canvas press only (re)starts a preview when none is
      // live (entering refused on a locked or empty layer, then the artist switched layers).
      if (press && app.currentTool === "outline" && !outlineActive()) enterOutline();
      return;
    }

    const layer = g.stroke?.layer ?? layers.active;
    const dpr = docDpr();

    // Selection tool
    if (g.kind === "select") {
      const p = points[points.length - 1];

      if (points.length === 1 && !done) {
        const handle = selection.hitTest(p.x, p.y);
        if (layer.ref) {
          // A reference without handles (loading, locked or hidden) can't be selected from.
          flashStatus(refHandlesBlock(layer) || REF_PAINT_REFUSED);
          return;
        } else if (selection.state === "selected" && handle === "move" && paintBlock(layer)) {
          flashStatus(paintBlock(layer)); // nothing to lift from a group, a locked or hidden layer
        } else if (selection.state === "selected" && handle === "move") {
          // First drag inside a fresh selection: lift pixels and enter transform mode.
          preSelectionSnapshot = layers.getSnapshot();
          floatLayer = layers.active;
          const lifted = selection.liftPixels(layer.ctx, dpr);
          if (lifted) {
            selection.beginTransform(lifted);
            layers.composite();
            selectionMode = "drag";
            selection.startDrag("move", p.x, p.y);
          }
        } else if (
          (selection.state === "transforming" || selection.state === "warping") &&
          handle
        ) {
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
      } else if (!done) {
        if (selectionMode === "create") selection.updateCreate(p.x, p.y);
        else if (selectionMode === "drag") selection.updateDrag(p.x, p.y);
      } else {
        // The pointerup sample is not a move event; skipping it left the handle or marquee edge
        // where the last move landed, short of the Pencil.
        if (selectionMode === "create") selection.updateCreate(p.x, p.y);
        else if (selectionMode === "drag") selection.updateDrag(p.x, p.y);
        if (selectionMode === "create") selection.endCreate();
        // A drag of a lifted selection drew from the drag's copies (`compositeLive`): end it in an
        // ordinary redraw, which lets them go (up to three document-sized canvases, kept until
        // some other redraw otherwise — 2026-11-11 review).
        const floatDrag = selectionMode === "drag" && selection.hasFloating;
        selection.endDrag();
        selectionMode = null;
        if (floatDrag) scheduleComposite();
      }

      canvasClipEl.style.cursor = selection.getCursor(selection.hitTest(p.x, p.y));
      return;
    }

    // Fill tool
    if (g.kind === "fill") {
      if (press) {
        // Say why a tap fills nothing (it used to be silent).
        const sx = Math.floor(points[0].x * dpr);
        const sy = Math.floor(points[0].y * dpr);
        if (sx < 0 || sy < 0 || sx >= layer.canvas.width || sy >= layer.canvas.height) {
          return flashStatus("Tap on the page to fill");
        }
        // Alpha lock keeps an empty area empty, so all a tap there could change is the soft edges
        // of the lines round it (Soft tinted them with the fill colour).
        if (layer.alphaLock && layer.ctx.getImageData(sx, sy, 1, 1).data[3] === 0) {
          return flashStatus("Alpha lock is on — the bucket only recolours painted pixels");
        }
        const before = layers.getSnapshot();
        const color = hexToRgba(app.fillColor, app.fillOpacity);
        const clipSel = selection?.state === "selected" ? selection : null;
        let filled: boolean;
        if (clipSel || layer.alphaLock) {
          // Run flood fill on a temp canvas (1:1 with layer's physical pixels), then composite
          // back through the selection clip and/or alpha lock.
          const tmp = document.createElement("canvas");
          tmp.width = layer.canvas.width;
          tmp.height = layer.canvas.height;
          const tmpCtx = tmp.getContext("2d", { willReadFrequently: true })!;
          tmpCtx.drawImage(layer.canvas, 0, 0);
          filled = floodFill(tmpCtx, points[0].x * dpr, points[0].y * dpr, color, {
            ...app.fillSettings,
            gap: app.fillEnclosedGap,
            // Expand paints BEHIND existing content, which alpha lock would refuse entirely;
            // without it the fill recolours the region and source-atop keeps it to existing pixels.
            expand: layer.alphaLock ? 0 : app.fillSettings.expand,
          });
          layer.ctx.save();
          try {
            clipSel?.applyClip(layer.ctx);
            // `copy` replaces instead of blending: tmp already holds the layer's pixels, so
            // source-over would draw semi-transparent edges on top of themselves and darken them.
            layer.ctx.globalCompositeOperation = layer.alphaLock ? "source-atop" : "copy";
            // tmp has physical pixel dimensions; layer.ctx has dpr scaling, so draw
            // tmp at its CSS-pixel size to land 1:1 in physical pixels.
            layer.ctx.drawImage(tmp, 0, 0, tmp.width / dpr, tmp.height / dpr);
          } finally {
            // layer.ctx is long-lived; a leaked clip or `copy` mode would corrupt every later draw
            layer.ctx.restore();
          }
        } else {
          filled = floodFill(layer.ctx, points[0].x * dpr, points[0].y * dpr, color, {
            ...app.fillSettings,
            gap: app.fillEnclosedGap,
          });
        }
        // Nothing landed (already this colour, or clipped away): no empty undo step
        if (!pushPixelEdit(layers, layer, before)) {
          return flashStatus(
            !filled
              ? "Already this colour"
              : clipSel
                ? "Nothing filled — the area is outside the selection"
                : "Nothing changed — the area is already this colour",
          );
        }
        layers.composite();
        bumpPixelVersion(layer.id);
      }
      return;
    }

    // Brush stroke
    if (!g.stroke) return;
    const { kind, sizeRange, settings: strokeSettings } = g.stroke;
    const fullRedraw = isFullRedraw(kind);
    function drawFullStroke(
      ctx: CanvasRenderingContext2D,
      pts: InputPoint[],
      finished: boolean,
      from = 0,
      to = Infinity,
    ) {
      if (kind === "ink") drawInkStroke(ctx, pts, strokeSettings, sizeRange, from, to, finished);
      else if (kind === "calligraphy") {
        drawCalligraphyStroke(ctx, pts, strokeSettings, sizeRange, from, to);
      } else if (kind === "dry") drawDryStroke(ctx, pts, strokeSettings, sizeRange, finished);
      else if (kind === "watercolor") {
        drawWatercolorStroke(ctx, pts, strokeSettings, sizeRange, finished);
      } else drawStroke(ctx, pts, strokeSettings, finished, sizeRange);
    }

    /** Where this frame's draw starts: the whole stroke, or just past the frozen part. */
    const unfrozenFrom = () => (frozenTo === 0 ? 0 : frozenTo - FREEZE_OVERLAP);

    const pad = strokePad(widthRange(strokeSettings.size, sizeRange).max);

    /** Restore and redraw this frame's part of the layer, clipped to it (so paint can't land
     *  outside what was restored and build up frame after frame); returns that part (document
     *  units) for the screen to redraw, null when it is all off the page. The part is the points
     *  this frame draws (all of them, or the unfrozen ones) grown by how far paint reaches, joined
     *  with last frame's — so last frame's paint is put back too (a part just frozen). Outside it
     *  the layer already holds what a whole redraw would draw: the pre-stroke copy and the
     *  frozen paint. */
    function redrawFrame(pts: InputPoint[], finished: boolean): Box | null {
      const own = pointsBox(pts, pad, unfrozenFrom());
      const frame = unionBox(strokeBox, own);
      strokeBox = own;
      const { width: w, height: h } = layer.canvas;
      const rect = frame && deviceRect(frame, w / layers.docWidth, w, h);
      strokeArea = unionBox(strokeArea, frame);
      if (!rect) return null;
      strokeBackup?.keep(rect);
      restoreLayerFromCanvas(layer, rect);
      layer.ctx.save();
      const m = layer.ctx.getTransform();
      layer.ctx.resetTransform();
      layer.ctx.beginPath();
      layer.ctx.rect(rect.x, rect.y, rect.w, rect.h);
      layer.ctx.clip();
      layer.ctx.setTransform(m);
      // finally: a brush throwing mid-frame (a refused scratch canvas) left this clip on the
      // layer's own context, cutting every later edit to it until the canvas was re-sized.
      try {
        selection?.applyClip(layer.ctx);
        drawFullStroke(layer.ctx, pts, finished, unfrozenFrom());
      } finally {
        layer.ctx.restore();
      }
      return frame;
    }

    /** Bake the stroke's settled part into the pre-stroke copy, once it has grown by FREEZE_STEP
     *  points (see `frozenTo`). Settled = at least 2 × the widest nib plus 30 px of path, and 40
     *  points, behind the pen: Calligraphy's normals reach half a width back, its smoothing 2
     *  points, Ink's Pool 32 ms. */
    function freezeSettled(pts: InputPoint[]) {
      const canFreeze =
        (kind === "ink" || kind === "calligraphy") &&
        strokeSettings.opacity >= 100 &&
        !g.line && // none of a line is settled: its end moves all of it
        !(import.meta.env.DEV && (window as unknown as { slopNoFreeze?: boolean }).slopNoFreeze);
      if (!canFreeze || !preStrokeCanvas) return;
      // Travel, not raw path length: a resting pen's jitter would "travel" the margin standing
      // still (slop-animator's review, 2026-10-02 — see `settledIndex`).
      const i = settledIndex(pts, 2 * widthRange(strokeSettings.size, sizeRange).max + 30, 40);
      if (i - frozenTo < FREEZE_STEP) return;
      const f = preStrokeCanvas.getContext("2d")!;
      f.save();
      try {
        f.setTransform(layer.ctx.getTransform());
        selection?.applyClip(f);
        drawFullStroke(f, pts, false, unfrozenFrom(), i);
      } finally {
        f.restore();
      }
      frozenTo = i;
    }

    /** A straight line of stamps, whole: last frame's put back and this one's drawn. Tile by tile
     *  along the line, not its box — a long diagonal's box is most of the page. Returns the part
     *  to redraw on screen. */
    function drawStampLine(pts: InputPoint[]): Box | null {
      if (!strokeBackup) return null;
      const { width: w, height: h } = layer.canvas;
      const rects: PxRect[] = [];
      for (let i = 0; i < pts.length; i += 8) {
        const b = pointsBox(pts.slice(i, i + 9), pad);
        const r = b && deviceRect(b, w / layers.docWidth, w, h);
        if (r) rects.push(r);
      }
      strokeBackup.putBack(lineRects, g.line?.under);
      for (const r of rects) strokeBackup.keep(r);
      lineRects = rects;
      const own = pointsBox(pts, pad);
      const frame = unionBox(strokeBox, own);
      strokeBox = own;
      strokeArea = unionBox(strokeArea, frame);
      rewindStamps();
      layer.ctx.save();
      try {
        selection?.applyClip(layer.ctx);
        drawStampStrokeIncremental(
          layer.ctx,
          pts,
          { ...strokeSettings, brushType: kind as BrushType },
          sizeRange,
          undefined,
          rng(strokeSeed(pts[0])),
        );
      } finally {
        layer.ctx.restore();
      }
      return frame;
    }

    if (press) {
      lineRects = [];
      if (fullRedraw && !saveLayerToCanvas(layer)) {
        g.kind = "none"; // the rest of the press is ignored
        g.stroke = null;
        flashStatus(
          "Not enough memory for this brush on a document this size — Pencil, Charcoal and Airbrush need less",
        );
        return;
      }
      frozenTo = 0;
      strokeBox = null;
      stampDrawnTo = 0;
      strokeArea = null;
      layers.setLiveLayer(layer.id);
      strokeBackup = new StrokeBackup(layer);
      resetStampState();
      resetBlendState();
    }

    if (fullRedraw) {
      // Batch restore+draw+composite to once per frame — Apple Pencil fires at
      // 240Hz but screen refreshes at 60-120Hz, so most events are wasted work.
      if (done) {
        smoothPendingPoints = null;
        redrawFrame(points, true);
        strokeBox = null;
        preStrokeIdle = setTimeout(releasePreStroke, PRE_STROKE_IDLE_MS);
        endStrokeComposite();
        if (strokeBackup) {
          pushStrokeEdit(layers, strokeBackup);
          strokeBackup = null;
        }
        bumpPixelVersion(layer.id, strokeAreaPx(layer));
      } else {
        const alreadyScheduled = smoothPendingPoints !== null;
        smoothPendingPoints = points;
        if (alreadyScheduled) return;
        requestAnimationFrame(() => {
          const latest = smoothPendingPoints;
          smoothPendingPoints = null;
          if (!latest || !layers) return;
          freezeSettled(latest);
          const box = redrawFrame(latest, false);
          if (box) layers.composite(box);
        });
      }
    } else {
      if (g.line && !done) {
        // Once a frame, as the full redraw above.
        const alreadyScheduled = smoothPendingPoints !== null;
        smoothPendingPoints = points;
        if (alreadyScheduled) return;
        requestAnimationFrame(() => {
          const latest = smoothPendingPoints;
          smoothPendingPoints = null;
          if (!latest || !layers) return;
          const box = drawStampLine(latest);
          if (box) layers.composite(box);
        });
        return;
      }
      if (g.line) {
        smoothPendingPoints = null;
        drawStampLine(points);
        strokeBox = null;
        endStrokeComposite();
        if (strokeBackup) {
          pushStrokeEdit(layers, strokeBackup);
          strokeBackup = null;
        }
        bumpPixelVersion(layer.id, strokeAreaPx(layer));
        return;
      }
      // Stamp engine: incremental, only draws new points
      const drawn = pointsBox(points, pad, stampDrawnTo - 1);
      const { width: lw, height: lh } = layer.canvas;
      const drawnPx = drawn && deviceRect(drawn, lw / layers.docWidth, lw, lh);
      if (drawnPx) strokeBackup?.keep(drawnPx); // before the dabs land there
      layer.ctx.save();
      try {
        selection?.applyClip(layer.ctx);
        if (kind === "blend") {
          drawBlendStrokeIncremental(layer.ctx, points, strokeSettings, sizeRange, done);
        } else {
          drawStampStrokeIncremental(
            layer.ctx,
            points,
            { ...strokeSettings, brushType: kind as BrushType },
            sizeRange,
          );
        }
      } finally {
        layer.ctx.restore(); // as the full redraw above
      }
      strokeArea = unionBox(strokeArea, drawn);
      scheduleComposite(drawn);
      stampDrawnTo = points.length;

      if (done) {
        endStrokeComposite();
        if (strokeBackup) {
          pushStrokeEdit(layers, strokeBackup);
          strokeBackup = null;
        }
        bumpPixelVersion(layer.id, strokeAreaPx(layer));
      }
    }
  }

  // --- Set tool ---
  /** `returning`: going BACK to a tool (the eyedropper's pick, Outline's Apply/Cancel, letting go
   *  of X, the second double-tap). It records no tool to return to: Outline → Eyedropper → pick made
   *  Outline its own hand-back (Apply re-entered it), and X held on the Eyedropper made the Eraser
   *  the pick's hand-back, with the colour going to the brush. */
  function setTool(tool: Tool, returning = false) {
    // The tool can change under an open press (X, a finger on the toolbar, a reference's tool
    // follow). Finish its gesture now — a stroke with the settings that started it, a Select or Move
    // drag where it got to — and ignore the rest of that press.
    if (tool !== app.currentTool) endGesture();
    // A floating transform/warp must resolve before switching tools (it has uncommitted
    // pixels). A plain marquee survives — brush/fill/eraser will clip to it.
    if (selection?.hasFloating && tool !== app.currentTool) {
      selection.commit();
    }
    if (tool === "eyedropper" && app.currentTool !== "eyedropper" && !returning) {
      toolBeforeEyedropper = app.currentTool;
      app.eyedropperTarget = app.currentTool === "fill" ? "fill" : "brush";
    }
    // Leaving Outline cancels a live preview: entering it already rewrote the layer, so keeping
    // it would outline the drawing on a stray tap. The knobs survive, so re-entering is cheap.
    if (app.currentTool === "outline" && tool !== "outline" && outlineActive()) {
      cancelOutline(false);
    }
    if (tool === "outline" && app.currentTool !== "outline" && !returning) {
      const from = app.currentTool === "eyedropper" ? toolBeforeEyedropper : app.currentTool;
      if (from !== "outline") toolBeforeOutline = from; // Outline → Eyedropper → Outline
    }
    swapSlots(app, strokeSlots, app.currentTool, tool);
    app.currentTool = tool;
    app.brushSettings.isEraser = tool === "eraser";
    updateCursor();
    debouncedSave();
    // After the switch (a floating selection has been committed above), so the snapshot holds it.
    if (tool === "outline") enterOutline();
  }

  function updateCursor() {
    if (!canvasClipEl) return;
    const isBrushTool = isStrokeTool(app.currentTool);
    if (isBrushTool) {
      canvasClipEl.style.cursor = "none";
    } else {
      canvasClipEl.style.cursor = "crosshair";
      hideBrushCursor();
    }
  }

  // --- Keyboard shortcuts ---
  /** A modal dialog is open: it owns the keyboard and the clipboard. */
  function dialogOpen(): boolean {
    return !!(
      replacing ||
      showNewDocDialog ||
      showResizeDialog ||
      showSettingsDialog ||
      shareFileReady ||
      textDialog ||
      filterDialog ||
      restoreDialog
    );
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (selection) selection.shiftHeld = e.shiftKey;
    // A dialog owns the keyboard while it is open (it handles Enter/Escape itself).
    if (dialogOpen()) return;
    const target = e.target as HTMLElement;
    if (isTextEntry(target)) return;
    // Esc / Enter with a toolbar menu open belong to the menu (it closes on Esc): they also
    // cancelled a live transform or Outline preview behind it, which Cancel can't take back.
    if ((e.key === "Escape" || e.key === "Enter") && document.querySelector('[role="menu"]'))
      return;
    // Esc with any other popover open (`data-popover`: brush settings, colour, tint) closes that.
    if (e.key === "Escape" && document.querySelector("[data-popover]")) return;
    // A dropdown keeps focus after a pick; its letter keys jump between options, so only the
    // Ctrl/Cmd shortcuts get through (undo must not die because the brush type was just changed).
    if (target.tagName === "SELECT" && !e.ctrlKey && !e.metaKey) return;

    // Letters compared lower-cased: with Shift (Windows, Linux) or Caps Lock the key reads "Z", and
    // Ctrl+Shift+Z (redo), or Ctrl+Z/S/O under Caps Lock, did nothing.
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void doSaveAs();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      doSavePsd();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
      e.preventDefault();
      void doOpenPsd();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n") {
      e.preventDefault();
      showNewDocDialog = true;
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "g" && !e.shiftKey) {
      // Group the active layer or group (Photoshop's Group Layers; the panel's New group button) —
      // or the rows picked together, as the panel's button does then.
      e.preventDefault();
      if (!layers) return;
      const ids = app.layerSelection.filter((id) => layers!.findNode(id));
      // As the panel's button: the pick in Select mode (any count), or several picked rows.
      if (app.layerSelecting && ids.length === 0)
        return flashStatus("Pick the rows to group first");
      if (app.layerSelecting || ids.length > 1) {
        for (const id of topSelection(layers.tree, ids)) {
          const why = dragBlock(layers.tree, id);
          if (why) return flashStatus(why);
        }
        structuralEdit(layers, () => layers!.groupSelected(ids));
        app.layerSelection = [];
        app.layerSelecting = false;
        // Grouping rows from different places can change the stacking, as the panel's button.
        layers.composite();
      } else {
        const why = dragBlock(layers.tree, layers.activeId);
        if (why) return flashStatus(why);
        structuralEdit(layers, () => layers!.groupActive());
      }
      bumpLayerVersion();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
      if (selection?.state === "selected" || selection?.hasFloating) e.preventDefault();
      copySelection();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "x") {
      if (selection?.state === "selected") e.preventDefault();
      cutSelection();
      return;
    }
    // Ctrl/Cmd+V is handled by the `paste` event (it carries the system clipboard's image).
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") return;
    if ((e.key === "Delete" || e.key === "Backspace") && selection?.state === "selected") {
      e.preventDefault();
      deleteSelection();
      return;
    }

    if (e.key === "Enter" && outlineActive()) {
      e.preventDefault();
      applyOutline();
      return;
    }
    if (e.key === "Escape" && outlineActive()) {
      e.preventDefault();
      cancelOutline();
      return;
    }
    if (e.key === "Enter" && selection?.active) {
      e.preventDefault();
      endGesture();
      resolveFloat(true);
      return;
    }
    if (e.key === "Escape" && selection?.active) {
      e.preventDefault();
      endGesture();
      resolveFloat(false);
      return;
    }

    // Distort/Warp: W = 4-corner distort (2×2 grid). M = mesh warp (3×3 grid).
    if ((e.key === "w" || e.key === "W") && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      warpFromKey(2);
      return;
    }
    if ((e.key === "m" || e.key === "M") && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      warpFromKey(3);
      return;
    }

    // ↑/↓: the row above/below becomes active (as slop-animator). A focused slider or dropdown
    // keeps its own arrow keys, and a lifted selection keeps its layer: Apply draws onto the
    // ACTIVE layer, so switching mid-transform would land it on another one.
    if (
      (e.key === "ArrowUp" || e.key === "ArrowDown") &&
      !selection?.hasFloating &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      target.tagName !== "INPUT" &&
      target.tagName !== "SELECT"
    ) {
      e.preventDefault();
      const next = adjacentRow(layers.tree, layers.activeId, e.key === "ArrowUp" ? "up" : "down");
      if (next !== null) {
        app.layerSelection = []; // ↑/↓ moves the active row; a pick of several rows ends
        layers.activeId = next;
        bumpLayerVersion();
      }
      return;
    }

    // Lowercased: with Caps Lock on the key reads "B", and the tool keys and hold-X did nothing.
    // Not with Ctrl/Cmd, so a Ctrl+Shift combination that fell through doesn't now pick a tool.
    const letter = e.ctrlKey || e.metaKey ? "" : e.key.toLowerCase();
    if (letter === "b") setTool("brush");
    if (letter === "e") setTool("eraser");
    if (letter === "j") setTool("blend");
    if (letter === "s") setTool("select");
    if (letter === "l") {
      setTool("select");
      app.selectShape = "lasso";
    }
    if (letter === "v") setTool("move");
    if (letter === "g") setTool("fill");
    if (letter === "i") setTool("eyedropper");

    // The view stays put under an open press: its next point would map through the new view and
    // the line jump there in a straight chord. (A stroke's settings are fixed at its press.)
    const viewFree = !gesture;
    if (viewFree && (e.key === "r" || e.key === "R")) {
      const step = (15 * Math.PI) / 180;
      viewport.rotateAroundCenter(e.shiftKey ? -step : step);
      updateZoomDisplay();
    }

    if (e.key === "[") {
      app.brushSettings.size = stepSize(app.brushSettings.size, -1);
      debouncedSave();
    }
    if (e.key === "]") {
      app.brushSettings.size = stepSize(app.brushSettings.size, 1);
      debouncedSave();
    }

    if ((e.ctrlKey || e.metaKey) && (e.key === "=" || e.key === "+")) {
      e.preventDefault();
      if (viewFree) viewport.setZoom(viewport.zoom * 1.2);
      updateZoomDisplay();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "-") {
      e.preventDefault();
      if (viewFree) viewport.setZoom(viewport.zoom / 1.2);
      updateZoomDisplay();
    }
    // Plain digits, matching slop-animator's `0` for fit. These were Cmd/Ctrl+0 and +1, which
    // browsers reserve for page-zoom-reset and switch-to-tab-N: they are handled ahead of the page,
    // so preventDefault could not claim them — the app command never ran and the browser did
    // something disruptive instead. No digit shortcuts existed to collide with, and this handler
    // already bails inside INPUT/SELECT.
    if (viewFree && !e.ctrlKey && !e.metaKey && e.key === "0") {
      e.preventDefault();
      resetView();
    }
    if (viewFree && !e.ctrlKey && !e.metaKey && e.key === "1") {
      e.preventDefault();
      resetTo100Percent();
    }

    // Hold X for temporary eraser
    if (letter === "x" && !e.repeat && !toolBeforeEraser && app.currentTool !== "eraser") {
      toolBeforeEraser = app.currentTool;
      setTool("eraser");
    }

    // Space for pan. Its default is claimed here and on keyup: Chrome focuses a clicked button, and
    // the keyup of a Space-pan activated it again (an extra Undo, a second Flip). Text fields and
    // dropdowns never get this far (checked above), so typing a space is unaffected.
    if (e.code === "Space") e.preventDefault();
    if (e.code === "Space" && !spaceHeld) {
      spaceHeld = true;
      if (canvasClipEl) canvasClipEl.style.cursor = "grab";
      hideBrushCursor();
    }
  }

  function handleKeyUp(e: KeyboardEvent) {
    if (selection) selection.shiftHeld = e.shiftKey;
    // Either case: with Shift down by the release the key reads "X", and the eraser stayed on.
    if (e.key.toLowerCase() === "x" && toolBeforeEraser) {
      setTool(toolBeforeEraser, true);
      toolBeforeEraser = null;
    }
    if (e.code === "Space") {
      // Only a Space that panned (see handleKeyDown): in a dialog it must still press its button.
      if (spaceHeld && !isTextEntry(e.target as HTMLElement)) e.preventDefault();
      spaceHeld = false;
      updateCursor();
    }
  }

  // Re-save 3s after the last document change. layerVersion covers layer edits and undo,
  // pixelVersion strokes, fills and clears; the doc size covers a resize.
  $effect(() => {
    void app.layerVersion;
    void app.pixelVersion;
    void app.docWidth;
    void app.docHeight;
    scheduleAutosave();
  });

  function scheduleAutosave() {
    if (!autosaveReady) return;
    autosaveDirty = true;
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(autosaveWhenQuiet, 3000);
  }

  // The tab shows which project is open.
  $effect(() => {
    document.title = `${app.projectName} — slop-paint`;
  });

  // Re-save the settings (they carry the project name) when it is renamed.
  $effect(() => {
    void app.projectName;
    untrack(() => debouncedSave());
  });

  // A backgrounded tab can be killed at any moment (routinely on iPad), so don't wait out the
  // debounce. The write is async, so this shrinks the window rather than closing it.
  $effect(() => {
    const onHide = () => {
      clearTimeout(autosaveTimer);
      flushAutosave();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") onHide();
      else checkBlankOnReturn();
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", checkBlankOnReturn);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", checkBlankOnReturn);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  });

  // --- Init on mount ---
  $effect(() => {
    if (!canvasEl || !selectionOverlayEl || !canvasContainerEl || !canvasClipEl || !workspaceEl)
      return;

    // Use untrack to prevent reactive writes during init from creating circular dependencies.
    // The onChange callback calls bumpLayerVersion() which writes to app.layerVersion —
    // without untrack, this would trigger other effects and exceed max update depth.
    return untrack(() => init());
  });

  /** Fill every area the active layer's outlines enclose, behind the lines (inside the selection, if
   *  there is one). One undo step; says so in the status bar when nothing was filled. */
  function fillAllEnclosed() {
    if (!layers) return;
    const layer = layers.active;
    const why = paintBlock(layer);
    if (why) return flashStatus(why);
    if (layer.ref) return flashStatus(REF_PAINT_REFUSED);
    // Fill enclosed only paints EMPTY interiors, which alpha lock refuses: it could never land.
    if (layer.alphaLock)
      return flashStatus("Alpha lock is on — Fill enclosed only paints empty areas");
    // With Soft, Expand is applied when painting (`fillRegionBehind`), so its edge is feathered;
    // at Soft 0 the region comes back grown in whole pixels, as before.
    const soft = app.fillSettings.softEdge ?? 0;
    const expand = app.fillSettings.expand ?? 0;
    const { region, area } = enclosedFillRegion(layer.canvas, {
      gap: app.fillEnclosedGap,
      expand: soft > 0 ? 0 : expand,
    });
    if (area === 0) {
      return flashStatus(
        "Nothing enclosed — the outline isn't closed (raise Bridge), or it's already filled",
      );
    }
    const before = layers.getSnapshot();
    const color = hexToRgba(app.fillColor, app.fillOpacity);
    if (selection?.state === "selected") {
      // Same as the click fill: paint a temp copy, composite back through the clip.
      const dpr = docDpr();
      const tmp = document.createElement("canvas");
      tmp.width = layer.canvas.width;
      tmp.height = layer.canvas.height;
      const tctx = tmp.getContext("2d", { willReadFrequently: true })!;
      tctx.drawImage(layer.canvas, 0, 0);
      fillRegionBehind(tctx, region, color, soft, soft > 0 ? expand : 0);
      layer.ctx.save();
      try {
        selection.applyClip(layer.ctx);
        layer.ctx.globalCompositeOperation = "copy";
        layer.ctx.drawImage(tmp, 0, 0, tmp.width / dpr, tmp.height / dpr);
      } finally {
        layer.ctx.restore();
      }
    } else {
      fillRegionBehind(layer.ctx, region, color, soft, soft > 0 ? expand : 0);
    }
    if (!pushPixelEdit(layers, layer, before)) {
      return flashStatus("Nothing filled — the enclosed areas are outside the selection");
    }
    layers.composite();
    bumpPixelVersion(layer.id);
  }

  // --- Outline tool (from slop-animator) ---
  // The preview is written INTO the active layer and re-derived from the snapshot on every knob
  // change, so what you see is the real compositor's output (layer and group opacity). Apply keeps
  // it as one undo step; Cancel puts the snapshot back.
  let outlineLayer: Layer | null = null;
  let outlineBefore: ImageData | null = null; // the WHOLE layer, for Cancel and the undo entry
  // Everything below works on `outlineRect` only: the ink's bounds grown by `OUTLINE_MARGIN`, the
  // furthest the band can reach, so a small drawing on a big canvas doesn't pay for the full size.
  let outlineRect: { x: number; y: number; w: number; h: number } | null = null; // device px
  let outlineSrc: ImageData | null = null; // outlineBefore cut to outlineRect
  let outlineAlpha: Uint8Array | null = null; // alpha plane of outlineSrc
  let outlineField: Float32Array | null = null; // depends on the ART only — once per entry
  let outlineDepth: Float32Array | null = null; // localDepth of the field — once per entry
  let outlineCov: Uint8ClampedArray | null = null; // coverage buffer, reused across previews
  // RGBA of outlineSrc with its colour bled outward (`bleedColor`); only its alpha changes per preview
  let outlinePreviewImg: ImageData | null = null;
  let outlineNoise: OutlineNoisePlanes | null = null; // depends on the seed only
  let outlineNoiseSeed: number | null = null;
  /** Holds the region's outline when a marquee clips the write: `putImageData` ignores clip paths,
   *  so the clipped path has to arrive by `drawImage`. */
  let outlineScratch: HTMLCanvasElement | null = null;
  let outlineRaf = 0;
  /** The alpha lock the preview was drawn under, so toggling it redraws the preview. */
  let outlinePreviewLock = false;

  function outlineActive(): boolean {
    return outlineBefore !== null;
  }

  function enterOutline() {
    // Re-entry while a preview is live must no-op: snapshotting now would capture the PREVIEW, and
    // Cancel would then restore an outline instead of the original art.
    if (outlineActive() || !layers) return;
    const layer = layers.active;
    if (layers.activeIsGroup) return flashStatus(GROUP_SELECTED);
    if (layers.isLocked(layer)) return flashStatus("Layer is locked — nothing to outline");
    if (layer.ref) return flashStatus(REF_PAINT_REFUSED);
    if (layers.isHidden(layer)) return flashStatus("Layer is hidden — show it to outline it");
    const cw = layer.canvas.width,
      ch = layer.canvas.height;
    const before = layer.ctx.getImageData(0, 0, cw, ch);
    const ink = alphaBounds(before.data, cw, ch);
    if (!ink) return flashStatus("Nothing to outline — this layer is empty");
    const x0 = Math.max(0, ink.x - OUTLINE_MARGIN),
      y0 = Math.max(0, ink.y - OUTLINE_MARGIN);
    const x1 = Math.min(cw, ink.x + ink.w + OUTLINE_MARGIN),
      y1 = Math.min(ch, ink.y + ink.h + OUTLINE_MARGIN);
    outlineLayer = layer;
    outlineBefore = before;
    outlineRect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    outlineSrc = layer.ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
    app.outlineActive = true;
    refreshOutlinePreview();
  }

  /** Coalesced to one animation frame: a slider drag fires an input per pointer event, and each
   *  preview is a pass over the whole region. */
  function scheduleOutlinePreview() {
    if (outlineRaf) return;
    outlineRaf = requestAnimationFrame(() => {
      outlineRaf = 0;
      refreshOutlinePreview();
    });
  }

  function refreshOutlinePreview() {
    const layer = outlineLayer,
      src = outlineSrc,
      r = outlineRect;
    if (!layer || !src || !r || !layers) return;
    const { w, h } = r;
    const ctx = layer.ctx;
    if (!outlineAlpha) {
      outlineAlpha = new Uint8Array(w * h);
      for (let i = 0, p = 3; i < outlineAlpha.length; i++, p += 4) outlineAlpha[i] = src.data[p];
    }
    const alpha = outlineAlpha;
    outlineField ??= signedDistanceField(alpha, w, h);
    outlineDepth ??= localDepth(outlineField, w, h);
    // Sampled at CANVAS coordinates, so the region's cut does not move the wobble.
    if (outlineNoise === null || outlineNoiseSeed !== app.outline.seed) {
      outlineNoise = buildNoisePlanes(w, h, app.outline.seed, r.x, r.y);
      outlineNoiseSeed = app.outline.seed;
    }
    outlineCov ??= new Uint8ClampedArray(w * h);
    const cov = outlineMask(
      alpha,
      w,
      h,
      { ...app.outline },
      outlineField,
      outlineNoise,
      outlineDepth,
      outlineCov,
    );
    // Only alpha changes, so coloured art keeps its colour — bled outward first, because an outward
    // wobble lands on transparent pixels whose stored RGB is black.
    outlinePreviewImg ??= new ImageData(bleedColor(src.data, w, h), w, h);
    const next = outlinePreviewImg;
    // Alpha lock: the outline may hollow the art but never put ink where there was none.
    const lock = layer.alphaLock;
    outlinePreviewLock = lock;
    for (let i = 0, p = 3; i < cov.length; i++, p += 4)
      next.data[p] = lock ? Math.min(cov[i], alpha[i]) : cov[i];
    // A marquee clips the WRITE, not the maths: the field is built from the whole drawing, so where
    // the line meets the cut it is simply truncated — no line is drawn along the marquee itself.
    if (selection?.state === "selected") {
      const dpr = docDpr();
      ctx.putImageData(src, r.x, r.y); // outside the marquee nothing changes
      if (!outlineScratch) {
        outlineScratch = document.createElement("canvas");
        outlineScratch.width = w;
        outlineScratch.height = h;
      }
      outlineScratch.getContext("2d")!.putImageData(next, 0, 0);
      ctx.save();
      try {
        selection.applyClip(ctx); // layer.ctx carries the dpr transform applyClip expects
        // Inside the marquee the outline REPLACES the art: drawing over it would leave the solid
        // fill showing through the hollowed middle. One `copy`, as the fill does: a clearRect and
        // then a draw both took the clip's antialiased edge, leaving a notch along the marquee
        // (the art there came out at c·outline + (1 − c)²·art). `copy` also clears what lies in
        // the marquee outside the region — transparent anyway, the region holding all the ink.
        ctx.globalCompositeOperation = "copy";
        ctx.drawImage(outlineScratch, r.x / dpr, r.y / dpr, w / dpr, h / dpr);
      } finally {
        ctx.restore();
      }
    } else {
      ctx.putImageData(next, r.x, r.y);
    }
    // Only the region changed (device px; a marquee's write stays inside it too).
    const dpr = docDpr();
    layers.composite({
      x0: r.x / dpr,
      y0: r.y / dpr,
      x1: (r.x + r.w) / dpr,
      y1: (r.y + r.h) / dpr,
    });
  }

  function applyOutline() {
    const layer = outlineLayer,
      before = outlineBefore;
    if (!layer || !before || !layers) return;
    if (outlineRaf) {
      cancelAnimationFrame(outlineRaf);
      outlineRaf = 0;
      refreshOutlinePreview(); // the pending frame's settings are the ones being applied
    }
    clearOutline();
    // A shape thinner than the line stays solid, so an outline can change nothing: no empty step.
    if (pushPixelEdit(layers, layer, before)) {
      bumpLayerVersion();
    } else {
      flashStatus("Nothing changed — the shapes are thinner than the line");
    }
    if (app.currentTool === "outline") setTool(toolBeforeOutline, true); // one-shot: hand the tool back
  }

  /** Put the art back. `handBack` returns to the tool Outline was entered from; setTool passes
   *  false, being mid-switch already. */
  function cancelOutline(handBack = true) {
    if (outlineLayer && outlineBefore) outlineLayer.ctx.putImageData(outlineBefore, 0, 0);
    clearOutline();
    layers?.composite();
    touchAllThumbs(); // a rebuild during the preview may have kept a thumbnail of it
    if (handBack && app.currentTool === "outline") setTool(toolBeforeOutline, true);
  }

  function clearOutline() {
    if (outlineRaf) {
      cancelAnimationFrame(outlineRaf);
      outlineRaf = 0;
    }
    outlineLayer = null;
    outlineBefore = null;
    outlineRect = null;
    outlineSrc = null;
    outlineAlpha = null;
    outlineField = null;
    outlineDepth = null;
    outlineCov = null;
    outlinePreviewImg = null;
    outlineNoise = null;
    outlineNoiseSeed = null;
    outlineScratch = null;
    app.outlineActive = false;
  }

  // A knob change re-derives the preview from the untouched snapshot, once per frame.
  $effect(() => {
    void app.outline.thickness;
    void app.outline.wobble;
    void app.outline.variation;
    void app.outline.seed;
    if (untrack(outlineActive)) scheduleOutlinePreview();
  });

  // Selecting a reference layer switches to Select (its row holds Free transform, Flip and Keep
  // proportions); selecting away hands the tool back (`ref-tool.ts`, as slop-animator). Every way
  // the active layer changes (a tap, ↑/↓, undo, an import, an opened file) lands here; the latch
  // acts on a CHANGE only, so a tool picked while on a reference stays picked.
  let lastOnRef = false;
  let toolBeforeRef: Tool | null = null;
  $effect(() => {
    void app.layerVersion;
    const onRef = layersReady && !!layers.activeRef;
    untrack(() => {
      if (onRef === lastOnRef) return;
      lastOnRef = onRef;
      const next = refFocusChange<Tool>(onRef, app.currentTool, toolBeforeRef, "brush");
      toolBeforeRef = next.before;
      if (next.tool !== app.currentTool) setTool(next.tool);
    });
  });

  // A reference's handles follow the active layer (see syncRefHandles). Selection changes too: a
  // Select all or Esc clears the handles, and they come straight back. And the tool (2026-10-02):
  // Move hides them, as a drag there moves the whole layer — without this, switching between Move
  // and Select left them up under Move and missing under Select until the layers next changed.
  $effect(() => {
    void app.layerVersion;
    void app.selectionVersion;
    void app.currentTool;
    untrack(syncRefHandles);
  });

  // A float belongs to the layer it came from, as the Outline preview below does: selecting another
  // layer applies it THERE first — as switching tools does — instead of Apply later dropping it on
  // whichever layer is active by then (moving pixels between layers is Cut and Paste). Leaving a
  // float without Apply or Cancel applies it, because Apply can be undone and Cancel can't; only an
  // explicit Esc / ✗ / undo discards it, or its layer being deleted (nowhere left to apply it).
  $effect(() => {
    void app.layerVersion;
    untrack(() => {
      if (!selection?.hasFloating || !floatLayer || layers.activeId === floatLayer.id) return;
      if (!layers.findLayer(floatLayer.id)) return selection.cancel();
      // Said out loud, so the switch doesn't apply it silently (undo takes it back).
      const name = floatLayer.name;
      if (gesture?.kind === "select") endGesture(); // a drag on the float ends with it
      selection.commit();
      flashStatus(`Applied the transform to ${name} — undo to take it back`);
    });
  });

  // The preview belongs to the layer it started on: selecting another layer (which add, duplicate
  // and merge also do), locking or hiding this one cancels it rather than leaving it baked in, as
  // Outline refuses a locked or hidden layer to begin with. Alpha lock redraws it under the new rule
  // (Apply keeps the last preview, which could put ink where alpha lock forbids it).
  $effect(() => {
    void app.layerVersion;
    untrack(() => {
      if (!outlineLayer) return;
      if (
        layers.activeId !== outlineLayer.id ||
        layers.isLocked(outlineLayer) ||
        layers.isHidden(outlineLayer)
      ) {
        cancelOutline();
      } else if (outlineLayer.alphaLock !== outlinePreviewLock) {
        scheduleOutlinePreview();
      }
    });
  });

  // The PAGE must never scroll — `app.css` pins `#app` so it cannot be dragged. iOS can still shift it
  // to reveal a focused text field above the on-screen keyboard (the text dialog, a layer rename, the
  // dialogs' number fields), and does not always shift it back: the app ends up pushed up with blank
  // space below. Snap it back when focus leaves a field, when the visual viewport resizes (the
  // keyboard opening or closing), and on the page's own `scroll` — Chrome for iPad scrolls it a moment
  // AFTER the first two have fired. A no-op wherever the page is already at 0 (always on desktop);
  // element scrollers (the layer list) don't fire `scroll` on window, so they're never touched.
  // Ported from slop-animator (its CLAUDE.md gotcha #15): this undoes the real page scroll, but NOT
  // Chrome for iPad's leftover shift after the keyboard, which lives in Chrome's native view out of
  // the page's reach — there Safari, or the Home Screen app, is the way out.
  $effect(() => {
    const resetPageScroll = () => {
      if (window.scrollY !== 0 || (document.scrollingElement?.scrollTop ?? 0) !== 0)
        window.scrollTo(0, 0);
    };
    const onFocusOut = () => requestAnimationFrame(resetPageScroll);
    document.addEventListener("focusout", onFocusOut);
    window.visualViewport?.addEventListener("resize", resetPageScroll);
    window.addEventListener("scroll", resetPageScroll, { passive: true });
    return () => {
      document.removeEventListener("focusout", onFocusOut);
      window.visualViewport?.removeEventListener("resize", resetPageScroll);
      window.removeEventListener("scroll", resetPageScroll);
    };
  });

  // iPad shows no tooltips, so a control's `title` goes to the status bar: on hover (desktop) and
  // on press (touch), read from the nearest ancestor that has one.
  // A `pointerover` resolving to the SAME element as the last write is ignored: pointer capture
  // (the canvas takes it on every press) fires boundary `pointerover`s that would otherwise clear a
  // message the press's own action just wrote. A `pointerdown` always writes, so pressing the
  // canvas still clears a stale hint. (From slop-animator.)
  let hintSource: Element | null = null;
  function onPointerHint(e: PointerEvent) {
    const el = (e.target as Element | null)?.closest("[title]") ?? null;
    if (e.type === "pointerover" && el === hintSource) return;
    hintSource = el;
    app.statusHint = el?.getAttribute("title") ?? "";
  }

  /** Mirror the selection. A plain selection is lifted first (same as Free transform), so the flip
   *  shows as a float with handles; lift + commit stay one undo step. */
  function flipSelection(axis: "h" | "v") {
    if (!selection) return;
    endGesture();
    if (layers.activeRef) {
      if (!refTransform) return enterFreeTransform(); // says why there are no handles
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

  function toggleKeepProportions() {
    app.keepProportions = !app.keepProportions;
    debouncedSave();
  }

  // Selection reads this at drag time; the toggle lives in app state so it persists.
  $effect(() => {
    if (selection) selection.keepProportions = app.keepProportions;
  });

  // --- Autosave (IndexedDB, one slot, the project as a PSD) ---
  // The gate stays shut until the startup restore has settled: until then `layers` holds the blank
  // startup document, and a save landing mid-restore would overwrite the user's work with it.
  let autosaveReady = false;
  let startupFailed = false;
  let autosaveDirty = false;
  let autosaveTimer: ReturnType<typeof setTimeout>;

  // Encoding the PSD blocks the page — 0.5–0.9 s on a Mac for a 1920×1080 document at dpr 2 with five
  // layers, several times that on iPad — and pen events that arrive meanwhile are lost: the stroke
  // jumped a straight chord across the gap. The 3 s timer counts from a stroke's END, so the next
  // stroke was usually under way when it fired, about two seconds in. So the save waits while any
  // pointer is pressed and until AUTOSAVE_QUIET_MS after the last one lifts. (The hide-flush below
  // still saves at once: nobody is drawing on a hidden tab.)
  const AUTOSAVE_QUIET_MS = 1500;
  /** A pressed pointer that has sent nothing for this long is taken as lifted: an `up` that was
   *  somehow missed must not hold the autosave off for good. (A moving pen reports constantly.) */
  const POINTER_STALE_MS = 5000;
  const pointersDown = new Map<number, number>(); // id → when it last reported
  let lastPointerUp = 0;
  $effect(() => {
    const seen = (e: PointerEvent) => {
      if (e.type === "pointerdown" || pointersDown.has(e.pointerId)) {
        pointersDown.set(e.pointerId, performance.now());
      }
    };
    const up = (e: PointerEvent) => {
      pointersDown.delete(e.pointerId);
      lastPointerUp = performance.now();
    };
    window.addEventListener("pointerdown", seen, true);
    window.addEventListener("pointermove", seen, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      window.removeEventListener("pointerdown", seen, true);
      window.removeEventListener("pointermove", seen, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
  });

  /** The timed autosave: now if nobody is drawing, else as soon as they've stopped for a moment. */
  function autosaveWhenQuiet() {
    const now = performance.now();
    for (const [id, at] of pointersDown) if (now - at > POINTER_STALE_MS) pointersDown.delete(id);
    const wait =
      pointersDown.size > 0 ? AUTOSAVE_QUIET_MS : lastPointerUp + AUTOSAVE_QUIET_MS - now;
    if (wait > 0) {
      clearTimeout(autosaveTimer);
      autosaveTimer = setTimeout(autosaveWhenQuiet, wait);
      return;
    }
    flushAutosave();
  }

  function flushAutosave(outgoing = false): Promise<boolean> {
    if (!autosaveReady || !autosaveDirty || !layers || (replacing && !outgoing)) return pendingSave;
    // The text dialog previews into its layer with no undo step until OK, and an empty text
    // previews an empty layer: the guard took that for a blanking (its dialog opened under the
    // text one). Saved once it closes — the text dialog's OK and Cancel bump the layer version,
    // which schedules the save; the filter dialog's close re-arms it (`endFilter`).
    if (textDialog || filterDialog) return Promise.resolve(false); // (the filter dialog previews the same way)
    // Paused over blank layers (the dialog closed without a choice): say so again at each save it
    // skips — a later status message had wiped the first notice, and work went unsaved silently.
    if (autosaveHalted) {
      flashStatus(AUTOSAVE_PAUSED, 0);
      return Promise.resolve(false);
    }
    const inked = inkedLayerIds();
    if (blankedSince(inked)) {
      haltForBlankLayers();
      return Promise.resolve(false);
    }
    autosaveDirty = false;
    let buffer: ArrayBuffer;
    try {
      buffer = withPendingResolved(() => psdBuffer(layers, false));
    } catch (e) {
      // Said, as a failed write is (below): it went only to the console, which an iPad hasn't got.
      autosaveDirty = true;
      console.error("autosave encode failed", e);
      autosaveFailing(e);
      return Promise.resolve(false);
    }
    inkedAtSave = inked;
    historyAtSave = history.layerChanges;
    const meta = {
      savedAt: Date.now(),
      projectName: app.projectName,
      layerCount: layers.flatLayers().length,
      inkedCount: inked.size,
    };
    pendingSave = saveAutosave(buffer, meta).then(
      () => {
        clearSticky("Autosave is failing");
        return true;
      },
      (e) => {
        // Keep it dirty so the next change or the hide-flush retries, and SAY so: a silent
        // failure (iPad quota, a stale tab after a deploy) lets hours of work look saved.
        autosaveDirty = true;
        console.error("autosave failed", e);
        autosaveFailing(e);
        return false;
      },
    );
    return pendingSave;
  }

  /** A lasting "Autosave is failing" (cleared by the next save that works). */
  function autosaveFailing(e: unknown) {
    clearSticky("Autosave is failing"); // one at a time, with the latest reason
    flashStatus(
      `Autosave is failing (${e instanceof Error ? e.message : String(e)}) — use File ▸ Save so this work isn't lost.`,
      0,
    );
  }

  /** Restore the autosaved project, if any. Returns false when the restore failed (autosave then
   *  stays off for the session rather than overwriting the stored copy with a blank document). */
  async function restoreAutosave(): Promise<boolean> {
    const doc = docGeneration;
    try {
      const buffer = await loadAutosave();
      // The app takes input while the copy is read: work begun meanwhile (a stroke, New, Open)
      // isn't replaced by it. The stored copy becomes a checkpoint before autosave takes its slot.
      if (
        buffer &&
        (replacing || gesture || history.canUndo || history.canRedo || doc !== docGeneration)
      ) {
        await setLatestAside("checkpoint");
        flashStatus(
          "Kept what you just started — the autosaved drawing is in File ▸ Restore autosave…",
          10000,
        );
      } else if (buffer) {
        loadAutosaveBuffer(buffer);
      } else markSaved();
      return true;
    } catch (e) {
      console.error("autosave restore failed", e);
      flashStatus(
        `Couldn't load your autosaved work (${e instanceof Error ? e.message : String(e)}). Autosave is off so the saved copy isn't overwritten — reload to retry, or use File ▸ Open.`,
        0,
      );
      return false;
    }
  }

  /** Make an autosaved PSD the document (startup, or File ▸ Restore autosave…). False when the
   *  device refused some layers' memory: autosave is paused then (see `markResampled`). */
  function loadAutosaveBuffer(buffer: ArrayBuffer): boolean {
    if (!layers) return false;
    const dpr = docDpr();
    endGesture(); // a press still down finishes on the old document, not the new one
    const { width, height } = loadPsd(buffer, layers, dpr, bumpLayerVersion, refDecodeFailed);
    if (outlineActive()) cancelOutline();
    protectedSource = null;
    docFile = null; // it may not match the file the document came from
    docGeneration++;
    history.clear(); // restored document: nothing from this session to undo
    app.docWidth = width;
    app.docHeight = height;
    layers.docWidth = width;
    layers.docHeight = height;
    resizeCanvas();
    layers.composite();
    bumpLayerVersion();
    fitDocumentInView();
    return markResampled();
  }

  // --- Blank layers guard ---
  // An iPad reclaims a backgrounded page's image memory: a 40-layer document came back with every
  // layer still listed and every one EMPTY, and the next autosave would have replaced the only
  // stored copy with that. So each autosave, and each return from the background, first checks
  // whether layers lost all their pixels with no undo step to explain it (`looksBlanked`); if so,
  // autosave pauses and the restore dialog opens.
  let inkedAtSave = new Set<number>(); // layers with pixels at the last save (or restore)
  let historyAtSave = 0; // history.layerChanges then: how many layers undo steps changed since
  let autosaveHalted = false;
  let haltCount = 0; // pauses so far: what `keepOutgoing` resumes is the pause it saw
  const AUTOSAVE_PAUSED =
    "Your layers went blank — autosave is paused so the saved copy is kept. File ▸ Restore autosave… brings it back, or keep the blank layers there.";
  let restoreDialog = $state<{ blanked: boolean; entries: AutosaveEntry[] } | null>(null);
  let probeCanvas: HTMLCanvasElement | null = null;

  /** Ids of the layers that have any pixels. Each is drawn into a small probe (high-quality
   *  downscaling averages, so a thin line still leaves some alpha) rather than read whole. */
  function inkedLayerIds(): Set<number> {
    // A live Outline preview is taken back out for the probe. A lifted float's layer isn't
    // settled until Apply (an undo step) or Cancel (none), so it counts as it did at the last save
    // (`carryPendingLayer`): probed with the float drawn in, a paste on an empty layer was saved as
    // inked and its Esc looked like a blanking, and a layer's whole content floating off the page
    // read as emptied.
    const floating = selection?.hasFloating && layers ? (floatLayer ?? layers.active).id : null;
    return carryPendingLayer(withPendingResolved(probeInked), inkedAtSave, floating);
  }

  function probeInked(): Set<number> {
    const out = new Set<number>();
    if (!layers) return out;
    const { width: W, height: H } = probeSize(app.docWidth, app.docHeight);
    probeCanvas ??= document.createElement("canvas");
    probeCanvas.width = W;
    probeCanvas.height = H;
    const ctx = probeCanvas.getContext("2d", { willReadFrequently: true })!;
    ctx.imageSmoothingQuality = "high";
    for (const layer of layers.flatLayers()) {
      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(layer.canvas, 0, 0, W, H);
      const d = ctx.getImageData(0, 0, W, H).data;
      for (let i = 3; i < d.length; i += 4) {
        if (d[i]) {
          out.add(layer.id);
          break;
        }
      }
    }
    return out;
  }

  /** The document now counts as saved in this state: the guard compares against it. */
  function markSaved() {
    inkedAtSave = inkedLayerIds();
    historyAtSave = history.layerChanges;
  }

  /** After every layer was made anew — Resize, Sharp layers, and a document loaded (New, Open, a
   *  restore): a new baseline for the guard — unless the device refused some of the new canvases
   *  (`unbackedLayerCount`: they came out empty, with no error), when the baseline would let the
   *  next autosave replace the stored drawing with them. Then autosave pauses and the restore
   *  dialog opens, as for layers blanked in the background. Whether every layer got its memory. */
  function markResampled(): boolean {
    const lost = layers?.unbackedLayerCount() ?? 0;
    if (!lost) {
      markSaved();
      return true;
    }
    haltForBlankLayers();
    flashStatus(
      `The device ran out of memory for ${lost} layer${lost > 1 ? "s" : ""} — ${lost > 1 ? "they are" : "it is"} empty now`,
      15000,
    );
    return false;
  }

  function blankedSince(inked: Set<number>): boolean {
    if (!layers) return false;
    const existing = new Set(layers.flatLayers().map((l) => l.id));
    return looksBlanked(inkedAtSave, inked, existing, history.layerChanges - historyAtSave);
  }

  function haltForBlankLayers() {
    autosaveHalted = true;
    haltCount++;
    clearTimeout(autosaveTimer);
    flashStatus(AUTOSAVE_PAUSED, 0);
    void openRestoreDialog(true);
  }

  // Dev builds only: blank every layer's pixels, as the iPad does, to try the guard on a desktop.
  if (import.meta.env.DEV) {
    (window as unknown as { slopBlankLayers: () => void }).slopBlankLayers = () => {
      for (const layer of layers?.flatLayers() ?? []) {
        layer.ctx.save();
        layer.ctx.resetTransform();
        layer.ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
        layer.ctx.restore();
      }
      layers?.composite();
    };
  }

  function replacementFailed(e: unknown) {
    flashStatus(
      `Kept the current drawing — ${e instanceof Error ? e.message : String(e)}. Save it manually and retry.`,
      10000,
    );
  }

  /** Do not swap or clear history until both the write and the checkpoint committed.
   * Keep the workspace inert across the asynchronous boundary so no edits slip in. */
  async function keepOutgoing(clear = false) {
    if (replacing) throw new Error("another document change is in progress");
    replacing = true;
    try {
      endGesture();
      await startupDone;
      if (startupFailed) {
        await setLatestAside("checkpoint");
        startupFailed = false;
        autosaveReady = true;
        clearSticky("Couldn't load your autosaved work");
        // The failed startup copy is safe now. Do not save an untouched startup page over it.
        if (!history.canUndo && !history.canRedo && !selection?.hasFloating) return;
        autosaveDirty = true;
      }
      const blank = autosaveHalted || blankedSince(inkedLayerIds());
      if (!blank && !(await flushAutosave(true)))
        throw new Error("could not save the current drawing");
      const pause = haltCount;
      await setLatestAside(blank ? "kept" : "checkpoint", clear);
      if (autosaveHalted && pause === haltCount) {
        autosaveHalted = false;
        clearSticky(AUTOSAVE_PAUSED);
      }
    } finally {
      replacing = false;
    }
  }

  /** Back from the background: were the layers blanked while away? */
  function checkBlankOnReturn() {
    if (!autosaveReady || autosaveHalted || !layers || textDialog || filterDialog) return; // (see flushAutosave)
    if (blankedSince(inkedLayerIds())) haltForBlankLayers();
  }

  async function openRestoreDialog(blanked: boolean) {
    try {
      restoreDialog = { blanked, entries: await listAutosaves() };
    } catch (e) {
      flashStatus(
        `Couldn't list the autosaves — ${e instanceof Error ? e.message : String(e)}`,
        10000,
      );
    }
  }

  async function restoreAutosaveEntry(entry: AutosaveEntry) {
    if (replacing) return;
    const current = beginOpen();
    try {
      const buffer = await loadAutosave(entry.key);
      if (!current() || replacing) return;
      if (!buffer) throw new Error("that copy is gone");
      // An older copy takes the document's place: the latest (with any unsaved edits; paused over
      // blank layers, the newest good copy) is set aside first, or the next autosave overwrote it
      // — after reading the chosen copy, which may be in the slot this replaces; if that fails,
      // nothing is replaced. A clean document already at Latest needs no extra checkpoint.
      if (entry.key !== LATEST_KEY || !autosaveReady || autosaveDirty || selection?.hasFloating)
        await keepOutgoing();
      if (!current()) return;
      const whole = loadAutosaveBuffer(buffer);
      app.projectName = entry.projectName;
      if (!whole) return; // layers came out empty: paused, with this dialog (`markResampled`)
      autosaveHalted = false;
      clearSticky(AUTOSAVE_PAUSED);
      restoreDialog = null;
      flashStatus(`Restored the copy saved ${new Date(entry.savedAt).toLocaleTimeString()}`, 6000);
    } catch (e) {
      flashStatus(`Couldn't restore — ${e instanceof Error ? e.message : String(e)}`, 10000);
    }
  }

  /** The user keeps the blank layers: set the last good copy aside, where autosave can't reach it,
   *  and resume. */
  async function keepBlankLayers() {
    try {
      await keepLatestAutosave();
    } catch (e) {
      flashStatus(
        `Couldn't set the saved copy aside — ${e instanceof Error ? e.message : String(e)}`,
        0,
      );
      return; // stay paused: resuming now could overwrite the only good copy
    }
    markSaved();
    autosaveHalted = false;
    clearSticky(AUTOSAVE_PAUSED);
    restoreDialog = null;
    flashStatus("Autosave is back on — the earlier copy stays in File ▸ Restore autosave…", 8000);
  }

  // Image memory the layers take, shown in the Document menu. On iPad a document over the limit
  // gets a warning: it's what a backgrounded app loses first (see the blank layers guard).
  const onAppleTouch = isAppleTouch(
    navigator.userAgent,
    navigator.platform,
    navigator.maxTouchPoints,
  );
  const memoryUse = $derived.by(() => {
    void app.layerVersion;
    const count = layersReady && layers ? layers.flatLayers().length : 0;
    const bytes = layerMemoryBytes(count, app.docWidth, app.docHeight, docDpr());
    return { text: formatBytes(bytes), warn: onAppleTouch && bytes > IPAD_MEMORY_WARN_BYTES };
  });
  let memoryWarned = false;
  $effect(() => {
    const { warn, text } = memoryUse;
    if (!warn) {
      memoryWarned = false;
      return;
    }
    if (memoryWarned) return;
    memoryWarned = true;
    untrack(() =>
      flashStatus(
        `This document's layers take ~${text} — an iPad may blank them while the app is in the background. Turn off Edit ▸ Settings ▸ Sharp layers, merge layers, or Save to Files often.`,
        12000,
      ),
    );
  });

  // Mirrors of imperative state, so buttons can dim when they would do nothing.
  const undoAvailable = $derived.by(() => {
    void app.historyVersion;
    return history.canUndo;
  });
  const redoAvailable = $derived.by(() => {
    void app.historyVersion;
    return history.canRedo;
  });
  const selectionActive = $derived.by(() => {
    void app.selectionVersion;
    return selection?.state === "selected" && !selection.handlesOnly;
  });
  // Pixels at the layer's physical resolution, plus where they were copied from (doc units).
  // $state.raw so Paste's dimmed state follows a copy (a copy bumps no other version).
  let pixelClipboard: { canvas: HTMLCanvasElement; rect: SelectionRect } | null = $state.raw(null);
  const clipboardFull = $derived(pixelClipboard !== null);
  // The selection's state for the Select/Lasso row (the selection object itself is not reactive).
  // A reference's handles are not a selection: nothing to apply, cancel or clip to.
  const selectionState = $derived.by(() => {
    void app.selectionVersion;
    return selection?.handlesOnly ? "idle" : (selection?.state ?? "idle");
  });
  const warpIsMesh = $derived.by(() => {
    void app.selectionVersion;
    return !!selection && (selection.warpRows !== 2 || selection.warpCols !== 2);
  });
  // Mesh density for row 2's stepper (the grid is always square). A warp drag's release bumps
  // selectionVersion, so `meshUntouched` follows the first bend.
  const meshSize = $derived.by(() => {
    void app.selectionVersion;
    return selection?.warpRows ?? MESH_MIN;
  });
  const meshUntouched = $derived.by(() => {
    void app.selectionVersion;
    return !!selection?.warpUntouched;
  });

  /** Row 2's − / +: a mesh one point finer or coarser a side (coarser only while unbent). */
  function stepMesh(dir: 1 | -1) {
    if (!selection || selectionState !== "warping" || !warpIsMesh) return;
    const why = meshStepBlock(selection.warpRows, dir, selection.warpUntouched);
    if (why) return flashStatus(`Mesh — ${why}`);
    const n = selection.warpRows + dir;
    endGesture(); // a point held by the pen ends where it got to (as W/M do)
    selection.densifyWarp(n, n);
    scheduleComposite();
  }
  const refActive = $derived.by(() => {
    void app.layerVersion;
    void app.selectionVersion;
    return layersReady && !!layers.activeRef;
  });
  // Why the lifting actions (transform, flip, cut, delete) can't act on the active layer, or "".
  const liftBlock = $derived.by(() => {
    void app.layerVersion;
    const layer = layersReady ? layers.active : null;
    if (layersReady && layers.activeIsGroup) return "a group is selected — pick a layer";
    if (layer && layers.isLocked(layer)) return "the layer is locked";
    if (layer?.ref) return "it's a reference — Bake it to edit its pixels";
    if (layer && layers.isHidden(layer)) return "the layer is hidden";
    return "";
  });
  // Copy also takes a float (as shown, transform applied); cut and delete need a plain marquee.
  const canCopy = $derived.by(() => {
    void app.selectionVersion;
    return selection?.state === "selected" || !!selection?.hasFloating;
  });

  // --- Clipboard ---

  /** The selection's pixels, scaled to document (CSS) pixels like the PNG export. */
  function toDocResolution(pixels: HTMLCanvasElement, rect: SelectionRect): HTMLCanvasElement {
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(rect.w));
    out.height = Math.max(1, Math.round(rect.h));
    out.getContext("2d")!.drawImage(pixels, 0, 0, out.width, out.height);
    return out;
  }

  /**
   * Also put the copy on the SYSTEM clipboard as a PNG, so it can be pasted into other apps.
   * Best effort: the internal copy already worked. Safari needs the ClipboardItem built
   * synchronously inside the gesture with a Blob PROMISE (from slop-animator).
   */
  function copyToSystemClipboard(canvas: HTMLCanvasElement) {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return;
    const png = new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png"),
    );
    void navigator.clipboard.write([new ClipboardItem({ "image/png": png })]).catch(() => {});
  }

  function copySelection() {
    if (selection?.hasFloating) return copyFloat();
    if (!selection || selection.state !== "selected" || !selection.rect || !layers) return;
    // A group row has no pixels of its own; the active layer then falls back to the bottom one,
    // and Copy took Background's (2026-10-17 review).
    if (layers.activeIsGroup) return flashStatus(GROUP_SELECTED);
    if (outlineActive()) cancelOutline(); // copy the art, not the preview
    const dpr = docDpr();
    const pixels = selection.copyPixels(layers.active.ctx, dpr);
    if (!pixels) return;
    pixelClipboard = { canvas: pixels, rect: { ...selection.rect } };
    copyToSystemClipboard(toDocResolution(pixels, selection.rect));
  }

  /** Copy the float as it is shown — scaled, rotated or warped — cropped to its bounds. Pasting it
   *  lands next to where it floats. */
  function copyFloat() {
    if (!selection?.hasFloating) return;
    // A mesh's inner points can be dragged past its outer ring, so bound every grid point.
    const pts =
      selection.state === "warping" ? selection.warpGrid.flat() : selection.getScreenBounds();
    if (!pts?.length) return;
    const x0 = Math.floor(Math.min(...pts.map((p) => p.x)));
    const y0 = Math.floor(Math.min(...pts.map((p) => p.y)));
    const x1 = Math.ceil(Math.max(...pts.map((p) => p.x)));
    const y1 = Math.ceil(Math.max(...pts.map((p) => p.y)));
    const rect = { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
    const dpr = docDpr();
    const pixels = document.createElement("canvas");
    pixels.width = Math.round(rect.w * dpr);
    pixels.height = Math.round(rect.h * dpr);
    const ctx = pixels.getContext("2d")!;
    // Layer resolution, like a marquee copy: doc units × dpr, shifted to the crop's corner.
    ctx.setTransform(dpr, 0, 0, dpr, -rect.x * dpr, -rect.y * dpr);
    selection.renderFloatingTo(ctx);
    pixelClipboard = { canvas: pixels, rect };
    copyToSystemClipboard(toDocResolution(pixels, rect));
  }

  function selectAll() {
    if (!selection) return;
    endGesture();
    if (selection.hasFloating) selection.commit(); // as starting a new marquee does
    selection.selectRect({ x: 0, y: 0, w: app.docWidth, h: app.docHeight });
  }

  function deselect() {
    endGesture();
    if (selection?.state === "selected") selection.cancel();
  }

  function deleteSelection() {
    endGesture();
    if (!selection || selection.state !== "selected" || !layers) return;
    if (outlineActive()) cancelOutline();
    const layer = layers.active;
    const why = paintBlock(layer);
    if (why) return flashStatus(why);
    if (layer.ref) return flashStatus(REF_PAINT_REFUSED);
    const dpr = docDpr();
    const before = layers.getSnapshot();
    selection.clearRegion(layer.ctx, dpr);
    selection.cancel(); // drop the marquee
    if (!pushPixelEdit(layers, layer, before)) return;
    layers.composite();
    bumpPixelVersion(layer.id);
  }

  function cutSelection() {
    endGesture();
    // Refused before the copy, for the reasons Delete refuses: the copy used to replace the
    // clipboard and then the delete said no.
    if (selection?.state === "selected" && layers) {
      const why = paintBlock(layers.active) || (layers.active.ref ? REF_PAINT_REFUSED : "");
      if (why) return flashStatus(why);
    }
    copySelection();
    deleteSelection();
  }

  /** The Filter and text dialogs preview INTO the layers with no undo step until OK. A paste or
   *  import is async (a fetched image URL, a decode) and can land while one is open: its snapshot
   *  would hold the preview (a cancelled filter came back with the paste's Cancel) and it cleared
   *  the marquee the filter clips to. It is dropped instead, with this message. */
  const previewDialogOpen = () => !!(filterDialog || textDialog);
  const PASTE_IN_DIALOG = "Not pasted — close the dialog first, then paste again";

  /** Float `pixels` at `rect` on the active layer with transform handles; Enter/Esc resolves it. */
  function startPasteFloat(pixels: HTMLCanvasElement, rect: SelectionRect): boolean {
    if (!selection || !layers) return false;
    if (previewDialogOpen()) return (flashStatus(PASTE_IN_DIALOG), false);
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
    setTool("select");
    if (selection.active) selection.cancel(); // a plain marquee
    preSelectionSnapshot = layers.getSnapshot(); // commit pushes it; cancel restores it (no-op)
    floatLayer = layers.active;
    selection.pasteFloat(pixels, rect);
    return true;
  }

  function pasteInternal(): boolean {
    if (!pixelClipboard) return false;
    const copy = document.createElement("canvas");
    copy.width = pixelClipboard.canvas.width;
    copy.height = pixelClipboard.canvas.height;
    copy.getContext("2d")!.drawImage(pixelClipboard.canvas, 0, 0);
    return startPasteFloat(
      copy,
      placeInternalPaste(pixelClipboard.rect, app.docWidth, app.docHeight),
    );
  }

  async function pasteImageBlob(blob: Blob, doc: number) {
    const bmp = await createImageBitmap(blob);
    try {
      if (doc !== docGeneration || replacing) return;
      if (pixelClipboard && matchesCopy(bmp, pixelClipboard.canvas, pixelClipboard.rect)) {
        pasteInternal();
        return;
      }
    } finally {
      bmp.close();
    }
    // An image from another app is a reference (as in slop-animator), not pixels for this layer.
    await importReferenceFile(blob); // a clipboard file is always "image.png": the layer is "ref"
  }

  /** Paste a clipboard image; one this browser can't decode (an SVG or TIFF fetched from a copied
   *  <img>) falls back to the last copy made here, and says why. Its rejection used to escape every
   *  paste path: no fallback, only the global handler's lasting "Error —". */
  async function pasteClipboardImage(blob: Blob) {
    const doc = docGeneration;
    try {
      await pasteImageBlob(blob, doc);
    } catch (e) {
      if (doc !== docGeneration || replacing) return;
      console.error("pasting the clipboard image failed", e);
      const what = pasteInternal() ? "pasted the last copy made here" : "nothing pasted";
      const why = e instanceof Error ? e.message : String(e);
      flashStatus(`Couldn't read the copied image (${why}) — ${what}`, 10000);
    }
  }

  /** Read an image file (or a pasted one) whole — its bytes go into the PSD as the Smart Object's
   *  embedded original — and add it as a reference. */
  async function importReferenceFile(blob: Blob, fileName?: string) {
    const doc = docGeneration;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (doc !== docGeneration || replacing) return;
    const ext = blob.type.startsWith("image/") ? blob.type.slice(6) : "png";
    const src = await decodeRefSource(bytes, fileName ?? `pasted.${ext}`);
    if (doc !== docGeneration || replacing) {
      if (src.image) src.image.width = 0;
      return;
    }
    importReference(src, fileName);
  }

  /**
   * Add a reference layer just below the active one (under the drawing that traces over it), faint
   * and tagged `[ignore]` so Spine skips it, fitted to the page (1 image px = 1 doc px, scaled down
   * only). It keeps its original, so it can be moved and scaled again later without losing quality;
   * painting on it is refused until it is baked. One undo step; it becomes the active layer, so its
   * handles show at once (see syncRefHandles) — every drag is its own step, nothing to apply.
   */
  function importReference(src: RefSource, fileName?: string) {
    if (!layers || !selection) return;
    if (previewDialogOpen()) return flashStatus(PASTE_IN_DIALOG);
    endGesture();
    if (outlineActive()) cancelOutline();
    if (selection.hasFloating) selection.commit(); // a float belongs to the layer it came from
    const rect = placeExternalImage(src.width, src.height, app.docWidth, app.docHeight);
    let added: Layer | null = null;
    structuralEdit(layers, () => {
      const layer = layers.addLayerBelow(referenceLayerName(fileName));
      layer.opacity = REFERENCE_OPACITY;
      layer.ref = { src, corners: cornersFromRect(rect) };
      layers.renderRef(layer);
      added = layer;
    });
    layers.composite();
    bumpLayerVersion();
    if (added) syncRefHandles();
    flashStatus("Reference added — drag to place it; pick your layer to draw again", 6000);
  }

  // --- Filters (Filter menu) ---
  // One-off, not live: the dialog previews INTO the layers (re-run from a snapshot of each one's
  // ink bounds grown by the filter's reach, once a frame), OK keeps it as one undo step, Cancel
  // puts the regions back. It runs on what Move would take (2026-11-11): the picked rows, else the
  // active layer, or every layer in the active group — locked, hidden and reference layers left
  // out. The rest of the app is `inert` meanwhile and autosave waits, as for the text dialog, so
  // nothing else can touch the layers while it is open.
  let filterDialog = $state<{
    initial: FilterSpec;
    histogram: Float64Array | null;
    scope: string;
  } | null>(null);
  let filterSpec: FilterSpec | null = null;
  /** The last settings of each filter, for the next time it opens (session only). */
  const lastFilterSpecs: Partial<Record<FilterKind, FilterSpec>> = {};
  /** One layer of a filter run. Only its `base` is kept, never the whole layer: a group of 40
   *  full-page layers held whole would be gigabytes on an iPad. */
  type FilterPart = {
    layer: Layer;
    ink: PxRect; // its painted bounds, device px
    base: PxRect; // `filterRect` at the filter's LARGEST reach: all it can ever change
    before: ImageData; // base's pixels from before — Cancel and the undo step
    rect: PxRect | null; // where it runs now (inside base); null: out of the marquee's reach
    src: ImageData | null; // `before` cut to rect
  };
  let filterRun: {
    parts: FilterPart[];
    marquee: PxRect | null; // the marquee's box, device px
    clip: Path2D | null; // the marquee's shape (doc units), taken at open like `marquee`
    lens: Lens; // Spherize's ellipse (layer px): inside the marquee's box, else the document
    shown: string; // the spec the layers show now (JSON), so OK needn't run the same one again
    out: Uint8ClampedArray<ArrayBuffer>; // the filter's output, shared by the parts (grown as needed)
    scratch: HTMLCanvasElement | null; // for a marquee's clipped write (putImageData ignores clips)
  } | null = null;
  let filterRaf = 0;

  /** The layers a filter takes now, or why there are none. One active layer refuses with its
   *  own reason (`paintBlock`); a group or a pick leaves out what can't take it and counts it. */
  function filterTargets(kind: FilterKind): { layers: Layer[]; skipped: string[] } | string {
    const lm = layers!;
    // Colour to alpha only takes alpha away, which alpha lock keeps: it would change nothing.
    const needsAlpha = kind === "colourToAlpha";
    const picks = app.layerSelection.filter((id) => lm.findNode(id));
    if (!app.layerSelecting && picks.length === 0 && !lm.activeIsGroup) {
      const why = paintBlock(lm.active);
      if (why) return why;
      if (lm.active.ref) return REF_PAINT_REFUSED;
      if (needsAlpha && lm.active.alphaLock)
        return `${FILTER_TITLES[kind]} changes only transparency — this layer's alpha is locked`;
      return { layers: [lm.active], skipped: [] };
    }
    const t = moveTargets();
    const out: Layer[] = [];
    let refs = 0,
      alphaLocked = 0;
    for (const id of t.ids) {
      const layer = lm.findLayer(id);
      if (!layer) continue;
      if (layer.ref) refs++;
      else if (needsAlpha && layer.alphaLock) alphaLocked++;
      else out.push(layer);
    }
    const skipped = [
      t.locked && `${t.locked} locked`,
      t.hidden && `${t.hidden} hidden`,
      refs && `${refs} reference${refs > 1 ? "s" : ""}`,
      alphaLocked && `${alphaLocked} alpha-locked`,
    ].filter((x): x is string => !!x);
    if (out.length === 0)
      return skipped.length
        ? `No layer here takes a filter — ${skipped.join(", ")}`
        : "No layers picked";
    return { layers: out, skipped };
  }

  function openFilter(kind: FilterKind) {
    if (!layers || filterDialog || textDialog) return;
    const title = FILTER_TITLES[kind];
    const targets = filterTargets(kind);
    if (typeof targets === "string") return flashStatus(targets);
    if (outlineActive()) cancelOutline();
    endGesture();
    if (selection?.hasFloating) resolveFloat(true); // a float belongs to its layer: apply it first
    const dpr = docDpr();
    let marquee: PxRect | null = null;
    if (selection?.state === "selected" && selection.rect) {
      const r = selection.rect;
      const x0 = Math.floor(r.x * dpr),
        y0 = Math.floor(r.y * dpr);
      marquee = {
        x: x0,
        y: y0,
        w: Math.ceil((r.x + r.w) * dpr) - x0,
        h: Math.ceil((r.y + r.h) * dpr) - y0,
      };
    }
    const initial = lastFilterSpecs[kind] ?? FILTER_DEFAULTS[kind];
    const maxReach = filterMaxReach(kind, dpr);
    const reach = filterReach(initial, dpr);
    const parts: FilterPart[] = [];
    let inked = 0;
    for (const layer of targets.layers) {
      const cw = layer.canvas.width,
        ch = layer.canvas.height;
      // The ink's bounds from strips, then only the region is read. A fill (Grain) and Spherize
      // cover the whole layer, ink or not; the marquee still cuts it (`filterRect`).
      const ink = AREA_FILTERS.has(kind) ? { x: 0, y: 0, w: cw, h: ch } : inkBounds(layer);
      if (!ink) continue;
      inked++;
      const base = filterRect(ink, marquee, cw, ch, maxReach);
      if (!base) continue;
      const before = layer.ctx.getImageData(base.x, base.y, base.w, base.h);
      const rect = filterRect(ink, marquee, cw, ch, reach);
      parts.push({
        layer,
        ink,
        base,
        before,
        rect,
        src: rect && cutFrom(before, base, rect),
      });
    }
    if (parts.length === 0 || !parts.some((p) => p.rect)) {
      const what = targets.layers.length > 1 ? "these layers are" : "this layer is";
      return flashStatus(
        inked
          ? `Nothing to apply ${title} to inside the selection`
          : `Nothing to apply ${title} to — ${what} empty`,
      );
    }
    // The ellipse inside the marquee's box (a lasso's too), else inside the page.
    const box = marquee ? selection!.rect! : { x: 0, y: 0, w: app.docWidth, h: app.docHeight };
    filterRun = {
      parts,
      marquee,
      clip: marquee ? selection!.clipPath() : null,
      lens: {
        cx: (box.x + box.w / 2) * dpr,
        cy: (box.y + box.h / 2) * dpr,
        rx: (box.w / 2) * dpr,
        ry: (box.h / 2) * dpr,
      },
      shown: "",
      out: new Uint8ClampedArray(0),
      scratch: null,
    };
    filterSpec = initial;
    let histogram: Float64Array | null = null;
    if (kind === "levels") {
      histogram = new Float64Array(256);
      for (const p of parts) {
        const h = lumaHistogram(p.before.data);
        for (let i = 0; i < 256; i++) histogram[i] += h[i];
      }
    }
    const n = parts.length;
    const scope =
      n > 1 || targets.skipped.length
        ? `${n} layer${n > 1 ? "s" : ""}${targets.skipped.length ? ` (left out: ${targets.skipped.join(", ")})` : ""}`
        : "";
    filterDialog = { initial, histogram, scope };
  }

  /** `r` (layer px) cut out of `img`, whose top left lies at `at` on the layer. */
  function cropImage(img: ImageData, at: { x: number; y: number }, r: PxRect): ImageData {
    const local = { x: r.x - at.x, y: r.y - at.y, w: r.w, h: r.h };
    return new ImageData(cropPixels(img.data, img.width, local), r.w, r.h);
  }

  /** `before` (whose top left is `base`) cut to `rect`, or `before` itself when they are the same
   *  area — always so for a filter of a fixed reach — rather than a second copy of it (only read). */
  const cutFrom = (before: ImageData, base: PxRect, rect: PxRect) =>
    sameRect(base, rect) ? before : cropImage(before, base, rect);

  /** A layer's painted bounds (canvas px), read in strips of rows, never whole (`stripBounds`). */
  function inkBounds(layer: Layer): PxRect | null {
    const w = layer.canvas.width;
    return stripBounds(
      (y, rows) => layer.ctx.getImageData(0, y, w, rows).data,
      w,
      layer.canvas.height,
    );
  }

  /** Coalesced to one animation frame: a slider fires an input per pointer event. */
  function scheduleFilterPreview() {
    if (filterRaf) return;
    filterRaf = requestAnimationFrame(() => {
      filterRaf = 0;
      refreshFilterPreview();
    });
  }

  function refreshFilterPreview() {
    const run = filterRun,
      spec = filterSpec;
    if (!run || !spec || !layers) return;
    const dpr = docDpr();
    const reach = filterReach(spec, dpr);
    let dirty: PxRect | null = null;
    const touch = (r: PxRect) => {
      if (!dirty) dirty = { ...r };
      else {
        const x1 = Math.max(dirty.x + dirty.w, r.x + r.w),
          y1 = Math.max(dirty.y + dirty.h, r.y + r.h);
        dirty.x = Math.min(dirty.x, r.x);
        dirty.y = Math.min(dirty.y, r.y);
        dirty.w = x1 - dirty.x;
        dirty.h = y1 - dirty.y;
      }
    };
    // The blur's reach follows its radius: a bigger one works on a bigger area. Put the old area
    // back first, so a smaller radius leaves nothing of a bigger one's spread behind.
    for (const part of run.parts) {
      const cw = part.layer.canvas.width,
        ch = part.layer.canvas.height;
      const want = filterRect(part.ink, run.marquee, cw, ch, reach);
      if (sameRect(want, part.rect)) continue;
      const was = part.rect;
      if (was) {
        const b = part.base;
        part.layer.ctx.putImageData(part.before, b.x, b.y, was.x - b.x, was.y - b.y, was.w, was.h);
        touch(was);
      }
      part.rect = want;
      part.src = want && cutFrom(part.before, part.base, want);
    }
    run.shown = JSON.stringify(spec);
    const live = run.parts.filter((p) => p.rect && p.src);
    const shared = {
      ...filterShared(
        spec,
        live.map((p) => p.src!.data),
      ),
      lens: run.lens,
    };
    for (const part of live) {
      const r = part.rect!,
        src = part.src!;
      const n = r.w * r.h * 4;
      if (run.out.length < n) run.out = new Uint8ClampedArray(n);
      const out = new ImageData(new Uint8ClampedArray(run.out.buffer, 0, n), r.w, r.h);
      applyFilter(src.data, out.data, r.w, r.h, r.x, r.y, spec, dpr, part.layer.alphaLock, shared);
      const ctx = part.layer.ctx;
      // The marquee as it was at open (`run.clip`), like the areas worked out from it: the live
      // one could have gone or changed since, and a write without the clip spread past it.
      if (run.clip) {
        // As Outline: outside the marquee nothing changes, inside the result REPLACES the art in
        // one `copy` (the region holds all the ink there, so what `copy` clears beyond it was
        // empty).
        ctx.putImageData(src, r.x, r.y);
        const sc = (run.scratch ??= document.createElement("canvas"));
        if (sc.width !== r.w || sc.height !== r.h) {
          sc.width = r.w;
          sc.height = r.h;
        }
        sc.getContext("2d")!.putImageData(out, 0, 0);
        ctx.save();
        try {
          ctx.clip(run.clip);
          ctx.globalCompositeOperation = "copy";
          ctx.drawImage(sc, r.x / dpr, r.y / dpr, r.w / dpr, r.h / dpr);
        } finally {
          ctx.restore();
        }
      } else {
        ctx.putImageData(out, r.x, r.y);
      }
      touch(r);
    }
    const d = dirty as PxRect | null;
    if (d)
      layers.composite({
        x0: d.x / dpr,
        y0: d.y / dpr,
        x1: (d.x + d.w) / dpr,
        y1: (d.y + d.h) / dpr,
      });
  }

  function endFilter() {
    if (filterRaf) {
      cancelAnimationFrame(filterRaf);
      filterRaf = 0;
    }
    if (filterRun?.scratch) filterRun.scratch.width = filterRun.scratch.height = 0;
    filterDialog = null;
    filterRun = null;
    filterSpec = null;
    releaseFilterBuffers();
    // A save skipped while the dialog was open isn't owed to any version bump: Cancel and an OK
    // that changed nothing bump none, and the skipped change went unsaved until the next edit.
    if (autosaveDirty) {
      clearTimeout(autosaveTimer);
      autosaveTimer = setTimeout(autosaveWhenQuiet, 3000);
    }
  }

  function confirmFilter(spec: FilterSpec) {
    const run = filterRun;
    if (!run || !layers) return endFilter();
    filterSpec = spec;
    // The last change may still be waiting for its frame; a preview already showing this spec
    // isn't run again (Sharpen on several large layers took seconds more for the same pixels).
    if (filterRaf || run.shown !== JSON.stringify(spec)) refreshFilterPreview();
    lastFilterSpecs[spec.kind] = spec;
    endFilter();
    const parts = run.parts.map((p) => ({ layer: p.layer, rect: p.base, before: p.before }));
    if (!pushRegionsEdit(layers, parts)) {
      flashStatus(`${FILTER_TITLES[spec.kind]} changed nothing`);
    } else if (parts.length === 1) {
      bumpPixelVersion(parts[0].layer.id);
    } else {
      bumpLayerVersion(); // several thumbnails
    }
  }

  function cancelFilter() {
    const run = filterRun;
    endFilter();
    if (!run || !layers) return;
    for (const p of run.parts) p.layer.ctx.putImageData(p.before, p.base.x, p.base.y);
    layers.composite();
    touchAllThumbs(); // a rebuild during the preview may have kept a thumbnail of it
  }

  // --- Text references ---
  // A text layer is a reference drawn from its settings (text-layout.ts): ghost type and guide
  // lines to letter over. The dialog previews every change on the canvas; OK is one undo step
  // (adding: the new layer; editing: the placement swap, as a transform is), Cancel puts back what
  // was there.
  // `pending`: not showing, but still the open dialog for everything that asks (the workspace is
  // inert, shortcuts, pastes and autosave wait) — while a new text's first font loads, and while
  // OK's last preview does. With it closed across those waits, an undo, an Open or a second edit
  // got in between and the step was recorded over whatever they left.
  let textDialog = $state<{ adding: boolean; initial: TextSpec; pending?: boolean } | null>(null);
  /** The layer being previewed, what to put back on Cancel (`beforeTree` when it is new). */
  let textEdit: {
    layer: Layer;
    before: RefPlacement | undefined;
    beforeTree: StructSnapshot | null;
  } | null = null;
  /** Drops a preview whose font finished loading after a newer change (or the dialog closed). */
  let textSeq = 0;
  /** The user's font library, for the dialog's list (the library itself isn't reactive). */
  let fontList = $state<{ font: string; weight: number; italic: boolean }[]>([]);
  function refreshFontList() {
    fontList = libraryFonts().map((f) => ({ font: f.family, weight: f.weight, italic: f.italic }));
  }
  void fontLibraryReady().then(refreshFontList);

  /** Import a font file into the library; text layers that were waiting for it get it now. */
  async function addFont(file: File) {
    try {
      const f = await addFontFile(file);
      refreshFontList();
      const face = { font: f.family, weight: f.weight, italic: f.italic };
      const woke = await refreshTextFonts(fontKey(face));
      flashStatus(
        `Added ${fontLabel(face)}` +
          (woke
            ? ` — ${woke} text layer${woke > 1 ? "s" : ""} use${woke > 1 ? "" : "s"} it again`
            : ""),
      );
      return face;
    } catch (e) {
      flashStatus(e instanceof Error ? e.message : "Couldn't add that font");
      return null;
    }
  }

  /**
   * Take a font out of this device's library. Text layers using it keep their look: they switch to
   * their current picture (`savedOnly` — their raster copy) and are marked missing, as an opened
   * file without the font is; adding it again brings them back (`refreshTextFonts`). A layer whose
   * font is also installed on the system just goes on drawing from there.
   */
  async function removeFont(key: string) {
    const face = fontList.find((f) => fontKey(f) === key);
    if (!face) return;
    try {
      await removeLibraryFont(key);
    } catch (e) {
      flashStatus(e instanceof Error ? e.message : "Couldn't remove that font");
      return;
    }
    refreshFontList();
    let kept = 0;
    if (layers) {
      const seen = new Set<RefSource>();
      for (const l of layers.flatLayers()) {
        const src = l.ref?.src;
        const text = src?.text;
        if (!src || !text || text.savedOnly || seen.has(src)) continue;
        seen.add(src);
        if ((await fontSource(text.spec)) !== "missing") continue;
        src.text = { ...text, fontMissing: true, savedOnly: true };
        kept++;
      }
      if (kept) bumpLayerVersion();
    }
    flashStatus(
      `Removed ${fontLabel(face)} from this device` +
        (kept
          ? ` — ${kept} text layer${kept > 1 ? "s" : ""} keep${kept > 1 ? "" : "s"} its look until it's added again`
          : ""),
    );
  }

  /**
   * Rebuild every text layer whose font was missing and now isn't (it was just added), and every
   * one drawn in the face `added` (a file that replaced it in the library: the layer drew the new
   * letters in the old one's box). Each gets a NEW source, shared by its duplicates as the old one
   * was, at corners refitted to the new layout's box as an edit's are (`refitToLayout`): the old
   * box was measured in a stand-in font or the replaced file, and the new layout was stretched
   * into it. The old source isn't touched — a placement undo holds still draws as it did. The
   * open dialog's Cancel placement is rebuilt too, or Cancel put the missing-font look back.
   * Returns how many missing sources came back.
   */
  async function refreshTextFonts(added?: string): Promise<number> {
    if (!layers) return 0;
    const stale = new Set<RefSource>();
    const check = (src: RefSource | undefined) => {
      const text = src?.text;
      if (text && (text.fontMissing || fontKey(text.spec) === added)) stale.add(src!);
    };
    for (const l of layers.flatLayers()) check(l.ref?.src);
    check(textEdit?.before?.src);
    const rebuilt = new Map<RefSource, RefSource>();
    let woke = 0;
    for (const src of stale) {
      const text = src.text!;
      if ((await fontSource(text.spec)) === "missing") continue;
      rebuilt.set(src, await buildTextSource(text.spec, src.id));
      if (text.fontMissing) woke++;
    }
    if (!rebuilt.size) return 0;
    // The placements as they are NOW: a preview may have landed during the waits above.
    const refreshed = (ref: RefPlacement | undefined): RefPlacement | undefined => {
      const src = ref && rebuilt.get(ref.src);
      if (!ref || !src) return undefined;
      const { spec, layout } = src.text!;
      return { src, corners: refitToLayout(ref.corners, ref.src.text!.layout, layout, spec.align) };
    };
    for (const l of layers.flatLayers()) {
      const ref = refreshed(l.ref);
      if (!ref) continue;
      l.ref = ref;
      layers.renderRef(l);
    }
    if (textEdit) textEdit.before = refreshed(textEdit.before) ?? textEdit.before;
    layers.composite();
    bumpLayerVersion();
    return woke;
  }

  /** A new text starts with the last one's look (session only). */
  let lastTextSpec: TextSpec = { ...DEFAULT_TEXT_SPEC };

  /** Add an empty text layer below the active one, centred on the page, and open the dialog. */
  async function addText() {
    if (!layers || !selection || textDialog) return;
    if (outlineActive()) cancelOutline();
    if (selection.hasFloating) selection.commit(); // a float belongs to the layer it came from
    const spec = { ...lastTextSpec, text: "" };
    // The dialog counts as open while the first font loads (`pending`): a second tap can't add a
    // second layer, and nothing else changes the document meanwhile.
    const n = ++textSeq;
    textDialog = { adding: true, initial: spec, pending: true };
    try {
      const src = await buildTextSource(spec);
      if (n !== textSeq) return; // cancelled meanwhile (an opened file arrived)
      const { layout } = src.text!;
      const beforeTree = layers.captureStructure();
      const layer = layers.addLayerBelow(textLayerName(""));
      layer.opacity = REFERENCE_OPACITY;
      const rect = placeExternalImage(layout.width, layout.height, app.docWidth, app.docHeight);
      layer.ref = { src, corners: cornersFromRect(rect) };
      layers.renderRef(layer);
      layers.composite();
      bumpLayerVersion();
      textEdit = { layer, before: undefined, beforeTree };
      textDialog = { adding: true, initial: spec };
    } catch (e) {
      if (n === textSeq) textDialog = null; // not left open, unseen, with the workspace inert
      throw e;
    }
  }

  /** Open the dialog on the active text layer. */
  function editText() {
    if (!layers || textDialog) return;
    const layer = layers.activeRef;
    const text = layer?.ref?.src.text;
    if (!layer || !text) return;
    if (layers.isLocked(layer)) return flashStatus("Layer is locked");
    if (layers.isHidden(layer)) return flashStatus("Layer is hidden");
    textEdit = { layer, before: layer.ref, beforeTree: null };
    textDialog = { adding: false, initial: text.spec };
  }

  /** Re-draw the text layer with `spec`, keeping its placement (refitted to the new box). */
  async function previewText(spec: TextSpec) {
    const edit = textEdit;
    if (!edit) return;
    const n = ++textSeq;
    const src = await buildTextSource(spec);
    if (n !== textSeq || textEdit !== edit || !edit.layer.ref?.src.text) return;
    const { corners } = edit.layer.ref;
    const was = edit.layer.ref.src.text.layout;
    const now = src.text!.layout;
    edit.layer.ref = {
      src,
      corners: refitCorners(
        corners,
        was.width,
        was.height,
        now.width,
        now.height,
        spec.align,
        was.margin,
        now.margin,
      ),
    };
    layers.renderRef(edit.layer);
    layers.composite();
    bumpLayerVersion();
  }

  async function confirmText(spec: TextSpec) {
    const edit = textEdit;
    if (!edit || !textDialog || textDialog.pending) return;
    // The dialog goes, but counts as open (`pending`) until the step below is recorded.
    textDialog = { ...textDialog, pending: true };
    try {
      await previewText(spec); // the last change may not be showing yet
    } catch (e) {
      // The step is recorded for what the layer shows, or the edit stayed half-open for good.
      console.error("the text's last change could not be drawn", e);
      flashStatus("Couldn't draw the text's last change — it stays as it was showing");
    }
    if (textEdit !== edit) return; // cancelled meanwhile (an opened file arrived)
    textDialog = null;
    textEdit = null;
    const { layer } = edit;
    spec = layer.ref?.src.text?.spec ?? spec; // (what is showing, if that last draw failed)
    lastTextSpec = { ...spec, text: "" };
    if (edit.beforeTree) {
      // One step that adds the finished layer: undo removes it, redo brings it back as it is now.
      layer.name = textLayerName(spec.text);
      const after = layers.captureStructure();
      layers.restoreStructure(edit.beforeTree);
      structuralEdit(layers, () => layers.restoreStructure(after));
    } else if (
      edit.before &&
      JSON.stringify(edit.before.src.text?.spec) === JSON.stringify(spec) &&
      layer.ref !== edit.before
    ) {
      // Changed and changed back: nothing to record, and the exact old placement returns.
      layer.ref = edit.before;
      layers.renderRef(layer);
    } else if (layer.ref !== edit.before) {
      pushRefEdit(layers, layer.id, edit.before, layer.ref);
    }
    layers.composite();
    bumpLayerVersion();
  }

  function cancelText() {
    const edit = textEdit;
    textDialog = null;
    textEdit = null;
    textSeq++;
    if (!edit) return;
    if (edit.beforeTree) {
      layers.restoreStructure(edit.beforeTree);
    } else {
      edit.layer.ref = edit.before;
      layers.renderRef(edit.layer);
    }
    layers.composite();
    bumpLayerVersion();
  }

  // --- Reference handles ---
  // As slop-animator: while a reference is the active layer its transform handles show, whatever
  // the tool, and any drag on the canvas moves it (corners scale, top handle rotates). It moves
  // from its ORIGINAL, re-drawn in its own layer as it goes — so it keeps its place in the layer
  // order, and scaling down and up again loses nothing. Each drag is one undo step; there is
  // nothing to apply, so picking another layer (or anything else) simply leaves it where it is.
  // The Selection only supplies the handles (`handlesOnly`: no float, nothing pending).
  let refTransform: { layer: Layer; at: RefPlacement } | null = null;
  const REF_PAINT_REFUSED = "It's a reference — Bake it (in the layer strip) to paint on it";
  const REF_UNDECODABLE =
    "This browser can't read the reference's original — it shows its saved pixels; Bake it to edit them";
  /** A Smart Object distorted in Photoshop: one matrix can't draw it, so it keeps its saved pixels
   *  (`renderRef` won't re-draw it) and only Bake or a whole-layer Move apply, as an undecodable one. */
  const REF_DISTORTED =
    "This reference is distorted (from Photoshop) — it shows its saved pixels; Bake it to edit it";

  /** An opened reference whose original can't be decoded: said once, as its handles never come. */
  function refDecodeFailed(name: string) {
    flashStatus(`Couldn't read the original of "${name}" — it keeps its saved pixels`, 6000);
    bumpLayerVersion();
  }

  /** Why the active reference shows no handles, or "" — also the reason a drag on it does nothing. */
  function refHandlesBlock(layer: Layer): string {
    if (!layer.ref) return "";
    if (layer.ref.src.decodeFailed) return REF_UNDECODABLE;
    if (!isParallelogram(layer.ref.corners)) return REF_DISTORTED;
    if (!layer.ref.src.image) return "The reference is still loading — try again in a moment";
    if (layers.isLocked(layer)) return "Layer is locked";
    if (layers.isHidden(layer)) return "Layer is hidden";
    return "";
  }

  /** Show the active reference's handles, or drop them when the active layer is no longer one —
   *  called on every layer / selection change. A float from another layer is left to resolve
   *  first; a plain marquee gives way (a reference has no pixels of its own to select). */
  function syncRefHandles() {
    if (!layersReady || !selection) return;
    const layer = layers.active;
    // Not under the Move tool: there a drag moves the whole layer, reference or not.
    const want =
      !!layers.activeRef &&
      !refHandlesBlock(layer) &&
      !outlineActive() &&
      app.currentTool !== "move";
    // Still showing, for this layer, at the placement it has (undo/redo replaces `ref`)?
    const current =
      !!refTransform &&
      refTransform.layer === layer &&
      refTransform.at === layer.ref &&
      selection.handlesOnly;
    if (current && want) return;
    if (refTransform) {
      // A drag on them ends with the handles (another layer picked mid-drag): stored where it got
      // to while they are intact, else put back. Left to run on, the rest of the press went to the
      // brush, and the reference stayed at its fast preview off its stored placement.
      if (gesture?.kind === "ref") {
        if (selection.handlesOnly) endGesture();
        else {
          gesture = null;
          layers.renderRef(refTransform.layer);
          layers.composite();
          touchAllThumbs();
        }
      }
      refTransform = null;
      if (selection.handlesOnly) selection.cancel();
    }
    if (!want || selection.hasFloating || !layer.ref?.src.image) return;
    if (selection.active) selection.cancel();
    const img = layer.ref.src.image;
    refTransform = { layer, at: layer.ref };
    selection.pasteFloat(
      img,
      { x: 0, y: 0, w: img.width, h: img.height },
      matrixFromCorners(img.width, img.height, layer.ref.corners),
      true,
    );
  }

  /** A canvas gesture while a reference's handles show: a handle scales/rotates, anywhere else
   *  moves it. The layer is re-drawn as it goes; the release stores the placement (one step). */
  /** Whether the press on a reference has travelled `REF_TAP_PX` screen px yet: until then it is a
   *  tap and moves nothing. A Pencil tap's sub-pixel travel pushed an undo step and nudged the
   *  reference, and a still tap on a corner handle snapped that corner to the pen. */
  let refDragMoved = false;
  const REF_TAP_PX = 3;

  function refGesture(points: InputPoint[], done: boolean) {
    if (!refTransform || !selection) return;
    const p = points[points.length - 1];
    if (points.length === 1 && !done) {
      selection.startDrag(selection.hitTest(p.x, p.y) ?? "move", p.x, p.y);
      refDragMoved = false;
      return;
    }
    const p0 = points[0];
    refDragMoved ||= Math.hypot(p.x - p0.x, p.y - p0.y) * selection.screenScale >= REF_TAP_PX;
    if (refDragMoved) selection.updateDrag(p.x, p.y);
    if (done) {
      selection.endDrag();
      if (refDragMoved) storeRefPlacement();
    }
  }

  let refRenderFrame = 0;
  /** Re-draw the reference where its handles are now, once per frame while they move. */
  function scheduleRefRender() {
    if (refRenderFrame) return;
    refRenderFrame = requestAnimationFrame(() => {
      refRenderFrame = 0;
      if (!refTransform || !selection?.rect) return;
      layers.renderRef(
        refTransform.layer,
        cornersFromMatrix(selection.rect, selection.matrix),
        true,
      );
      // Only the reference changes: the rest from a drag's copies.
      if (!layers.compositeLive(new Set([refTransform.layer.id]))) layers.composite();
    });
  }

  /** The handles' placement becomes the reference's, drawn at full quality — one undo step, none
   *  when it didn't move (a tap). */
  function storeRefPlacement() {
    if (!refTransform || !selection?.rect) return;
    const { layer, at: before } = refTransform;
    cancelAnimationFrame(refRenderFrame);
    refRenderFrame = 0;
    const after: RefPlacement = {
      src: before.src,
      corners: cornersFromMatrix(selection.rect, selection.matrix),
    };
    const moved = after.corners.some(
      (q, i) =>
        Math.abs(q.x - before.corners[i].x) > 1e-6 || Math.abs(q.y - before.corners[i].y) > 1e-6,
    );
    if (moved) {
      layer.ref = after;
      refTransform.at = after;
      pushRefEdit(layers, layer.id, before, after);
    }
    layers.renderRef(layer);
    layers.composite();
    bumpLayerVersion();
  }

  /** Enter/Esc and ✓/✗: apply or cancel the selection. */
  function resolveFloat(apply: boolean) {
    if (!selection) return;
    if (apply) selection.commit();
    else selection.cancel();
  }

  function handleImageFile() {
    const file = imageInputEl?.files?.[0];
    imageInputEl.value = "";
    if (!file) return;
    void importReferenceFile(file, file.name).catch(() => flashStatus("Couldn't read that image"));
  }

  /** Ctrl/Cmd+V: an image on the system clipboard wins, else the internal copy. */
  function handlePaste(e: ClipboardEvent) {
    const t = e.target as HTMLElement | null;
    if (isTextEntry(t)) return;
    // Not behind a dialog: it added a reference there, and under the text dialog its undo step
    // held the uncommitted text layer, so Cancel and then Undo brought the cancelled text back.
    if (dialogOpen()) return;
    const file = [...(e.clipboardData?.items ?? [])]
      .find((i) => i.kind === "file" && i.type.startsWith("image/"))
      ?.getAsFile();
    e.preventDefault();
    if (file) return void pasteClipboardImage(file);
    // Only an image's address (as Midjourney's on iPad, see clipboardImage): fetch it.
    const d = e.clipboardData;
    const url = d
      ? imageUrlFromClipboard(
          d.getData("text/html"),
          d.getData("text/uri-list"),
          d.getData("text/plain"),
        )
      : null;
    if (!url) return void pasteInternal();
    const doc = docGeneration;
    void fetchImage(url).then(async (blob) => {
      if (doc !== docGeneration || replacing) return;
      if (blob) return pasteClipboardImage(blob);
      if (!pasteInternal())
        flashStatus(
          `Couldn't fetch the copied image from ${new URL(url).host} — save it and use File ▸ Import image…`,
          10000,
        );
    });
  }

  // WebKit (Safari, iPad with a keyboard) fires `paste` for Cmd+V only while Edit ▸ Paste is
  // enabled: with a text field focused, a text selection, or a `beforepaste` handler that
  // prevents its default (slop-vector-editor 8257833). Over the canvas there is none of those, so
  // Cmd+V did nothing there. Not in lib.dom.d.ts, so <svelte:window> can't take it.
  $effect(() => {
    const onBeforePaste = (e: Event) => {
      if (!isTextEntry(e.target as HTMLElement | null) && !dialogOpen()) e.preventDefault();
    };
    window.addEventListener("beforepaste", onBeforePaste);
    return () => window.removeEventListener("beforepaste", onBeforePaste);
  });

  /** A FILE dragged over or dropped anywhere is refused: the browser's own drop opened it in the
   *  tab in the app's place, unsaved work and all (slop-vector-editor's report). Dragged text
   *  still drops into a field. Use File ▸ Open / Import image… instead. */
  function refuseFileDrop(e: DragEvent) {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "none";
  }

  /** Edit menu Paste (no keyboard on iPad): read the system clipboard if allowed, else internal. */
  /**
   * The image on the system clipboard, if any. Browsers expose only the image types they can
   * convert, and a copy can carry only the image's ADDRESS (the guess for Midjourney's images in
   * Chrome on iPad, which gave no image), so an http(s) address is fetched instead — it needs the server to
   * allow cross-origin reads (Midjourney's does). `null` when there is neither.
   */
  async function clipboardImage(items: ClipboardItems): Promise<Blob | null> {
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (type) return item.getType(type);
    }
    for (const item of items) {
      const read = async (type: string) =>
        item.types.includes(type) ? (await item.getType(type)).text() : "";
      const url = imageUrlFromClipboard(
        await read("text/html"),
        await read("text/uri-list"),
        await read("text/plain"),
      );
      const blob = url ? await fetchImage(url) : null;
      if (blob) return blob;
    }
    return null;
  }

  /** Fetch an image from another site (it must allow cross-origin reads); `null` if it can't be
   *  read or isn't an image. */
  async function fetchImage(url: string): Promise<Blob | null> {
    try {
      const res = await fetch(url, { mode: "cors", credentials: "omit" });
      const blob = res.ok ? await res.blob() : null;
      return blob?.type.startsWith("image/") ? blob : null;
    } catch {
      return null; // blocked cross-origin, or offline
    }
  }

  /** What the clipboard holds, for a message when it holds no image: "text/plain, text/uri-list". */
  function clipboardTypes(items: ClipboardItems): string {
    const types = [...new Set(items.flatMap((i) => [...i.types]))];
    return types.length ? types.join(", ") : "nothing";
  }

  /** File ▸ Import image from clipboard: only an image on the SYSTEM clipboard, always as a
   *  reference (Edit ▸ Paste also falls back to the internal copy, so it is not obviously this).
   *  `clipboard.read()` is called before any await, so Safari still counts it as the tap's. */
  async function importReferenceFromClipboard() {
    const doc = docGeneration;
    let items: ClipboardItems;
    try {
      if (!navigator.clipboard?.read) throw new Error("unsupported");
      items = await navigator.clipboard.read();
    } catch (e) {
      // Say what the browser said: iOS refuses for several reasons (the Paste callout dismissed, no
      // tap to count the read as the user's, no support), and each has a different remedy.
      const why = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      return flashStatus(`Can't read the clipboard (${why}) — try File ▸ Import image…`, 10000);
    }
    const blob = await clipboardImage(items);
    if (doc !== docGeneration || replacing) return;
    if (blob) {
      try {
        await importReferenceFile(blob);
      } catch (e) {
        // (as pasteClipboardImage) an image this browser can't decode
        console.error("importing the clipboard image failed", e);
        flashStatus(
          `Couldn't read the copied image (${e instanceof Error ? e.message : String(e)})`,
          10000,
        );
      }
      return;
    }
    flashStatus(
      `No image the browser can read on the clipboard (it holds: ${clipboardTypes(items)}) — save the image and use File ▸ Import image…`,
      10000,
    );
  }

  async function pasteFromMenu() {
    const doc = docGeneration;
    // Why the system clipboard couldn't be read (Chrome: its Clipboard permission blocked or the
    // prompt dismissed) — said out loud, as "Nothing to paste" hid an image the user HAD copied.
    let readError = "";
    let holds = "";
    try {
      if (!navigator.clipboard?.read) throw new Error("not supported here");
      const items = await navigator.clipboard.read();
      holds = clipboardTypes(items);
      const blob = await clipboardImage(items);
      if (doc !== docGeneration || replacing) return;
      if (blob) return void (await pasteClipboardImage(blob));
    } catch (e) {
      readError = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
    if (doc !== docGeneration || replacing) return;
    const pasted = pasteInternal();
    if (readError) {
      const what = pasted ? "Pasted the last copy made here" : "Nothing pasted";
      flashStatus(
        `${what} — can't read the clipboard (${readError}). Allow Clipboard for this site, or use Cmd/Ctrl+V`,
        10000,
      );
    } else if (!pasted)
      flashStatus(
        `Nothing to paste — no image the browser can read on the clipboard (it holds: ${holds})`,
        10000,
      );
  }

  function init(): () => void {
    viewport = new Viewport(canvasContainerEl);
    // Accelerated on purpose. `willReadFrequently` paints every composite in
    // software — a full retina frame per stroke, which is what made brushes lag
    // on iPad. The eyedropper's one-pixel read is the rare getImageData; layer
    // canvases are the ones snapshotted, and they request the flag themselves.
    const ctx = canvasEl.getContext("2d")!;
    // The tree's own changes (add, delete, reorder, the eye) write no pixels of a layer that
    // stays — Merge down marks its target itself — so the kept thumbnails are reused.
    layers = new LayerManager(canvasEl, ctx, () => bumpRows());
    selection = new Selection(selectionOverlayEl);

    // Undo/redo repaint: commands change pixels or the tree, then this refreshes the view.
    history.onChange = () => app.historyVersion++;

    setOnHistoryApplied((changed) => {
      // Undo/redo can bring back or take away picked rows: start again from the active one.
      app.layerSelection = [];
      if (!changed) {
        layers.composite();
        bumpLayerVersion();
        // A text placement brought back from before its font was added still holds the stand-in
        // source: rebuild it in the font now on the device, as adding the font did.
        if (layers.flatLayers().some((l) => l.ref?.src.text?.fontMissing)) void refreshTextFonts();
        return;
      }
      // A step that only put tiles back (a stroke, a fill, a filter): their part of the screen
      // and that layer's thumbnail. A whole redraw plus every row's thumbnail read every layer
      // whole, ~0.2–0.5 s a step on a large iPad document (2026-11-13).
      const dpr = docDpr();
      let box: Box | null = null;
      for (const { rect: r } of changed) {
        box = unionBox(box, {
          x0: r.x / dpr,
          y0: r.y / dpr,
          x1: (r.x + r.w) / dpr,
          y1: (r.y + r.h) / dpr,
        });
      }
      layers.composite(box);
      if (changed.length === 1) bumpPixelVersion(changed[0].layer.id, changed[0].rect);
      else bumpLayerVersion(); // several thumbnails
    });

    // Selection callbacks
    selection.onCommit = () => {
      const layer = floatLayer ?? layers.active;
      const before = preSelectionSnapshot;
      preSelectionSnapshot = null;
      floatLayer = null;
      // A lift lying where it was lifted goes back exactly as it was: drawn back, a lasso's copy
      // faded the art along its outline (`liftUntouched`).
      if (before && selection.liftUntouched) layers.restoreTo(layer, before);
      else selection.renderFloatingTo(layer.ctx);
      // Applying an untouched lift changes nothing: no empty undo step (an import applied as it
      // landed made the next undo appear to do nothing).
      if (before) pushPixelEdit(layers, layer, before);
      layers.composite();
      bumpLayerVersion();
    };

    selection.onCancel = () => {
      const layer = floatLayer ?? layers.active;
      floatLayer = null;
      if (preSelectionSnapshot) {
        layers.restoreTo(layer, preSelectionSnapshot);
        preSelectionSnapshot = null;
        layers.composite();
        bumpLayerVersion();
      }
    };

    selection.onChange = () => {
      if (refTransform) scheduleRefRender();
      else scheduleComposite(null, true);
    };
    // A lifted selection is drawn by the compositor, inside its layer — in its place in the stack,
    // with its opacity and blend mode (the overlay only holds the handles). A reference's handles
    // (`handlesOnly`) float nothing: the reference redraws itself.
    // Keyed on `floatLayer`, which every lift/paste sets and Apply/Cancel clear BEFORE they redraw:
    // at Apply the float is already drawn into its layer while `hasFloating` is still true, so
    // falling back to the active layer here drew it twice (a one-frame darkening on every Apply).
    layers.floatPreview = () =>
      floatLayer && selection.hasFloating && !selection.handlesOnly
        ? { layerId: floatLayer.id, render: (c) => selection.renderFloatingTo(c) }
        : null;

    selection.onStateChange = () => {
      bumpSelectionVersion();
      // Starting a transform or paste changes what the compositor draws (the float is part of it).
      scheduleComposite();
      if (outlineActive()) scheduleOutlinePreview(); // a marquee made or cleared re-clips it
    };

    // Page → overlay pixels: the pixel ratio, then the same pan/rotate/zoom the page container gets
    // as a CSS transform (origin 0 0, at the canvas area's top-left).
    selection.viewTransform = () =>
      new DOMMatrix()
        .scale(window.devicePixelRatio || 1)
        .translate(viewport.panX, viewport.panY)
        .rotate((viewport.rotation * 180) / Math.PI)
        .scale(viewport.zoom);
    // The overlay backs the whole canvas area at the pixel ratio; the area changes with the layout
    // (panel drag, panel moving beside or below the toolbar, the iPad turning).
    const sizeOverlay = () => {
      const dpr = window.devicePixelRatio || 1;
      selectionOverlayEl.width = Math.round(canvasClipEl.clientWidth * dpr);
      selectionOverlayEl.height = Math.round(canvasClipEl.clientHeight * dpr);
      if (selection.active) selection.drawOverlay();
    };
    const overlayResize = new ResizeObserver(sizeOverlay);
    overlayResize.observe(canvasClipEl);
    sizeOverlay();
    // Moving the window to a screen of another density changes the pixel ratio but not the area's
    // size, so the observer stays quiet and the ants and handles were drawn at the wrong scale.
    // A `resolution` query matches one ratio only: re-armed at the new one after each change.
    let dprQuery: MediaQueryList | null = null;
    const watchDpr = () => {
      dprQuery?.removeEventListener("change", onDprChange);
      dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      dprQuery.addEventListener("change", onDprChange);
    };
    const onDprChange = () => {
      sizeOverlay();
      watchDpr();
    };
    watchDpr();

    // Keep selection's hit areas at a constant screen size by feeding it the viewport zoom.
    selection.screenScale = viewport.zoom;
    selection.pixelRatio = docDpr;
    viewport.onChange = () => {
      selection.screenScale = viewport.zoom;
    };

    // Set document size on layers and resize canvas
    layers.setDocumentSize(app.docWidth, app.docHeight);
    resizeCanvas();
    // White background layer
    const bg = layers.addLayer("Background");
    bg.ctx.fillStyle = "#ffffff";
    bg.ctx.fillRect(0, 0, app.docWidth, app.docHeight);
    layers.addLayer("Layer 1");
    loadSettings();
    try {
      layers.setPixelRatio(wantedDpr());
    } catch {
      app.hiResLayers = false;
      flashStatus("Not enough memory for Sharp layers — using document pixels.", 10000);
    }
    resizeCanvas();
    updateCursor();
    layersReady = true;
    startupDone = restoreAutosave().then((ok) => {
      autosaveReady = ok;
      startupFailed = !ok;
      if (ok && (history.canUndo || history.canRedo)) scheduleAutosave();
    });
    // After layout settles, center the document in the viewport
    requestAnimationFrame(() => {
      resizeCanvas();
      fitDocumentInView();
    });

    // Input handling
    const cleanupInput = setupInput(
      canvasClipEl, // the whole canvas area, so a gesture can start off the page
      handleStroke,
      (sx, sy) => viewport.screenToCanvas(sx, sy),
      {
        // Streamline is a brush preference, so it follows the press's gesture, not the tool: on
        // select and lasso, or a reference's handles dragged under Brush, it made handles trail
        // the Pencil and stop short of the lift.
        streamline: () => (gesture?.kind === "brush" && !gesture.line ? app.streamline / 100 : 0),
        // Sparse input is filled in every 4 px ON SCREEN when zoomed out (4 document px at 100%
        // and above, as before): by document px a stroke on a large page seen whole got ~3× the
        // points.
        interpolationPx: () => interpolationSpacing(viewport.zoom),
        onHold: holdStroke,
        // The stamp tips follow the points exactly, so they always get a short string
        // (STAMP_MIN_ROPE_PX): at Stream 0 a thin Pencil line came out stepped on iPad.
        minRopePx: () => {
          if (gesture?.line) return 0; // a straight line's end is at the pen
          const k = gesture?.stroke?.kind;
          return k === "pencil" || k === "charcoal" || k === "airbrush" || k === "blend"
            ? STAMP_MIN_ROPE_PX
            : 0;
        },
      },
    );

    // Touch gestures
    // A press on the canvas leaves a text field (layer rename, size box, project name): the canvas
    // blocks the browser's focus change on press (so a slider keeps focus), which also kept the
    // field focused — on iPad the keyboard stayed up and a rename stayed uncommitted.
    const blurTextEntry = () => {
      const el = document.activeElement as HTMLElement | null;
      if (el && isTextEntry(el)) el.blur();
    };
    canvasClipEl.addEventListener("pointerdown", blurTextEntry, true);
    const cleanupTouch = setupTouchGestures(canvasClipEl, viewport, {
      onUndo: undo,
      onRedo: redo,
      onToggleEraser: () => {
        if (app.currentTool === "eraser") {
          setTool(toolBeforeEraserToggle ?? "brush", true);
          toolBeforeEraserToggle = null;
        } else {
          toolBeforeEraserToggle = app.currentTool;
          setTool("eraser");
        }
      },
      onViewportChange: () => updateZoomDisplay(),
      isDrawing: () => isDrawing,
    });

    // Wheel zoom (needs passive: false)
    // As in slop-animator: a trackpad pinch arrives as a wheel event with ctrlKey set, so Ctrl/Cmd
    // zooms; a plain wheel — a two-finger trackpad swipe, or a mouse wheel — pans.
    function handleWheel(e: WheelEvent) {
      e.preventDefault();
      if (gesture) return; // as the view keys: not under an open press
      if (e.ctrlKey || e.metaKey)
        viewport.zoomAt(e.clientX, e.clientY, wheelZoomFactor(e.deltaY, e.deltaMode));
      else viewport.panBy(-wheelPx(e.deltaX, e.deltaMode), -wheelPx(e.deltaY, e.deltaMode)); // content follows the scroll
      updateZoomDisplay();
      updateBrushCursor(e.clientX, e.clientY);
    }
    canvasClipEl.addEventListener("wheel", handleWheel, { passive: false }); // the canvas only, so the layer list scrolls

    // Canvas panning (capture phase). Only the pointer that started the pan moves or ends it, and
    // a cancel or lost capture ends it too: a Space-pan whose Pencil iPadOS cancelled stayed on,
    // so hover panned the view and the next stroke's moves and lift were swallowed (2026-11-14).
    let panPointer: number | null = null;
    function handlePanDown(e: PointerEvent) {
      if (viewport.panning) {
        // A second pointer during a pan: swallowed, so it neither draws nor ends the pan.
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.button === 1 || (e.button === 0 && spaceHeld)) {
        e.preventDefault();
        e.stopPropagation();
        panPointer = e.pointerId;
        viewport.startPan(e.clientX, e.clientY);
        canvasClipEl.setPointerCapture(e.pointerId);
        canvasClipEl.style.cursor = "grabbing";
        hideBrushCursor();
      }
    }
    function handlePanMove(e: PointerEvent) {
      if (viewport.panning && e.pointerId === panPointer) {
        e.preventDefault();
        e.stopPropagation();
        viewport.updatePan(e.clientX, e.clientY);
      }
    }
    function handlePanUp(e: PointerEvent) {
      if (viewport.panning && e.pointerId === panPointer) {
        e.preventDefault();
        e.stopPropagation();
        viewport.endPan();
        panPointer = null;
        const isBrushTool = isStrokeTool(app.currentTool);
        canvasClipEl.style.cursor = spaceHeld ? "grab" : isBrushTool ? "none" : "crosshair";
        if (!spaceHeld) updateBrushCursor(e.clientX, e.clientY);
      }
    }
    canvasClipEl.addEventListener("pointerdown", handlePanDown, { capture: true });
    canvasClipEl.addEventListener("pointermove", handlePanMove, { capture: true });
    canvasClipEl.addEventListener("pointerup", handlePanUp, { capture: true });
    canvasClipEl.addEventListener("pointercancel", handlePanUp, { capture: true });
    canvasClipEl.addEventListener("lostpointercapture", handlePanUp, { capture: true });

    // Brush + selection-handle hover cursor tracking
    function handleCursorMove(e: PointerEvent) {
      if (e.pointerType === "touch") return;
      if (viewport.panning || isDrawing || spaceHeld) return; // other handlers own the cursor

      const isBrushTool = isStrokeTool(app.currentTool);

      // Move: four arrows, or not-allowed when everything it would take is locked or hidden.
      if (app.currentTool === "move") {
        canvasClipEl.style.cursor = moveTargets().ids.length > 0 ? "move" : "not-allowed";
        hideBrushCursor();
        return;
      }

      // Non-brush tools manage their own cursor here (brush tools delegate to updateBrushCursor).
      // When a selection / transform / warp is live, hit-test for the right handle cursor.
      if (refTransform && app.currentTool !== "eyedropper") {
        // Any drag moves a reference whose handles show, so off the handles the cursor says move.
        const p = viewport.screenToCanvas(e.clientX, e.clientY);
        canvasClipEl.style.cursor = selection.getCursor(selection.hitTest(p.x, p.y) ?? "move");
        hideBrushCursor();
        return;
      }
      if (!isBrushTool) {
        if (selection?.active) {
          const p = viewport.screenToCanvas(e.clientX, e.clientY);
          const handle = selection.hitTest(p.x, p.y);
          canvasClipEl.style.cursor = handle ? selection.getCursor(handle) : "crosshair";
        } else {
          canvasClipEl.style.cursor = "crosshair";
        }
        hideBrushCursor();
        return;
      }

      updateBrushCursor(e.clientX, e.clientY);
    }
    function handleCursorLeave(e: PointerEvent) {
      if (e.pointerType === "touch") return;
      hideBrushCursor();
    }
    canvasClipEl.addEventListener("pointermove", handleCursorMove);
    canvasClipEl.addEventListener("pointerleave", handleCursorLeave);

    return () => {
      cleanupInput();
      cleanupTouch();
      canvasClipEl.removeEventListener("pointerdown", blurTextEntry, true);
      canvasClipEl.removeEventListener("wheel", handleWheel);
      canvasClipEl.removeEventListener("pointerdown", handlePanDown, { capture: true });
      overlayResize.disconnect();
      dprQuery?.removeEventListener("change", onDprChange);
      canvasClipEl.removeEventListener("pointermove", handlePanMove, { capture: true });
      canvasClipEl.removeEventListener("pointerup", handlePanUp, { capture: true });
      canvasClipEl.removeEventListener("pointercancel", handlePanUp, { capture: true });
      canvasClipEl.removeEventListener("lostpointercapture", handlePanUp, { capture: true });
      canvasClipEl.removeEventListener("pointermove", handleCursorMove);
      canvasClipEl.removeEventListener("pointerleave", handleCursorLeave);
    };
  }
</script>

<ShareReadyDialog file={shareFileReady} onClose={() => (shareFileReady = null)} />
<RestoreDialog
  dialog={restoreDialog}
  onRestore={(entry) => void restoreAutosaveEntry(entry)}
  onKeep={() => void keepBlankLayers()}
  onClose={() => (restoreDialog = null)}
/>

<svelte:window
  onpointerovercapture={onPointerHint}
  onpointerdowncapture={onPointerHint}
  onblur={() => {
    if (selection) selection.shiftHeld = false;
    // A key held when the window loses focus sends no keyup: Space stayed latched (every click
    // panned) and a held X kept the eraser.
    spaceHeld = false;
    if (toolBeforeEraser) {
      setTool(toolBeforeEraser, true);
      toolBeforeEraser = null;
    }
    updateCursor();
  }}
  onkeydown={handleKeyDown}
  onkeyup={handleKeyUp}
  onpaste={handlePaste}
  ondragover={refuseFileDrop}
  ondrop={refuseFileDrop}
  bind:innerWidth={viewportW}
  onresize={() => {
    // Keep the panel inside half the viewport when the window shrinks.
    app.layerPanelWidth = clampPanelWidth(app.layerPanelWidth, window.innerWidth);
    resizeCanvas();
  }}
/>

<div class="flex h-full w-full flex-col bg-canvas-bg">
  <!-- One grid, two arrangements, so switching never re-mounts the toolbar, canvas or panel.
       `inert` while the text or filter dialog is open keeps it modal: it has no full-screen layer to catch
       taps, as one left the Home Screen app's top edge blurred after it closed (iPadOS). -->
  <div
    class="workspace-layout grid min-h-0 flex-1 overflow-hidden"
    inert={replacing || !!textDialog || !!filterDialog}
    style:grid-template-columns="minmax(0, 1fr) auto"
    style:grid-template-rows="auto auto minmax(0, 1fr)"
    style:grid-template-areas={panelBeside
      ? '"row1 row1" "row2 panel" "canvas panel"'
      : '"row1 row1" "row2 row2" "canvas panel"'}
    bind:this={workspaceEl}
  >
    <!-- `contents`: the Toolbar's two rows are grid items themselves (areas row1 / row2). -->
    <div class="contents">
      {#if layersReady}
        <Toolbar
          {setTool}
          {undo}
          {redo}
          {clearLayer}
          fillEnclosed={fillAllEnclosed}
          {applyOutline}
          {cancelOutline}
          canUndo={undoAvailable}
          canRedo={redoAvailable}
          hasSelection={selectionActive}
          hasClipboard={clipboardFull}
          {canCopy}
          {selectAll}
          {deselect}
          selectionMode={selectionState}
          {warpIsMesh}
          {meshSize}
          {meshUntouched}
          {stepMesh}
          {liftBlock}
          {refActive}
          transform={enterFreeTransform}
          distort={() => enterWarp(2, 2)}
          mesh={() => enterWarp(3, 3)}
          flip={flipSelection}
          {toggleKeepProportions}
          applyFloat={() => (endGesture(), resolveFloat(true))}
          cancelFloat={() => (endGesture(), resolveFloat(false))}
          copy={copySelection}
          cut={cutSelection}
          paste={() => void pasteFromMenu()}
          {deleteSelection}
          {saveImage}
          exportPsd={doExportPsd}
          savePsd={doSavePsd}
          saveToFiles={saveToFilesAvailable() ? () => void doSaveToFiles() : null}
          restoreAutosave={() => void openRestoreDialog(autosaveHalted)}
          {memoryUse}
          saveAs={fileAccessAvailable() ? () => void doSaveAs() : null}
          openPsd={() => void doOpenPsd()}
          importReference={() => imageInputEl?.click()}
          importReferenceFromClipboard={() => void importReferenceFromClipboard()}
          newDoc={() => {
            showNewDocDialog = true;
          }}
          resizeDoc={() => {
            showResizeDialog = true;
          }}
          {openFilter}
          openSettings={() => {
            showSettingsDialog = true;
          }}
          {resetView}
          reset100={resetTo100Percent}
          onSettingsChange={debouncedSave}
          {setBrushType}
        />
      {/if}
    </div>

    <div
      class="relative min-h-0 min-w-0 touch-none overflow-hidden bg-canvas-bg"
      style:grid-area="canvas"
      bind:this={canvasClipEl}
    >
      <!-- Pan/zoom box matches slop-animator: no `will-change`, checkerboard behind the canvas. -->
      <div class="absolute touch-none" bind:this={canvasContainerEl}>
        <div class="canvas-checkerboard pointer-events-none absolute inset-0"></div>
        <canvas bind:this={canvasEl} class="relative block touch-none"></canvas>
      </div>
      <!-- The selection overlay covers the whole canvas area rather than just the page, so
           transform handles past the page edge stay visible; it draws through the view transform.
           z-10: a CSS-transformed sibling can composite above a later one on WebKit. -->
      <canvas
        bind:this={selectionOverlayEl}
        class="pointer-events-none absolute inset-0 z-10 h-full w-full touch-none"
      ></canvas>
      <!-- Brush outline + centre dot, styled as slop-animator's (a dark ring with a light halo reads
           on any colour; the old `mix-blend-mode: difference` tinted it). Positioned by transform. -->
      <div
        bind:this={brushCursorEl}
        class="pointer-events-none absolute top-0 left-0 z-20 rounded-full"
        style="display: none; border: 1.5px solid rgba(0,0,0,0.7); box-shadow: 0 0 0 1.5px rgba(255,255,255,0.6);"
      ></div>
      <div
        bind:this={brushDotEl}
        class="pointer-events-none absolute top-0 left-0 z-20 size-[3px] rounded-full"
        style="display: none; background: rgba(0,0,0,0.7); box-shadow: 0 0 0 1px rgba(255,255,255,0.6);"
      ></div>
      <div
        bind:this={eyedropperSwatchEl}
        class="pointer-events-none absolute z-20 h-9 w-9 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
        style="display: none;"
      ></div>
    </div>

    {#if layersReady}
      <div class="flex min-h-0" style:grid-area="panel">
        <LayerPanel
          {layers}
          onWidthChange={debouncedSave}
          onAddText={() => void addText()}
          onEditText={editText}
          {endGesture}
          settlePending={() => {
            endGesture();
            if (selection?.hasFloating) resolveFloat(true);
            if (outlineActive()) cancelOutline();
          }}
          beforeShut={(id) => {
            // A float lifted from a layer being locked or hidden is applied first, with a word: it
            // was applied into the locked or hidden layer later (an edit the lock should refuse).
            if (!selection?.hasFloating || !floatLayer) return;
            if (!isWithin(layers.tree, floatLayer.id, id)) return;
            const name = floatLayer.name;
            endGesture();
            resolveFloat(true);
            flashStatus(`Applied the transform to ${name} first — undo to take it back`);
          }}
        />
      </div>
    {/if}
  </div>

  {#if layersReady}
    <StatusBar {selection} />
  {/if}

  <input
    type="file"
    accept="image/*"
    class="hidden"
    bind:this={imageInputEl}
    onchange={handleImageFile}
  />
  <!-- The PSD MIME types as well as the extension: iPad Safari greys out files whose type the
       `accept` list doesn't name. `image/*`: an image opens as a new document at its size. -->
  <input
    type="file"
    accept=".psd,image/vnd.adobe.photoshop,image/x-photoshop,application/x-photoshop,application/photoshop,application/psd,image/psd,image/*"
    class="hidden"
    bind:this={fileInputEl}
    onchange={handleFileLoad}
  />

  <SettingsDialog
    open={showSettingsDialog}
    onChange={debouncedSave}
    onLayerResolution={setLayerResolution}
    onColourPerType={setColourPerType}
    fonts={fontList.map((f) => ({ key: fontKey(f), label: fontLabel(f) }))}
    onAddFont={(file) => void addFont(file)}
    onRemoveFont={(key) => void removeFont(key)}
    onClose={() => {
      showSettingsDialog = false;
    }}
  />

  <NewDocDialog
    open={showNewDocDialog}
    onConfirm={newDocument}
    onCancel={() => {
      showNewDocDialog = false;
    }}
  />

  <TextDialog
    open={!!textDialog && !textDialog.pending}
    adding={textDialog?.adding ?? false}
    initial={textDialog?.initial ?? DEFAULT_TEXT_SPEC}
    onChange={(spec) => void previewText(spec)}
    onConfirm={(spec) => void confirmText(spec)}
    onCancel={cancelText}
    fonts={fontList}
    checkFont={fontSource}
    onAddFont={addFont}
  />

  <FilterDialog
    open={!!filterDialog}
    initial={filterDialog?.initial ?? FILTER_DEFAULTS.levels}
    histogram={filterDialog?.histogram ?? null}
    scope={filterDialog?.scope ?? ""}
    onChange={(spec) => {
      filterSpec = spec;
      scheduleFilterPreview();
    }}
    onConfirm={confirmFilter}
    onCancel={cancelFilter}
  />

  <ResizeDocDialog
    open={showResizeDialog}
    onConfirm={resizeDocument}
    onCancel={() => {
      showResizeDialog = false;
    }}
  />
</div>
