import { noteAction } from "./diagnostics";
import { interpolationSpacing, type InputPoint } from "./input";
import { drawStroke, widthRange, type BrushSettings } from "./brush";
import { deviceRect, pointsBox, strokePad, unionBox, type Box, type PxRect } from "./dirty-rect";
import { pathSmoothRadius, REST_PX, STAMP_MIN_ROPE_PX, STILL_PX } from "./stroke-smoothing";
import { settledIndex } from "./stroke-freeze";
import type { PressureCurve } from "./pressure-curve";
import { drawInkStroke } from "./ink-brush";
import { drawDryStroke, rng } from "./dry-brush";
import { drawWatercolorStroke } from "./watercolor-brush";
import { drawCalligraphyStroke } from "./calligraphy-brush";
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

import { canvasBacked, type Layer, type LayerManager } from "./layers";
import { StrokeBackup, pushStrokeEdit } from "./undo";
import {
  app,
  activePressureCurve,
  isStrokeTool,
  bumpPixelVersion,
  flashStatus,
  type BrushKind,
} from "./appState.svelte.js";
import type { Selection } from "./selection";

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

export type OtherTool = Exclude<Gesture["kind"], "brush">;

interface StrokeUI {
  readonly layers: LayerManager;
  readonly selection: Selection;
  readonly zoom: number;
  hasRefHandles(): boolean;
  paintBlock(layer: Layer): string;
  hideBrushCursor(): void;
  hideSwatch(): void;
  scheduleComposite(box: Box | null): void;
  runTool(kind: OtherTool, points: InputPoint[], press: boolean, done: boolean): void;
}

export function createStrokeController(ui: StrokeUI) {
  let isDrawing = false;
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

  // A pending frame belongs to one stroke. A quick second press may arrive before it runs.
  let frameId: number | null = null;
  let pendingPoints: InputPoint[] | null = null;
  function cancelFrame() {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = null;
    pendingPoints = null;
  }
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
    const { layers } = ui;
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
    const { layers } = ui;
    if (!strokeArea || !layers) return null;
    const { width: w, height: h } = layer.canvas;
    return deviceRect(strokeArea, w / layers.docWidth, w, h) ?? { x: 0, y: 0, w: 0, h: 0 };
  }

  function handleStroke(rawPoints: InputPoint[], done: boolean) {
    const { layers } = ui;
    if (rawPoints.length === 0 || !layers) return;
    // The pen is down until its release, even when a tool switch already ended its gesture: a palm
    // landing then is still a resting hand (touch-gestures), not a two-finger undo.
    isDrawing = !done;
    if (!done) ui.hideBrushCursor();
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
    const { layers } = ui;
    const g = gesture;
    if (!g?.stroke || g.kind !== "brush" || g.stroke.kind === "blend" || g.line) return;
    if (!app.holdLine || !layers || !strokeBackup || ui.zoom <= 0) return;
    const px = 1 / ui.zoom;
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
    if (held && Math.hypot(pen.x - held.x, pen.y - held.y) * ui.zoom > LOCK_PX) line.heldAt = null;
    const end = snapEnd(curved[0], line.heldAt ?? pen);
    const profile = line.profile ?? pressureProfile(curved);
    return linePoints(curved[0], end, profile, interpolationSpacing(ui.zoom));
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
    const { layers } = ui;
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
    else if (ui.hasRefHandles()) g.kind = "ref";
    else if (tool === "select") g.kind = "select";
    else if (isStrokeTool(tool) || tool === "fill") {
      const layer = layers.active;
      // A reference is drawn from its original, so paint on it would be wiped by its next move:
      // brush, eraser and fill are refused until it is baked.
      const why = ui.paintBlock(layer);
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
          pathSmoothRadius: pathSmoothRadius(app.brushSettings.smoothing, ui.zoom),
          // A resting pen's jitter is on screen too (`holdRestPressure`).
          restRadius: ui.zoom > 0 ? REST_PX / ui.zoom : 0,
          // And a pausing one's, for Sharp corners: the same stillness Stream's pause uses.
          pauseRadius: ui.zoom > 0 ? STILL_PX / ui.zoom : undefined,
        },
      };
      if (ui.selection?.shiftHeld && tool !== "blend") g.line = { profile: null, heldAt: null };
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
    if (g.kind === "eyedropper") ui.hideSwatch();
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
    const { layers, selection } = ui;
    const points = g.line ? lineOf(g, g.line, rawPoints) : curvedPoints(g, rawPoints);

    const press = rawPoints.length === 1 && !done;
    if (g.kind !== "brush") return ui.runTool(g.kind, points, press, done);
    // Brush stroke
    if (!g.stroke) return;
    const { layer } = g.stroke;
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
      noteAction("stroke");
      resetStampState();
      resetBlendState();
    }

    if (fullRedraw || g.line) {
      if (!done) {
        pendingPoints = points;
        if (frameId !== null) return;
        frameId = requestAnimationFrame(() => {
          const latest = pendingPoints;
          pendingPoints = null;
          frameId = null;
          if (!latest) return;
          if (fullRedraw) freezeSettled(latest);
          const box = fullRedraw ? redrawFrame(latest, false) : drawStampLine(latest);
          if (box) layers.composite(box);
        });
        return;
      }
      cancelFrame();
      if (fullRedraw) {
        redrawFrame(points, true);
        preStrokeIdle = setTimeout(releasePreStroke, PRE_STROKE_IDLE_MS);
      } else drawStampLine(points);
      strokeBox = null;
    } else {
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
      ui.scheduleComposite(drawn);
      stampDrawnTo = points.length;
    }
    if (!done) return;
    endStrokeComposite();
    if (strokeBackup) {
      pushStrokeEdit(layers, strokeBackup);
      strokeBackup = null;
    }
    bumpPixelVersion(layer.id, strokeAreaPx(layer));
  }
  function dispose() {
    cancelFrame();
    releasePreStroke();
    gesture = null;
    strokeBackup = null;
    lineRects = [];
    isDrawing = false;
  }
  return {
    handleStroke,
    holdStroke,
    endGesture,
    dispose,
    get active() {
      return gesture !== null;
    },
    get kind() {
      return gesture?.kind;
    },
    get isDrawing() {
      return isDrawing;
    },
    discardReferenceDrag() {
      if (gesture?.kind === "ref") gesture = null;
    },
    streamline: () => (gesture?.kind === "brush" && !gesture.line ? app.streamline / 100 : 0),
    minRopePx: () => {
      if (gesture?.line) return 0; // a straight line's end is at the pen
      const k = gesture?.stroke?.kind;
      return k === "pencil" || k === "charcoal" || k === "airbrush" || k === "blend"
        ? STAMP_MIN_ROPE_PX
        : 0;
    },
  };
}
