/**
 * Selection & Transform system.
 *
 * Two-stage flow:
 *   1. Select: drag rect, ellipse or lasso path → marching ants on the actual shape (no lift, no handles).
 *   2. Transform: drag inside the selection → pixels are lifted into a floating canvas;
 *      bounding-box handles appear (corners=non-uniform scale, sides=skew, rotate handle, drag inside=move).
 *
 * Transform is a 6-parameter affine matrix applied around the rect's local coordinates.
 * Press Enter to commit, Escape to cancel.
 */
import { canvasBacked } from "./canvas-backed";
import { dragBox, ellipsePoints } from "./ellipse-marquee";
import { gridUntouched } from "./mesh-size";

export interface SelectionRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 2D affine matrix [[a, c, e], [b, d, f], [0, 0, 1]]. */
export interface Mat {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/** A marquee's shape while it is drawn. An ellipse is kept as a lasso polygon once drawn. */
export type SelectionMode = "rect" | "ellipse" | "lasso";
export type SelectionState = "idle" | "selected" | "transforming" | "warping";

type Handle = "tl" | "tr" | "bl" | "br" | "t" | "b" | "l" | "r" | "rotate" | "move" | "grid" | null;

const HANDLE_SIZE = 8;
const ROTATE_OFFSET = 20;
/** Smallest scale magnitude a corner drag can reach (from slop-animator's ref-transform.ts). */
export const MIN_SCALE = 0.05;

/** Floor a scale's MAGNITUDE at MIN_SCALE, keeping its sign. Releasing a corner exactly on its
 *  anchor used to leave scale 0 — a non-invertible matrix that froze the float for good. */
export function floorScale(v: number): number {
  return v < 0 ? Math.min(-MIN_SCALE, v) : Math.max(MIN_SCALE, v);
}
/** Minimum hit half-width in screen pixels — hit areas grow at low zoom so handles stay grabbable. */
const MIN_HIT_PX = 12;
/** Below this many screen px a side, the handles' hit areas would cover a float whole. */
const SMALL_FLOAT_PX = 4 * MIN_HIT_PX;

/** Rotation cursor (CSS has no built-in 'rotate'). White halo + black stroke for legibility on any background. Hot-spot at center. */
const ROTATE_CURSOR_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" stroke="white" stroke-width="4"/>' +
  '<path d="M21 3v5h-5" stroke="white" stroke-width="4"/>' +
  '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" stroke="black" stroke-width="2"/>' +
  '<path d="M21 3v5h-5" stroke="black" stroke-width="2"/>' +
  "</svg>";
const ROTATE_CURSOR = `url("data:image/svg+xml;utf8,${encodeURIComponent(ROTATE_CURSOR_SVG)}") 12 12, crosshair`;

const IDENTITY: Mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

function identity(): Mat {
  return { ...IDENTITY };
}

function multiply(a: Mat, b: Mat): Mat {
  return {
    a: a.a * b.a + a.c * b.b,
    b: a.b * b.a + a.d * b.b,
    c: a.a * b.c + a.c * b.d,
    d: a.b * b.c + a.d * b.d,
    e: a.a * b.e + a.c * b.f + a.e,
    f: a.b * b.e + a.d * b.f + a.f,
  };
}

function applyPoint(m: Mat, x: number, y: number): { x: number; y: number } {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

function invert(m: Mat): Mat {
  const det = m.a * m.d - m.b * m.c;
  return {
    a: m.d / det,
    b: -m.b / det,
    c: -m.c / det,
    d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det,
    f: (m.b * m.e - m.a * m.f) / det,
  };
}

/** Transform a vector (no translation) by the linear part of m. */
function applyVec(m: Mat, x: number, y: number): { x: number; y: number } {
  return { x: m.a * x + m.c * y, y: m.b * x + m.d * y };
}

/** Inverse of the linear (2x2) part applied to a vector. */
function invertVec(m: Mat, x: number, y: number): { x: number; y: number } {
  const det = m.a * m.d - m.b * m.c;
  return { x: (m.d * x - m.c * y) / det, y: (-m.b * x + m.a * y) / det };
}

/**
 * `m` with a mirror about the float's own centre applied FIRST, in its local (untransformed) space:
 * `m · T(c) · S · T(-c)`. Local, not world, so a rotated float flips along its own axis — the same
 * frame the scale handles work in (`updateDrag` right-multiplies them the same way). Flipping twice
 * is the identity.
 */
export function flipMatrix(m: Mat, rect: SelectionRect, axis: "h" | "v"): Mat {
  const cx = rect.x + rect.w / 2,
    cy = rect.y + rect.h / 2;
  const mirror: Mat =
    axis === "h"
      ? { a: -1, b: 0, c: 0, d: 1, e: 2 * cx, f: 0 }
      : { a: 1, b: 0, c: 0, d: -1, e: 0, f: 2 * cy };
  return multiply(m, mirror);
}

/**
 * A corner scale about the OPPOSITE (anchor) corner, in local rect coords. `keepProportions` uses
 * one signed factor — the pointer's offset from the anchor projected onto the anchor→corner
 * diagonal — so the aspect holds and crossing the anchor flips both axes; off, each axis follows the
 * pointer on its own.
 */
export function cornerScaleMatrix(
  handle: "tl" | "tr" | "bl" | "br",
  r: SelectionRect,
  mouseLocal: { x: number; y: number },
  keepProportions: boolean,
): Mat {
  const left = handle === "tl" || handle === "bl";
  const top = handle === "tl" || handle === "tr";
  const ax = left ? r.x + r.w : r.x;
  const ay = top ? r.y + r.h : r.y;
  const denomX = (left ? r.x : r.x + r.w) - ax;
  const denomY = (top ? r.y : r.y + r.h) - ay;
  let sx = denomX !== 0 ? (mouseLocal.x - ax) / denomX : 1;
  let sy = denomY !== 0 ? (mouseLocal.y - ay) / denomY : 1;
  if (keepProportions) {
    const len2 = denomX * denomX + denomY * denomY;
    const k = len2 !== 0 ? ((mouseLocal.x - ax) * denomX + (mouseLocal.y - ay) * denomY) / len2 : 1;
    sx = sy = k;
  }
  // FLOORED, sign kept. Released
  // exactly on the anchor the factor is 0, the matrix is SINGULAR, and the next `invert(matrix)`
  // (hit-testing, and the following drag's `mouseLocal`) is NaN: the float stops responding and can
  // never be grabbed again. Guarding the divisor alone could not catch this — the divisor is the
  // rect's own width. Crossing the anchor still mirrors; it just cannot land on zero.
  sx = floorScale(sx);
  sy = floorScale(sy);
  // T(ax, ay) · Scale(sx, sy) · T(−ax, −ay)
  return { a: sx, b: 0, c: 0, d: sy, e: ax * (1 - sx), f: ay * (1 - sy) };
}

/** A side stretch: ONE axis, anchored at the opposite side, in local rect coords. Shift-drag
 *  skews instead (see updateDrag). */
export function sideStretchMatrix(
  handle: "t" | "b" | "l" | "r",
  r: SelectionRect,
  mouseLocal: { x: number; y: number },
): Mat {
  if (handle === "l" || handle === "r") {
    const ax = handle === "r" ? r.x : r.x + r.w;
    const denom = (handle === "r" ? r.x + r.w : r.x) - ax;
    const sx = floorScale(denom !== 0 ? (mouseLocal.x - ax) / denom : 1); // see cornerScaleMatrix
    return { a: sx, b: 0, c: 0, d: 1, e: ax * (1 - sx), f: 0 };
  }
  const ay = handle === "b" ? r.y : r.y + r.h;
  const denom = (handle === "b" ? r.y + r.h : r.y) - ay;
  const sy = floorScale(denom !== 0 ? (mouseLocal.y - ay) / denom : 1); // see cornerScaleMatrix
  return { a: 1, b: 0, c: 0, d: sy, e: 0, f: ay * (1 - sy) };
}

export class Selection {
  state: SelectionState = "idle";
  rect: SelectionRect | null = null;
  mode: SelectionMode = "rect";
  matrix: Mat = identity();
  /** Warp control points in CSS coords, indexed [row][col]. Only meaningful in 'warping' state.
   *  warpGrid[0][0] = TL, warpGrid[0][cols-1] = TR, warpGrid[rows-1][cols-1] = BR, warpGrid[rows-1][0] = BL. */
  warpGrid: { x: number; y: number }[][] = [];
  warpRows = 2;
  warpCols = 2;
  floatingPixels: HTMLCanvasElement | null = null;
  /** Handles without a float: the pixels stay in their layer, which the caller re-draws as the
   *  matrix changes (a reference layer). Nothing is pending, so `hasFloating` is false. */
  handlesOnly = false;
  /** The float was lifted out of its layer (`liftPixels`), not pasted in: see `liftUntouched`. */
  private lifted = false;

  /** Lasso path points (CSS coords) */
  private lassoPoints: { x: number; y: number }[] = [];
  /** Closed lasso path for clipping/hit-testing */
  private lassoPath: Path2D | null = null;

  private dragging: Handle = null;
  private dragGridIdx: { row: number; col: number } | null = null;
  /** Set transiently by hitTest() so startDrag() can pick up the right grid cell. */
  private hitGridIdx: { row: number; col: number } | null = null;
  private dragStart = { x: 0, y: 0 };
  private matrixStart: Mat = identity();
  private warpGridStart: { x: number; y: number }[][] = [];
  private isCreating = false;
  private createStart = { x: 0, y: 0 };
  private marchOffset = 0;
  private animFrame = 0;

  private overlayCanvas: HTMLCanvasElement;
  private overlayCtx: CanvasRenderingContext2D;

  /** Corners keep the aspect ratio (Shift inverts this while dragging). */
  keepProportions = true;
  /** Shift held: side handles skew instead of stretching, corners invert keepProportions. */
  shiftHeld = false;

  /** Page units → overlay-canvas pixels. The overlay covers the whole canvas area, not just the
   *  page, so handles past the page edge stay visible (a page-sized import put them all there);
   *  this carries the view's pan/zoom/rotation and the pixel ratio. Read every frame: finger
   *  pans and pinches move the view without a change callback. */
  viewTransform: () => DOMMatrix = () => new DOMMatrix();

  /** The page (document) size. A NEW selection is kept on it — a gesture may start and end off the
   *  page, but a marquee or lasso never reaches past its edge. Moving a float is not limited. */
  pageSize: { w: number; h: number } | null = null;

  private onPage(x: number, y: number): { x: number; y: number } {
    return this.pageSize ? clampToPage({ x, y }, this.pageSize.w, this.pageSize.h) : { x, y };
  }

  /** Layer pixels per page unit (the document's pixel ratio): a moved float lands on whole ones. */
  pixelRatio: () => number = () => 1;

  /** Current viewport zoom — used to keep handle hit areas at a constant screen-pixel size. */
  screenScale = 1;

  onCommit: (() => void) | null = null;
  onCancel: (() => void) | null = null;
  onChange: (() => void) | null = null;
  /** Fires when state, mode, or warp grid resolution changes — for UI reactivity. */
  onStateChange: (() => void) | null = null;

  constructor(overlayCanvas: HTMLCanvasElement) {
    this.overlayCanvas = overlayCanvas;
    this.overlayCtx = overlayCanvas.getContext("2d")!;
  }

  get active(): boolean {
    return this.state !== "idle";
  }

  get hasFloating(): boolean {
    return (
      (this.state === "transforming" || this.state === "warping") &&
      this.floatingPixels !== null &&
      !this.handlesOnly
    );
  }

  get isDragging(): boolean {
    return this.dragging !== null;
  }

  /**
   * Doc-space points outlining the current selection bounds for the floating
   * action panel. Returns null when there is no anchorable bbox (idle, or
   * mid-creation when the bbox is still degenerate).
   */
  getScreenBounds(): { x: number; y: number }[] | null {
    if (!this.rect || this.state === "idle" || this.isCreating) return null;
    if (this.state === "warping" && this.warpGrid.length === this.warpRows) {
      return outerPerimeter(this.warpGrid, this.warpRows, this.warpCols);
    }
    if (this.state === "transforming") {
      const c = this.transformedCorners();
      return [c.tl, c.tr, c.br, c.bl];
    }
    // 'selected' — rect or lasso, both use this.rect's AABB.
    const r = this.rect;
    return [
      { x: r.x, y: r.y },
      { x: r.x + r.w, y: r.y },
      { x: r.x + r.w, y: r.y + r.h },
      { x: r.x, y: r.y + r.h },
    ];
  }

  /** Begin creating a new selection (clears any existing one). */
  startCreate(x: number, y: number) {
    ({ x, y } = this.onPage(x, y));
    this.cancel();
    this.isCreating = true;
    this.createStart = { x, y };
    this.rect = { x, y, w: 0, h: 0 };
    this.lassoPoints = [{ x, y }];
    this.lassoPath = null;
    this.state = "selected";
    this.onStateChange?.();
  }

  updateCreate(x: number, y: number) {
    if (!this.isCreating) return;
    ({ x, y } = this.onPage(x, y));

    if (this.mode === "lasso") {
      this.lassoPoints.push({ x, y });
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const p of this.lassoPoints) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      this.rect = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    } else if (this.mode === "ellipse") {
      // Shift makes a circle.
      this.rect = dragBox(this.createStart, { x, y }, this.shiftHeld, this.pageSize);
      this.lassoPoints = ellipsePoints(this.rect);
    } else {
      this.rect = dragBox(this.createStart, { x, y }, false, null);
    }
    this.drawOverlay();
  }

  endCreate() {
    // A paste mid-press ended the create (pasteFloat): the release must not treat the float as
    // the marquee — it dropped a small paste as a tap and reset the float's matrix.
    if (!this.isCreating) return;
    this.isCreating = false;
    // A tap (or a drag under 3 SCREEN px a side) makes no marquee. It was 3 page px: zoomed out a
    // tap's jitter kept a speck of a marquee that clipped the next stroke, and zoomed in a
    // deliberate thin drag was dropped (2026-10-17 review).
    const s = this.screenScale;
    if (!this.rect || this.rect.w * s < 3 || this.rect.h * s < 3) {
      this.clear();
      return;
    }
    if (this.mode !== "rect" && this.lassoPoints.length > 2) {
      const path = new Path2D();
      path.moveTo(this.lassoPoints[0].x, this.lassoPoints[0].y);
      for (let i = 1; i < this.lassoPoints.length; i++) {
        path.lineTo(this.lassoPoints[i].x, this.lassoPoints[i].y);
      }
      path.closePath();
      this.lassoPath = path;
    }
    this.matrix = identity();
    this.drawOverlay();
  }

  /** Replace any selection with a plain rectangle (Select all). Drops a float without committing
   *  it — the caller decides what happens to one first. */
  selectRect(rect: SelectionRect) {
    this.cancel();
    this.rect = { ...rect };
    this.lassoPoints = [];
    this.lassoPath = null;
    this.matrix = identity();
    this.state = "selected";
    this.onStateChange?.();
    this.drawOverlay();
  }

  /** Copy the selected pixels (lasso-clipped if a lasso) into a new canvas at the source's
   *  physical resolution. The source is left untouched. */
  copyPixels(srcCtx: CanvasRenderingContext2D, dpr: number): HTMLCanvasElement | null {
    if (!this.rect) return null;
    const r = this.rect;
    const lasso = !!this.lassoPath;
    // A lasso's box takes every pixel its outline touches: the hole is cut along the outline as
    // drawn, and a rounded box left the outer part of a pixel at its edge cleared but never copied.
    const px = lasso ? Math.floor(r.x * dpr) : Math.round(r.x * dpr);
    const py = lasso ? Math.floor(r.y * dpr) : Math.round(r.y * dpr);
    const pw = lasso ? Math.ceil((r.x + r.w) * dpr) - px : Math.round(r.w * dpr);
    const ph = lasso ? Math.ceil((r.y + r.h) * dpr) - py : Math.round(r.h * dpr);
    if (pw <= 0 || ph <= 0) return null;
    // A refused canvas can look valid but contain no pixels. Never clear the source
    // or change the marquee until we know the destination has storage.
    const cvs = document.createElement("canvas");
    cvs.width = pw;
    cvs.height = ph;
    if (!canvasBacked(cvs)) {
      cvs.width = 0;
      return null;
    }
    // The selection takes the whole layer pixels it copied: a marquee dragged at zoom or with the
    // Pencil has fractional edges, and clearing / redrawing at those while copying whole pixels
    // blurred the art on an untouched lift + Apply (and left a faint line at the edge). A lasso's
    // bounds snap; its outline stays as drawn.
    this.rect = { x: px / dpr, y: py / dpr, w: pw / dpr, h: ph / dpr };

    const ctx = cvs.getContext("2d")!;

    if (lasso) {
      ctx.save();
      // Relative to the copied pixels' corner, so the clip lands exactly where the hole is cut. It
      // was relative to the unsnapped box: up to half a pixel off, so an untouched lift + Apply
      // left a faded line along the outline.
      const clipPath = new Path2D();
      for (let i = 0; i < this.lassoPoints.length; i++) {
        const lx = this.lassoPoints[i].x * dpr - px;
        const ly = this.lassoPoints[i].y * dpr - py;
        if (i === 0) clipPath.moveTo(lx, ly);
        else clipPath.lineTo(lx, ly);
      }
      clipPath.closePath();
      ctx.clip(clipPath);
      ctx.drawImage(srcCtx.canvas, px, py, pw, ph, 0, 0, pw, ph);
      ctx.restore();
    } else {
      ctx.drawImage(srcCtx.canvas, px, py, pw, ph, 0, 0, pw, ph);
    }
    return cvs;
  }

  /** Clear the selected region (rect or lasso-clipped) from the source. */
  clearRegion(srcCtx: CanvasRenderingContext2D, dpr: number): void {
    if (!this.rect) return;
    const r = this.rect;
    if (this.lassoPath) {
      srcCtx.save();
      const srcClip = new Path2D();
      for (let i = 0; i < this.lassoPoints.length; i++) {
        const lx = this.lassoPoints[i].x * dpr;
        const ly = this.lassoPoints[i].y * dpr;
        if (i === 0) srcClip.moveTo(lx, ly);
        else srcClip.lineTo(lx, ly);
      }
      srcClip.closePath();
      srcCtx.resetTransform();
      srcCtx.clip(srcClip);
      srcCtx.clearRect(0, 0, srcCtx.canvas.width, srcCtx.canvas.height);
      srcCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      srcCtx.restore();
    } else {
      srcCtx.clearRect(r.x, r.y, r.w, r.h);
    }
  }

  /**
   * Lift pixels from source canvas into a new canvas (using lasso clip if available).
   * The source canvas is cleared in the lifted region. Returns the lifted canvas.
   * Caller is responsible for passing the result to beginTransform().
   */
  liftPixels(srcCtx: CanvasRenderingContext2D, dpr: number): HTMLCanvasElement | null {
    const cvs = this.copyPixels(srcCtx, dpr);
    if (!cvs) return null;
    this.clearRegion(srcCtx, dpr);
    this.lifted = true;
    return cvs;
  }

  /**
   * The float is a lift still lying exactly where it was lifted from (never moved, or moved back;
   * a warp with every point at its start). Applying it must change nothing, so the caller puts the
   * layer back as it was before the lift instead of drawing the float (2026-11-13): a lasso's copy
   * and its hole are both cut through the outline's antialiased clip, and the copy drawn back over
   * the hole gives a − c(1 − c)a² along it — the art faded to ~75% alpha where the lasso crossed
   * it. A moved float is drawn as before: both edges are then real, antialiased cuts.
   */
  get liftUntouched(): boolean {
    if (!this.lifted || !this.rect || !this.hasFloating) return false;
    if (this.state === "warping") {
      return gridUntouched(
        this.warpGrid,
        sampleGrid(this.rect, IDENTITY, this.warpRows, this.warpCols),
      );
    }
    const m = this.matrix;
    return m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.e === 0 && m.f === 0;
  }

  /** Enter the transforming state with the lifted pixels. */
  beginTransform(pixels: HTMLCanvasElement) {
    this.floatingPixels = pixels;
    this.matrix = identity();
    this.state = "transforming";
    this.drawOverlay();
    this.onStateChange?.();
  }

  /** Mirror the float about its own centre. Free transform only (a warp has its own grid). */
  flip(axis: "h" | "v") {
    if (this.state !== "transforming" || !this.rect) return;
    this.matrix = flipMatrix(this.matrix, this.rect, axis);
    this.drawOverlay();
    this.onChange?.();
  }

  /** Start a floating transform from external pixels (paste), drawn into `rect` (doc units). */
  /** Float `pixels` over `rect` with transform handles. `matrix` starts it already placed: a
   *  reference floats its full-size original under the matrix that puts it where it sits. */
  pasteFloat(pixels: HTMLCanvasElement, rect: SelectionRect, matrix?: Mat, handlesOnly = false) {
    this.handlesOnly = handlesOnly;
    this.lifted = false;
    this.isCreating = false; // the rest of a held marquee press would rewrite the float's rect
    this.rect = { ...rect };
    this.mode = "rect";
    this.lassoPath = null;
    this.lassoPoints = [];
    this.beginTransform(pixels);
    if (matrix) {
      this.matrix = { ...matrix };
      this.drawOverlay();
    }
  }

  /**
   * Enter warp/distort mode with a `rows × cols` grid of control points (≥ 2 each).
   * 2×2 = 4-corner distort; 3×3 = 2-segment mesh; etc. Initializes the grid by
   * sampling matrix-transformed rect coords uniformly. Requires lifted pixels.
   */
  beginWarp(rows = 2, cols = 2) {
    if (!this.rect || !this.floatingPixels) return;
    if (rows < 2 || cols < 2) return;
    this.dropDrag();
    this.warpGrid = sampleGrid(this.rect, this.matrix, rows, cols);
    this.warpRows = rows;
    this.warpCols = cols;
    this.state = "warping";
    this.drawOverlay();
    this.onStateChange?.();
  }

  /**
   * Resample the current warp grid to a new resolution via bilinear interpolation
   * over each existing cell. Preserves user edits when increasing density.
   */
  densifyWarp(rows: number, cols: number) {
    if (this.state !== "warping") return;
    if (rows < 2 || cols < 2) return;
    if (rows === this.warpRows && cols === this.warpCols) return;
    this.dropDrag();
    this.warpGrid = resampleGrid(this.warpGrid, this.warpRows, this.warpCols, rows, cols);
    this.warpRows = rows;
    this.warpCols = cols;
    this.drawOverlay();
    this.onStateChange?.();
  }

  /** A drag held across a grid change ends there: its next move rebuilt the grid from the copy
   *  taken at its press — the old density (rows and grid disagreed, so drawing and hit-testing
   *  threw and Apply lost the lifted pixels) or, from a free-transform drag, no grid at all. The
   *  rest of the press does nothing. */
  private dropDrag() {
    this.dragging = null;
    this.dragGridIdx = null;
  }

  /** One screen pixel in document units. The overlay lives inside the zoomed container, so
   *  everything drawn on it is scaled by the zoom unless sized with this. */
  private get px(): number {
    return 1 / this.screenScale;
  }

  /** Hit half-width in document px — a constant MIN_HIT_PX on screen, matching the handles. */
  private hitTolerance(): number {
    return MIN_HIT_PX * this.px;
  }

  hitTest(x: number, y: number): Handle {
    if (!this.rect) return null;

    if (this.state === "selected") {
      // No handles in 'selected' state — only inside/outside the actual shape.
      // The marquee's own shape, not the tool's mode: switching Lasso → Select set the mode to rect,
      // and a lasso marquee then hit-tested, clipped and showed as its box while Delete and a lift
      // still took the lasso (2026-10-17 review). `mode` only shapes a marquee being drawn.
      if (this.lassoPath) {
        // With no transform set, the path and (x, y) are both in page units.
        const ctx = this.overlayCtx;
        ctx.save();
        ctx.resetTransform();
        const inside = ctx.isPointInPath(this.lassoPath, x, y);
        ctx.restore();
        return inside ? "move" : null;
      }
      const r = this.rect;
      return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h ? "move" : null;
    }

    const tol = this.hitTolerance();

    if (this.state === "warping") {
      // Hit-test every grid control point.
      for (let r = 0; r < this.warpRows; r++) {
        for (let c = 0; c < this.warpCols; c++) {
          const p = this.warpGrid[r][c];
          if (Math.abs(x - p.x) < tol && Math.abs(y - p.y) < tol) {
            this.hitGridIdx = { row: r, col: c };
            return "grid";
          }
        }
      }
      this.hitGridIdx = null;
      // Inside the outer perimeter → drag-to-move-all.
      const perim = outerPerimeter(this.warpGrid, this.warpRows, this.warpCols);
      return this.pointInsideQuad(x, y, perim) ? "move" : null;
    }

    if (this.state !== "transforming") return null;

    const corners = this.transformedCorners();
    const sides = this.transformedSides(corners);
    const rotateHandle = this.rotateHandlePos(corners);

    // `+ 2` is screen px, like the handle offset. A document-px pad swallowed the side handle once
    // the view was zoomed out far enough to fit an HD canvas.
    const rotR = tol + 2 * this.px;
    if ((x - rotateHandle.x) ** 2 + (y - rotateHandle.y) ** 2 < rotR * rotR) return "rotate";

    // A float under SMALL_FLOAT_PX on screen a side: inside it moves, and the handles are grabbed
    // from just outside. Their hit areas (MIN_HIT_PX each way) otherwise covered all of it, so a
    // small paste or lift could be scaled but never moved (2026-10-17 review).
    const side = Math.min(
      Math.hypot(corners.tr.x - corners.tl.x, corners.tr.y - corners.tl.y),
      Math.hypot(corners.bl.x - corners.tl.x, corners.bl.y - corners.tl.y),
    );
    if (side * this.screenScale < SMALL_FLOAT_PX && this.pointInsideTransformedBox(x, y))
      return "move";

    const cornerHandles: { handle: Handle; p: { x: number; y: number } }[] = [
      { handle: "tl", p: corners.tl },
      { handle: "tr", p: corners.tr },
      { handle: "bl", p: corners.bl },
      { handle: "br", p: corners.br },
    ];
    for (const c of cornerHandles) {
      if (Math.abs(x - c.p.x) < tol && Math.abs(y - c.p.y) < tol) {
        return c.handle;
      }
    }

    const sideHandles: { handle: Handle; p: { x: number; y: number } }[] = [
      { handle: "t", p: sides.t },
      { handle: "b", p: sides.b },
      { handle: "l", p: sides.l },
      { handle: "r", p: sides.r },
    ];
    for (const s of sideHandles) {
      if (Math.abs(x - s.p.x) < tol && Math.abs(y - s.p.y) < tol) {
        return s.handle;
      }
    }

    // Inside the transformed bounding box → move.
    return this.pointInsideTransformedBox(x, y) ? "move" : null;
  }

  startDrag(handle: Handle, x: number, y: number) {
    this.dragging = handle;
    this.dragStart = { x, y };
    this.matrixStart = { ...this.matrix };
    this.warpGridStart = this.warpGrid.map((row) => row.map((p) => ({ ...p })));
    this.dragGridIdx = handle === "grid" ? this.hitGridIdx : null;
  }

  updateDrag(x: number, y: number) {
    if (!this.dragging || !this.rect) return;
    const dx = x - this.dragStart.x;
    const dy = y - this.dragStart.y;

    if (this.state === "warping") {
      if (this.dragging === "move") {
        this.warpGrid = this.warpGridStart.map((row) =>
          row.map((p) => ({ x: p.x + dx, y: p.y + dy })),
        );
      } else if (this.dragging === "grid" && this.dragGridIdx) {
        const { row, col } = this.dragGridIdx;
        this.warpGrid = this.warpGridStart.map((rArr, r) =>
          rArr.map((p, c) => (r === row && c === col ? { x: p.x + dx, y: p.y + dy } : { ...p })),
        );
      }
      this.drawOverlay();
      this.onChange?.();
      return;
    }

    if (this.state !== "transforming") return;
    const r = this.rect;

    switch (this.dragging) {
      case "move": {
        // By whole layer pixels, as the Move tool: a float lifted on the pixel grid stays on it, so
        // Apply draws it back without resampling. The raw pointer delta landed it between pixels
        // and every lift + move + Apply blurred the art a little more (2026-10-17 review). A turned
        // or scaled float is resampled anyway; this only steps its moves.
        const k = this.pixelRatio();
        this.matrix = {
          ...this.matrixStart,
          e: this.matrixStart.e + Math.round(dx * k) / k,
          f: this.matrixStart.f + Math.round(dy * k) / k,
        };
        break;
      }

      case "tl":
      case "tr":
      case "bl":
      case "br": {
        const mouseLocal = applyPoint(invert(this.matrixStart), x, y);
        const keep = this.keepProportions !== this.shiftHeld;
        const scale = cornerScaleMatrix(this.dragging, r, mouseLocal, keep);
        this.matrix = multiply(this.matrixStart, scale);
        break;
      }

      case "l":
      case "r": {
        if (!this.shiftHeld) {
          const mouseLocal = applyPoint(invert(this.matrixStart), x, y);
          this.matrix = multiply(this.matrixStart, sideStretchMatrix(this.dragging, r, mouseLocal));
          break;
        }
        // Shift: skew. Drag a vertical side; the opposite vertical side is anchored.
        // Translate the dragged side by (dx, dy) in world coords, leaving the opposite side fixed.
        const dl = invertVec(this.matrixStart, dx, dy);
        const ax = this.dragging === "r" ? r.x : r.x + r.w; // anchored x in local coords
        const sign = this.dragging === "r" ? 1 : -1;
        // T_local: a' = 1 + sign*dl.x/rw, b' = sign*dl.y/rw, c'=0, d'=1, e' = -ax*sign*dl.x/rw + (anchor offset)
        // Derivation in commit message.
        const k = sign / r.w;
        const sx = floorScale(1 + dl.x * k); // a skew drag can also collapse the width
        const tLocal: Mat = {
          a: sx,
          b: dl.y * k,
          c: 0,
          d: 1,
          e: ax * (1 - sx),
          f: -ax * dl.y * k,
        };
        this.matrix = multiply(this.matrixStart, tLocal);
        break;
      }

      case "t":
      case "b": {
        if (!this.shiftHeld) {
          const mouseLocal = applyPoint(invert(this.matrixStart), x, y);
          this.matrix = multiply(this.matrixStart, sideStretchMatrix(this.dragging, r, mouseLocal));
          break;
        }
        // Shift: skew.
        const dl = invertVec(this.matrixStart, dx, dy);
        const ay = this.dragging === "b" ? r.y : r.y + r.h;
        const sign = this.dragging === "b" ? 1 : -1;
        const k = sign / r.h;
        const sy = floorScale(1 + dl.y * k);
        const tLocal: Mat = {
          a: 1,
          b: 0,
          c: dl.x * k,
          d: sy,
          e: -ay * dl.x * k,
          f: ay * (1 - sy),
        };
        this.matrix = multiply(this.matrixStart, tLocal);
        break;
      }

      case "rotate": {
        const center = applyPoint(this.matrixStart, r.x + r.w / 2, r.y + r.h / 2);
        const startAngle = Math.atan2(this.dragStart.y - center.y, this.dragStart.x - center.x);
        const currAngle = Math.atan2(y - center.y, x - center.x);
        const theta = currAngle - startAngle;
        const cos = Math.cos(theta);
        const sin = Math.sin(theta);
        // Rotate around world center: M_new = T(c) * R(theta) * T(-c) * M_start
        const tx = center.x - cos * center.x + sin * center.y;
        const ty = center.y - sin * center.x - cos * center.y;
        const rotWorld: Mat = { a: cos, b: sin, c: -sin, d: cos, e: tx, f: ty };
        this.matrix = multiply(rotWorld, this.matrixStart);
        break;
      }
    }

    this.drawOverlay();
    this.onChange?.();
  }

  endDrag() {
    const warped = this.state === "warping" && this.dragging !== null;
    this.dragging = null;
    // A bent grid changes what the mesh density control offers (see `warpUntouched`).
    if (warped) this.onStateChange?.();
  }

  /** While warping: the grid is unbent — every point lies where its four corners alone put it —
   *  so fewer points would lose nothing. Measured against the grid's OWN corners (2026-11-13), not
   *  where the warp began: dragging the whole mesh moves every point but not the matrix, and an
   *  unbent mesh that had been moved was refused − / W as "would lose the bends". */
  get warpUntouched(): boolean {
    if (this.state !== "warping" || !this.rect) return false;
    const g = this.warpGrid;
    const rows = this.warpRows;
    const cols = this.warpCols;
    const corners = [
      [g[0][0], g[0][cols - 1]],
      [g[rows - 1][0], g[rows - 1][cols - 1]],
    ];
    return gridUntouched(g, resampleGrid(corners, 2, 2, rows, cols));
  }

  commit() {
    if (this.hasFloating) {
      this.onCommit?.();
    }
    this.clear();
  }

  cancel() {
    if (this.hasFloating) {
      this.onCancel?.();
    }
    this.clear();
  }

  /**
   * Apply a clip path matching the current selection (rect or lasso) to the given context.
   * Coords are CSS pixels — caller's ctx must already have its dpr transform set.
   * Only meaningful in 'selected' state; returns true if a clip was applied.
   */
  /** The marquee's shape as a path (doc units), to clip by later whatever happens to the marquee
   *  meanwhile; null with no marquee. */
  clipPath(): Path2D | null {
    if (this.state !== "selected" || !this.rect) return null;
    if (this.lassoPath) return new Path2D(this.lassoPath);
    const p = new Path2D();
    p.rect(this.rect.x, this.rect.y, this.rect.w, this.rect.h);
    return p;
  }

  applyClip(ctx: CanvasRenderingContext2D): boolean {
    if (this.state !== "selected" || !this.rect) return false;
    if (this.lassoPath) {
      ctx.clip(this.lassoPath);
    } else {
      ctx.beginPath();
      ctx.rect(this.rect.x, this.rect.y, this.rect.w, this.rect.h);
      ctx.clip();
    }
    return true;
  }

  /** Render the floating pixels into the given context, applying the current transform/warp. */
  renderFloatingTo(ctx: CanvasRenderingContext2D) {
    if (!this.floatingPixels || !this.rect) return;
    if (this.state === "transforming") {
      const m = this.matrix;
      ctx.save();
      try {
        ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
        ctx.drawImage(this.floatingPixels, this.rect.x, this.rect.y, this.rect.w, this.rect.h);
      } finally {
        ctx.restore();
      }
    } else if (this.state === "warping") {
      drawWarpedMesh(
        ctx,
        this.floatingPixels,
        this.rect,
        this.warpGrid,
        this.warpRows,
        this.warpCols,
      );
    }
  }

  private clear() {
    const wasActive = this.state !== "idle";
    this.rect = null;
    this.floatingPixels = null;
    this.handlesOnly = false;
    this.lifted = false;
    this.lassoPoints = [];
    this.lassoPath = null;
    this.matrix = identity();
    this.warpGrid = [];
    this.warpGridStart = [];
    this.warpRows = 2;
    this.warpCols = 2;
    this.dragGridIdx = null;
    this.hitGridIdx = null;
    this.isCreating = false;
    this.dragging = null;
    this.state = "idle";
    cancelAnimationFrame(this.animFrame);
    this.overlayCtx.resetTransform();
    this.overlayCtx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
    // The Move box isn't part of the selection: put it back (Esc or Deselect under Move wiped it).
    if (this.moveBox) this.drawOverlay();
    if (wasActive) this.onStateChange?.();
  }

  getCursor(handle: Handle): string {
    switch (handle) {
      case "move":
        return "move";
      case "rotate":
        return ROTATE_CURSOR;
      case "tl":
      case "br":
        return "nwse-resize";
      case "tr":
      case "bl":
        return "nesw-resize";
      case "l":
      case "r":
        return "ew-resize";
      case "t":
      case "b":
        return "ns-resize";
      case "grid":
        return "grab";
      default:
        return "crosshair";
    }
  }

  private transformedCorners() {
    const r = this.rect!;
    const m = this.matrix;
    return {
      tl: applyPoint(m, r.x, r.y),
      tr: applyPoint(m, r.x + r.w, r.y),
      bl: applyPoint(m, r.x, r.y + r.h),
      br: applyPoint(m, r.x + r.w, r.y + r.h),
    };
  }

  private transformedSides(c: ReturnType<Selection["transformedCorners"]>) {
    return {
      t: { x: (c.tl.x + c.tr.x) / 2, y: (c.tl.y + c.tr.y) / 2 },
      b: { x: (c.bl.x + c.br.x) / 2, y: (c.bl.y + c.br.y) / 2 },
      l: { x: (c.tl.x + c.bl.x) / 2, y: (c.tl.y + c.bl.y) / 2 },
      r: { x: (c.tr.x + c.br.x) / 2, y: (c.tr.y + c.br.y) / 2 },
    };
  }

  private rotateHandlePos(c: ReturnType<Selection["transformedCorners"]>) {
    // Outward normal at the top edge: -local_y direction transformed.
    const n = applyVec(this.matrix, 0, -1);
    const len = Math.hypot(n.x, n.y) || 1;
    const top = { x: (c.tl.x + c.tr.x) / 2, y: (c.tl.y + c.tr.y) / 2 };
    const off = ROTATE_OFFSET * this.px;
    return { x: top.x + (n.x / len) * off, y: top.y + (n.y / len) * off };
  }

  private pointInsideTransformedBox(x: number, y: number): boolean {
    // Map world point back to local rect coords; check against the rect bounds.
    const r = this.rect!;
    const local = applyPoint(invert(this.matrix), x, y);
    return local.x >= r.x && local.x <= r.x + r.w && local.y >= r.y && local.y <= r.y + r.h;
  }

  private pointInsideQuad(x: number, y: number, quad: { x: number; y: number }[]): boolean {
    // Even-odd ray test against the closed polygon. Handles non-convex / self-intersecting cases gracefully.
    let inside = false;
    for (let i = 0, j = quad.length - 1; i < quad.length; j = i++) {
      const xi = quad[i].x,
        yi = quad[i].y;
      const xj = quad[j].x,
        yj = quad[j].y;
      const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  /** The Move tool's box (2026-10-02): the bounds of what a drag would move, in page units, drawn
   *  with the same ants as a selection but no handles (Move only shifts). Null hides it. */
  private moveBox: { x: number; y: number; w: number; h: number } | null = null;

  setMoveBox(box: { x: number; y: number; w: number; h: number } | null) {
    this.moveBox = box;
    this.drawOverlay();
  }

  /** Under Move a plain marquee is kept but not drawn (2026-10-10): Move ignores it and drags whole
   *  layers, and showing it beside the Move box read as two selections. */
  private marqueeHidden = false;

  setMarqueeHidden(hidden: boolean) {
    this.marqueeHidden = hidden;
    this.drawOverlay();
  }

  private drawMoveBox(ctx: CanvasRenderingContext2D) {
    if (!this.moveBox) return;
    ctx.beginPath();
    ctx.rect(this.moveBox.x, this.moveBox.y, this.moveBox.w, this.moveBox.h);
    this.strokeMarchingAnts(ctx);
  }

  drawOverlay() {
    const ctx = this.overlayCtx;
    const cvs = this.overlayCanvas;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cvs.width, cvs.height);
    const marquee =
      !!this.rect && this.state !== "idle" && !(this.marqueeHidden && this.state === "selected");
    if (!marquee && !this.moveBox) return;
    ctx.setTransform(this.viewTransform()); // everything below draws in page units

    // Animation re-trigger
    this.marchOffset = (this.marchOffset + 0.3) % 8;
    cancelAnimationFrame(this.animFrame);
    this.animFrame = requestAnimationFrame(() => this.drawOverlay());

    this.drawMoveBox(ctx);
    if (!marquee || !this.rect) return;

    // 'selected' state OR mid-creation: draw the actual selection shape with marching ants.
    if (this.state === "selected" || this.isCreating) {
      if (
        this.lassoPath ||
        (this.isCreating && this.mode !== "rect" && this.lassoPoints.length > 1)
      ) {
        ctx.beginPath();
        ctx.moveTo(this.lassoPoints[0].x, this.lassoPoints[0].y);
        for (let i = 1; i < this.lassoPoints.length; i++) {
          ctx.lineTo(this.lassoPoints[i].x, this.lassoPoints[i].y);
        }
        if (this.lassoPath || this.mode === "ellipse") ctx.closePath();
        this.strokeMarchingAnts(ctx);
      } else {
        ctx.beginPath();
        ctx.rect(this.rect.x, this.rect.y, this.rect.w, this.rect.h);
        this.strokeMarchingAnts(ctx);
      }
      return;
    }

    // 'warping' state: tessellated render + grid lines + handles + outer perimeter.
    if (this.state === "warping" && this.warpGrid.length === this.warpRows) {
      const grid = this.warpGrid;
      // The warped pixels themselves are drawn by the compositor, inside their layer (see
      // `LayerManager.floatPreview`); the overlay is UI only.
      // Internal grid lines (between adjacent control points).
      ctx.save();
      ctx.strokeStyle = "rgba(0,0,0,0.3)";
      ctx.lineWidth = this.px;
      ctx.beginPath();
      for (let r = 0; r < this.warpRows; r++) {
        for (let c = 0; c < this.warpCols - 1; c++) {
          ctx.moveTo(grid[r][c].x, grid[r][c].y);
          ctx.lineTo(grid[r][c + 1].x, grid[r][c + 1].y);
        }
      }
      for (let c = 0; c < this.warpCols; c++) {
        for (let r = 0; r < this.warpRows - 1; r++) {
          ctx.moveTo(grid[r][c].x, grid[r][c].y);
          ctx.lineTo(grid[r + 1][c].x, grid[r + 1][c].y);
        }
      }
      ctx.stroke();
      ctx.restore();
      // Outer perimeter with marching ants.
      const perim = outerPerimeter(grid, this.warpRows, this.warpCols);
      ctx.beginPath();
      ctx.moveTo(perim[0].x, perim[0].y);
      for (let i = 1; i < perim.length; i++) ctx.lineTo(perim[i].x, perim[i].y);
      ctx.closePath();
      this.strokeMarchingAnts(ctx);
      // Handles at every grid intersection.
      for (let r = 0; r < this.warpRows; r++) {
        for (let c = 0; c < this.warpCols; c++) {
          this.drawHandle(ctx, grid[r][c].x, grid[r][c].y, "square");
        }
      }
      return;
    }

    // 'transforming' state: floating pixels + transformed bounding box + handles.
    const c = this.transformedCorners();
    const sides = this.transformedSides(c);
    const rotHandle = this.rotateHandlePos(c);

    // The floating pixels themselves are drawn by the compositor, inside their layer — in its place
    // in the stack, with its opacity and blend mode (see `LayerManager.floatPreview`). The overlay
    // used to draw them here, above every layer and always as Normal, until Apply.

    // Bounding-box marching ants (transformed quad).
    ctx.beginPath();
    ctx.moveTo(c.tl.x, c.tl.y);
    ctx.lineTo(c.tr.x, c.tr.y);
    ctx.lineTo(c.br.x, c.br.y);
    ctx.lineTo(c.bl.x, c.bl.y);
    ctx.closePath();
    this.strokeMarchingAnts(ctx);

    // Corner handles.
    for (const p of [c.tl, c.tr, c.bl, c.br]) {
      this.drawHandle(ctx, p.x, p.y, "square");
    }

    // Side handles (smaller squares).
    for (const p of [sides.t, sides.b, sides.l, sides.r]) {
      this.drawHandle(ctx, p.x, p.y, "square");
    }

    // Rotation tether + handle.
    const top = { x: (c.tl.x + c.tr.x) / 2, y: (c.tl.y + c.tr.y) / 2 };
    ctx.beginPath();
    ctx.moveTo(top.x, top.y);
    ctx.lineTo(rotHandle.x, rotHandle.y);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = this.px;
    ctx.stroke();
    ctx.strokeStyle = "#000";
    ctx.setLineDash([2 * this.px, 2 * this.px]);
    ctx.stroke();
    ctx.setLineDash([]);
    this.drawHandle(ctx, rotHandle.x, rotHandle.y, "circle");
  }

  private strokeMarchingAnts(ctx: CanvasRenderingContext2D) {
    const px = this.px;
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = px;
    ctx.setLineDash([]);
    ctx.stroke();
    ctx.strokeStyle = "#000";
    ctx.setLineDash([4 * px, 4 * px]);
    ctx.lineDashOffset = -this.marchOffset * px;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private drawHandle(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    shape: "square" | "circle",
  ) {
    // HANDLE_SIZE is a SCREEN measurement; convert to document units for this zoom level.
    const s = HANDLE_SIZE * this.px;
    if (shape === "square") {
      ctx.fillStyle = "#fff";
      ctx.fillRect(x - s / 2, y - s / 2, s, s);
      ctx.strokeStyle = "#000";
      ctx.lineWidth = this.px;
      ctx.strokeRect(x - s / 2, y - s / 2, s, s);
    } else {
      ctx.beginPath();
      ctx.arc(x, y, s / 2, 0, Math.PI * 2);
      ctx.fillStyle = "#fff";
      ctx.fill();
      ctx.strokeStyle = "#000";
      ctx.lineWidth = this.px;
      ctx.stroke();
    }
  }
}

type Pt = { x: number; y: number };

/** Where the warp's triangles are drawn before being put down in one go (`drawWarpedMesh`). */
let meshScratch: HTMLCanvasElement | null = null;

/**
 * Draw a bitmap warped through an N×M control-point grid by splitting each cell
 * into two triangles (along the cell's TL→BR diagonal) and rendering each with
 * a per-triangle affine. 2×2 = 4-corner distort.
 *
 * Seams (fixed 2026-10-06, reported from the iPad: Distort or Mesh applied without moving a
 * handle left faint light lines along every triangle edge): each triangle is clipped to its own
 * shape, and the canvas antialiases a clip's edge, so along a shared edge both triangles are drawn
 * part-transparent — two part coverages laid OVER each other never add up to opaque. So the
 * triangles are drawn onto an empty scratch with `lighter` (added): there two coverages that
 * share an edge add up to exactly one pixel, and inside a triangle nothing changes (each pixel is
 * covered once). The scratch is then put down in one draw, with the caller's clip, alpha and
 * compositing. A folded mesh (dragged over itself) adds where it overlaps, a little brighter.
 */
function drawWarpedMesh(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  rect: SelectionRect,
  grid: Pt[][],
  rows: number,
  cols: number,
) {
  // The mesh's box in device px, where the scratch is cleared and drawn from.
  const m = ctx.getTransform();
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const row of grid) {
    for (const p of row) {
      const x = m.a * p.x + m.c * p.y + m.e;
      const y = m.b * p.x + m.d * p.y + m.f;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  const bx = Math.max(0, Math.floor(x0) - 2);
  const by = Math.max(0, Math.floor(y0) - 2);
  const bw = Math.min(w, Math.ceil(x1) + 2) - bx;
  const bh = Math.min(h, Math.ceil(y1) + 2) - by;
  if (!(bw > 0 && bh > 0)) return;
  if (!meshScratch || meshScratch.width !== w || meshScratch.height !== h) {
    if (meshScratch) meshScratch.width = 0;
    meshScratch = document.createElement("canvas");
    meshScratch.width = w;
    meshScratch.height = h;
    if (!canvasBacked(meshScratch)) {
      meshScratch.width = 0;
      meshScratch = null;
      throw new Error("Not enough memory to draw the warp — cancel the transform or retry");
    }
  }
  const s = meshScratch.getContext("2d")!;
  s.setTransform(1, 0, 0, 1, 0, 0);
  s.globalCompositeOperation = "source-over";
  s.clearRect(bx, by, bw, bh);
  s.setTransform(m);
  s.imageSmoothingEnabled = ctx.imageSmoothingEnabled;
  s.imageSmoothingQuality = ctx.imageSmoothingQuality;
  s.globalCompositeOperation = "lighter";
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const u0 = c / (cols - 1);
      const u1 = (c + 1) / (cols - 1);
      const v0 = r / (rows - 1);
      const v1 = (r + 1) / (rows - 1);
      const tlSrc: Pt = { x: rect.x + u0 * rect.w, y: rect.y + v0 * rect.h };
      const trSrc: Pt = { x: rect.x + u1 * rect.w, y: rect.y + v0 * rect.h };
      const brSrc: Pt = { x: rect.x + u1 * rect.w, y: rect.y + v1 * rect.h };
      const blSrc: Pt = { x: rect.x + u0 * rect.w, y: rect.y + v1 * rect.h };
      const tl = grid[r][c];
      const tr = grid[r][c + 1];
      const br = grid[r + 1][c + 1];
      const bl = grid[r + 1][c];
      drawTriangle(s, img, rect, [tlSrc, trSrc, brSrc], [tl, tr, br]);
      drawTriangle(s, img, rect, [tlSrc, brSrc, blSrc], [tl, br, bl]);
    }
  }
  s.globalCompositeOperation = "source-over";
  ctx.save();
  try {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(meshScratch, bx, by, bw, bh, bx, by, bw, bh);
  } finally {
    ctx.restore();
  }
}

/** Build a fresh rows×cols grid by uniformly sampling the matrix-transformed rect. */
function sampleGrid(rect: SelectionRect, m: Mat, rows: number, cols: number): Pt[][] {
  const grid: Pt[][] = [];
  for (let i = 0; i < rows; i++) {
    const row: Pt[] = [];
    const v = i / (rows - 1);
    for (let j = 0; j < cols; j++) {
      const u = j / (cols - 1);
      row.push(applyPoint(m, rect.x + u * rect.w, rect.y + v * rect.h));
    }
    grid.push(row);
  }
  return grid;
}

/** Resample a control grid to a new resolution via piecewise bilinear interp over the existing cells. */
function resampleGrid(
  grid: Pt[][],
  oldRows: number,
  oldCols: number,
  newRows: number,
  newCols: number,
): Pt[][] {
  const out: Pt[][] = [];
  for (let i = 0; i < newRows; i++) {
    const row: Pt[] = [];
    const v = i / (newRows - 1);
    for (let j = 0; j < newCols; j++) {
      const u = j / (newCols - 1);
      row.push(bilinearSample(grid, oldRows, oldCols, u, v));
    }
    out.push(row);
  }
  return out;
}

function bilinearSample(grid: Pt[][], rows: number, cols: number, u: number, v: number): Pt {
  const fx = u * (cols - 1);
  const fy = v * (rows - 1);
  const x0 = Math.min(Math.floor(fx), cols - 2);
  const y0 = Math.min(Math.floor(fy), rows - 2);
  const tx = fx - x0;
  const ty = fy - y0;
  const a = grid[y0][x0];
  const b = grid[y0][x0 + 1];
  const c = grid[y0 + 1][x0];
  const d = grid[y0 + 1][x0 + 1];
  return {
    x: (1 - tx) * (1 - ty) * a.x + tx * (1 - ty) * b.x + (1 - tx) * ty * c.x + tx * ty * d.x,
    y: (1 - tx) * (1 - ty) * a.y + tx * (1 - ty) * b.y + (1 - tx) * ty * c.y + tx * ty * d.y,
  };
}

/** Walk the outer ring of a control grid clockwise starting from TL. */
function outerPerimeter(grid: Pt[][], rows: number, cols: number): Pt[] {
  const ring: Pt[] = [];
  for (let c = 0; c < cols; c++) ring.push(grid[0][c]);
  for (let r = 1; r < rows; r++) ring.push(grid[r][cols - 1]);
  for (let c = cols - 2; c >= 0; c--) ring.push(grid[rows - 1][c]);
  for (let r = rows - 2; r >= 1; r--) ring.push(grid[r][0]);
  return ring;
}

function drawTriangle(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  rect: SelectionRect,
  src: [Pt, Pt, Pt],
  dst: [Pt, Pt, Pt],
) {
  const m = triangleAffine(src, dst);
  ctx.save();
  // Clip to dest triangle in current (pre-m) coord space.
  ctx.beginPath();
  ctx.moveTo(dst[0].x, dst[0].y);
  ctx.lineTo(dst[1].x, dst[1].y);
  ctx.lineTo(dst[2].x, dst[2].y);
  ctx.closePath();
  ctx.clip();
  // Apply triangle-warp matrix on top of current transform.
  ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
  ctx.drawImage(img, rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
}

/** Affine that maps src triangle to dst triangle (3 corresponding vertices). */
function triangleAffine(src: [Pt, Pt, Pt], dst: [Pt, Pt, Pt]): Mat {
  const aSrc: Mat = {
    a: src[1].x - src[0].x,
    b: src[1].y - src[0].y,
    c: src[2].x - src[0].x,
    d: src[2].y - src[0].y,
    e: src[0].x,
    f: src[0].y,
  };
  const aDst: Mat = {
    a: dst[1].x - dst[0].x,
    b: dst[1].y - dst[0].y,
    c: dst[2].x - dst[0].x,
    d: dst[2].y - dst[0].y,
    e: dst[0].x,
    f: dst[0].y,
  };
  return multiply(aDst, invert(aSrc));
}

/** `p` pulled onto the page rectangle (0..w, 0..h): where a selection gesture off the page lands. */
export function clampToPage(p: { x: number; y: number }, w: number, h: number) {
  return { x: Math.min(w, Math.max(0, p.x)), y: Math.min(h, Math.max(0, p.y)) };
}
