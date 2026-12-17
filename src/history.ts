/** A reversible edit. The caller performs the action, then pushes the command. */
export interface Command {
  undo(): void;
  redo(): void;
  label?: string;
  /** Retained RAM for this command (e.g. two ImageData copies). Used to evict old pixel undos. */
  bytes?: number;
  /** Retained bytes after undo, when added layers live only in the redo stack. */
  redoBytes?: number;
  /** How many layers it can change at once (default 1): a Move of several layers is one step. */
  layers?: number;
}

/** Default pixel-undo budget. Pixel steps keep only the tiles they changed (`changedTiles`):
 *  whole layers were 66 MB a step on a 1920×1080 doc at dpr 2, so only ~4 steps fit. */
export const DEFAULT_HISTORY_BYTES = 256 * 1024 * 1024;

export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Undo keeps pixels in square tiles this many canvas px a side. */
export const UNDO_TILE = 64;

/** The `tile`-px tiles (clipped at the edges) where two same-size RGBA buffers (`width` ×
 *  `height`) differ, in row order; empty when they are identical. Compares whole pixels 32 bits at
 *  a time — this runs on whole-layer snapshots (fills, Merge down). Tiles, not one bounding box: a
 *  thin line across the page has a bounding box as big as the page. Strokes keep their tiles as
 *  they go instead (`tileSpan`, `StrokeBackup` in undo.ts). */
export function changedTiles(
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
  width: number,
  height: number,
  tile = UNDO_TILE,
): PixelRect[] {
  const n = width * height;
  const A = new Uint32Array(a.buffer, a.byteOffset, n);
  const B = new Uint32Array(b.buffer, b.byteOffset, n);
  const out: PixelRect[] = [];
  for (let ty = 0; ty < height; ty += tile) {
    const th = Math.min(tile, height - ty);
    for (let tx = 0; tx < width; tx += tile) {
      const tw = Math.min(tile, width - tx);
      scan: for (let y = ty; y < ty + th; y++) {
        const row = y * width;
        for (let x = row + tx, end = row + tx + tw; x < end; x++) {
          if (A[x] !== B[x]) {
            out.push({ x: tx, y: ty, w: tw, h: th });
            break scan;
          }
        }
      }
    }
  }
  return out;
}

/** The grid tiles `r` touches on a `width` × `height` canvas (`changedTiles`' grid): columns
 *  `tx0`…`tx1 − 1`, rows `ty0`…`ty1 − 1`, `across` tiles a row (a tile's key is `ty × across + tx`);
 *  null when `r` is empty or off the canvas. No object per tile: `StrokeBackup` runs this every
 *  frame of a stroke. */
export function tileSpan(
  r: PixelRect,
  width: number,
  height: number,
  tile = UNDO_TILE,
): { tx0: number; ty0: number; tx1: number; ty1: number; across: number } | null {
  if (r.w <= 0 || r.h <= 0) return null;
  const across = Math.ceil(width / tile);
  const tx0 = Math.max(0, Math.floor(r.x / tile));
  const ty0 = Math.max(0, Math.floor(r.y / tile));
  const tx1 = Math.min(across, Math.ceil((r.x + r.w) / tile));
  const ty1 = Math.min(Math.ceil(height / tile), Math.ceil((r.y + r.h) / tile));
  return tx1 > tx0 && ty1 > ty0 ? { tx0, ty0, tx1, ty1, across } : null;
}

/** Grid tile (`tx`, `ty`) as a rect, clipped at the canvas edges. */
export function tileRect(
  tx: number,
  ty: number,
  width: number,
  height: number,
  tile = UNDO_TILE,
): PixelRect {
  const x = tx * tile,
    y = ty * tile;
  return { x, y, w: Math.min(tile, width - x), h: Math.min(tile, height - y) };
}

/** The tiles of `tileSpan` as rects, in row order, each with its key. */
export function tilesIn(
  r: PixelRect,
  width: number,
  height: number,
  tile = UNDO_TILE,
): (PixelRect & { key: number })[] {
  const span = tileSpan(r, width, height, tile);
  const out: (PixelRect & { key: number })[] = [];
  if (!span) return out;
  for (let ty = span.ty0; ty < span.ty1; ty++)
    for (let tx = span.tx0; tx < span.tx1; tx++)
      out.push({ ...tileRect(tx, ty, width, height, tile), key: ty * span.across + tx });
  return out;
}

/** The parts of a `width` × `height` canvas that a shift by (`dx`, `dy`) whole px carries off it
 *  — a strip at the far side of each axis it moves along (the Move tool's release cuts them). Up
 *  to two rects that don't overlap; none when the shift is 0, everything when it is a canvas or
 *  more. */
export function offCanvasRects(width: number, height: number, dx: number, dy: number): PixelRect[] {
  const ax = Math.min(Math.abs(dx), width);
  const ay = Math.min(Math.abs(dy), height);
  const out: PixelRect[] = [];
  // Columns that leave sideways, full height.
  if (ax > 0) out.push({ x: dx > 0 ? width - ax : 0, y: 0, w: ax, h: height });
  // Rows that leave up or down, without the columns already counted.
  if (ay > 0 && ax < width) {
    out.push({ x: dx > 0 ? 0 : ax, y: dy > 0 ? height - ay : 0, w: width - ax, h: ay });
  }
  return out;
}

/** The smallest rect holding every one of `rects` (at least one). */
export function rectsBounds(rects: PixelRect[]): PixelRect {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** `r`'s pixels out of a `width`-wide RGBA buffer, as a tightly packed buffer. */
export function cropPixels(
  data: Uint8ClampedArray,
  width: number,
  r: PixelRect,
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) {
    const from = ((r.y + y) * width + r.x) * 4;
    out.set(data.subarray(from, from + r.w * 4), y * r.w * 4);
  }
  return out;
}

export class History {
  /** Fired after any change to either stack. The UI mirrors `canUndo`/`canRedo` into `$state`
   *  through this: a plain class getter is not a reactive dependency, so a button bound directly
   *  to `history.canUndo` would never re-render. One hook here beats notifying at every push site. */
  onChange?: () => void;
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private bytes = 0;
  /** Layers changed by pushes, undos and redos so far, each step counted by its `layers`. Only
   *  ever grows: the blank-layers guard compares it with its value at the last save (every way the
   *  user empties a layer is a step, so more layers emptied than this grew by means something
   *  else emptied them). */
  layerChanges = 0;
  private maxSize: number;
  private maxBytes: number;
  constructor(maxSize = 50, maxBytes = DEFAULT_HISTORY_BYTES) {
    this.maxSize = maxSize;
    this.maxBytes = maxBytes;
  }

  push(cmd: Command): void {
    for (const c of this.redoStack) this.bytes -= c.redoBytes ?? c.bytes ?? 0;
    this.redoStack = [];
    this.undoStack.push(cmd);
    this.layerChanges += cmd.layers ?? 1;
    this.bytes += cmd.bytes ?? 0;
    this.trim(cmd.bytes ?? 0);
    this.onChange?.();
  }

  /** Drops the oldest steps over the count, and over the byte budget — but only when the new step
   *  brought pixels of its own. A step with none (eye, rename, opacity) adds no memory, and evicting
   *  for it threw away a step that alone was over the budget (a Move of many layers: one eye toggle
   *  later it could no longer be undone). The newest step always stays. */
  private trim(added: number): void {
    while (
      this.undoStack.length > this.maxSize ||
      (added > 0 && this.bytes > this.maxBytes && this.undoStack.length > 1)
    ) {
      const old = this.undoStack.shift();
      if (!old) break;
      this.bytes -= old.bytes ?? 0;
    }
    if (this.bytes < 0) this.bytes = 0;
  }

  // Only the far ends of the stacks can be evicted without breaking the chain.
  private rebalance(cmd: Command, undone: boolean) {
    const delta = ((cmd.redoBytes ?? cmd.bytes ?? 0) - (cmd.bytes ?? 0)) * (undone ? 1 : -1);
    this.bytes += delta;
    if (delta <= 0) return;
    while (this.bytes > this.maxBytes) {
      if (this.redoStack.length > (undone ? 1 : 0)) {
        const old = this.redoStack.shift()!;
        this.bytes -= old.redoBytes ?? old.bytes ?? 0;
      } else if (this.undoStack.length > (undone ? 0 : 1)) {
        this.bytes -= this.undoStack.shift()!.bytes ?? 0;
      } else break; // keep the immediate reverse action even if oversized
    }
  }

  undo(): void {
    const cmd = this.undoStack.pop();
    if (!cmd) return;
    cmd.undo();
    this.layerChanges += cmd.layers ?? 1;
    this.redoStack.push(cmd);
    this.rebalance(cmd, true);
    this.onChange?.();
  }

  redo(): void {
    const cmd = this.redoStack.pop();
    if (!cmd) return;
    cmd.redo();
    this.layerChanges += cmd.layers ?? 1;
    this.undoStack.push(cmd);
    this.rebalance(cmd, false);
    this.onChange?.();
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.bytes = 0;
    this.onChange?.();
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }
}
