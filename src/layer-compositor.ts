import { report, performanceEnabled } from "./diagnostics";
import { deviceRect, unionBox, type Box, type PxRect } from "./dirty-rect";
import type { FloatPreview, Layer, LayerManager, LayerNode } from "./layers";
import { canvasBacked } from "./canvas-backed";
import { canvasOp } from "./blend";
import { drawTinted, fillTint } from "./tint";

/** How long the tint scratch may sit unused before it is let go (`LayerManager.tinted`). */
const SCRATCH_IDLE_MS = 2000;

// One RGBA read and its matching scratch canvas are each at most 4 MiB at supported widths.
const MAX_STRIP_PIXELS = 1024 * 1024;

type Scene = Pick<
  LayerManager,
  | "tree"
  | "displayCtx"
  | "pixelRatio"
  | "docWidth"
  | "docHeight"
  | "flatLayers"
  | "findLayer"
  | "moveOffset"
  | "floatPreview"
>;

/** One instance per layer manager. Read the current tree and dimensions on each draw. */
export class LayerCompositor {
  private readonly scene: Scene;
  constructor(scene: Scene) {
    this.scene = scene;
  }
  /** The float's layer, combined with the float each frame (reused, resized as needed); let go
   *  by the first ordinary redraw without a float (`composite`). */
  private floatScratch: HTMLCanvasElement | null = null;
  /** A layer's part being redrawn (`drawTree` with a rect), at that part's size. */
  private partScratch: HTMLCanvasElement | null = null;
  /** A tinted layer as drawn, each frame (reused, resized as needed); let go once unused for
   *  `SCRATCH_IDLE_MS` — not after each redraw: a drag redraws every frame and would allocate a
   *  document-sized canvas each time. Both scratches were kept for the session, outside the
   *  layer-memory figure (2026-11-13). */
  private tintScratch: HTMLCanvasElement | null = null;
  private tintIdle: ReturnType<typeof setTimeout> | undefined;
  /** The layer a brush stroke is drawing on, while it is open (App sets and clears it): the only
   *  layer whose pixels change until it ends, so every OTHER tinted layer is tinted once and reused
   *  (`tintCache`). Tinting each one afresh every frame cost ~1.4 ms a layer at 1× in WebKit and
   *  ~7 ms at 2× on a Mac (more in Chromium): three tinted line layers slowed every stroke. */
  private liveId: number | null = null;
  private tintCache = new Map<number, { canvas: HTMLCanvasElement; tint: string }>();
  /** A drag's pre-merged copies (2026-11-06, `compositeLive`): while a drag changes only a few
   *  layers — an opacity slider, a lifted selection's transform, a Move drag, a reference's
   *  handles — everything below them and everything above is drawn once onto default canvases,
   *  so each frame draws those two images and the changing layers. A whole redraw copies every
   *  CPU-backed layer whole in Safari (see `drawTree`): 199 ms a frame on an iPad Pro for 8 layers
   *  at 6000×6000, 25 ms from the copies. Any other redraw (`composite`) drops them, and they are
   *  rebuilt when anything they hold changes (`key`), so they can't go stale. */
  private liveCache: {
    key: string;
    below: HTMLCanvasElement | null;
    /** None when nothing is above, or a layer above blends other than Normal (it needs what is
     *  under it, which changes): then those are drawn as they are (`aboveIds`). */
    above: HTMLCanvasElement | null;
    aboveIds: Set<number>;
    /** The changing layers and any between them, drawn each frame. */
    midIds: Set<number>;
    /** Copies of changing layers whose own pixels stay put (`still`), untinted. */
    copies: Map<number, HTMLCanvasElement>;
  } | null = null;

  private frame: number | null = null;
  private pendingBox: Box | null = null;
  private fullRedraw = false;
  private floatOnly = true;

  /** Batch dirty regions until the next frame. A single ordinary request invalidates drag copies. */
  schedule(box?: Box | null, fromFloat = false) {
    if (box) this.pendingBox = unionBox(this.pendingBox, box);
    else this.fullRedraw = true;
    if (!fromFloat) this.floatOnly = false;
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      const part = this.fullRedraw ? null : this.pendingBox;
      const floatOnly = this.floatOnly;
      this.resetFrame();
      const float = floatOnly ? this.scene.floatPreview?.() : null;
      if (float) {
        const ids = new Set([float.layerId]);
        if (this.compositeLive(ids, ids)) return;
      }
      this.composite(part);
    });
  }

  private resetFrame() {
    this.frame = null;
    this.fullRedraw = false;
    this.pendingBox = null;
    this.floatOnly = true;
  }

  dispose() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.resetFrame();
    this.releaseCaches();
  }

  /** Canvas replacement invalidates cached pixels even when dimensions stay the same. */
  releaseCaches() {
    this.dropLiveCache();
    this.setLiveLayer(null);
    this.releaseFloatScratch();
    clearTimeout(this.tintIdle);
    if (this.tintScratch) this.tintScratch.width = 0;
    this.tintScratch = null;
    if (this.partScratch) this.partScratch.width = 0;
    this.partScratch = null;
  }
  /** Lets go of a drag's copies (as `composite` does). */
  private dropLiveCache() {
    const c = this.liveCache;
    if (!c) return;
    this.liveCache = null;
    // Size 0 first: WebKit holds a canvas's pixels until it is collected.
    for (const cvs of [c.below, c.above, ...c.copies.values()]) if (cvs) cvs.width = 0;
  }

  /** What the copies for a drag of `live` hold: the size, the layer order, and every other
   *  layer's visibility, opacity (its groups' too), blend and tint. */
  private liveKey(live: Set<number>, w: number, h: number): string {
    const parts: string[] = [`${w}x${h}`];
    const walk = (nodes: LayerNode[], alpha: number, shown: boolean) => {
      for (const n of nodes) {
        const v = shown && n.visible;
        const a = alpha * (n.opacity / 100);
        if (n.type === "group") walk(n.children, a, v);
        else if (live.has(n.id)) parts.push(`${n.id}*`);
        else parts.push(`${n.id}:${v ? a : 0}:${n.blend ?? ""}:${n.tint ?? ""}`);
      }
    };
    walk(this.scene.tree, 1, true);
    return parts.join(",");
  }

  /**
   * Redraw the whole screen for a drag that changes only the layers `live` (by id) — their
   * pixels, placement, opacity or float: everything else comes from copies (`liveCache`), built on
   * the first frame. `still`: those of them whose own pixels don't change in the drag; ONE of
   * them gets a copy too (memory: a document-sized canvas each). False when it can't (a float or
   * Move offset on another layer, a copy refused its memory): the caller redraws as usual.
   */
  compositeLive(live: Set<number>, still: Set<number> = new Set()): boolean {
    const dpr = this.scene.pixelRatio;
    const w = Math.round(this.scene.docWidth * dpr);
    const h = Math.round(this.scene.docHeight * dpr);
    const float = this.scene.floatPreview?.() ?? null;
    if (float && !live.has(float.layerId)) return false;
    if (this.scene.moveOffset && [...this.scene.moveOffset.ids].some((id) => !live.has(id)))
      return false;
    const key = this.liveKey(live, w, h) + "|" + [...still].join(",");
    if (this.liveCache?.key !== key) {
      this.dropLiveCache();
      const flat = this.scene.flatLayers();
      const first = flat.findIndex((l) => live.has(l.id));
      if (first < 0) return false;
      let last = first;
      for (let i = first; i < flat.length; i++) if (live.has(flat[i].id)) last = i;
      const belowIds = new Set(flat.slice(0, first).map((l) => l.id));
      const midIds = new Set(flat.slice(first, last + 1).map((l) => l.id));
      const aboveLayers = flat.slice(last + 1);
      const aboveIds = new Set(aboveLayers.map((l) => l.id));
      // Source-over is associative, so Normal layers above flatten into one image.
      const flatAbove =
        aboveLayers.length > 0 && aboveLayers.every((l) => canvasOp(l.blend) === "source-over");
      const copyIds = [...still].filter((id) => midIds.has(id)).slice(0, 1);
      const made: HTMLCanvasElement[] = [];
      const fresh = (): HTMLCanvasElement | null => {
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        made.push(c);
        return canvasBacked(c) ? c : null;
      };
      const below = belowIds.size ? fresh() : null;
      const above = flatAbove ? fresh() : null;
      const copies = new Map<number, HTMLCanvasElement>();
      for (const id of copyIds) {
        const c = fresh();
        if (c) copies.set(id, c);
      }
      if ((belowIds.size && !below) || (flatAbove && !above) || copies.size !== copyIds.length) {
        for (const c of made) c.width = 0;
        return false;
      }
      if (below) this.drawTree(below.getContext("2d")!, w, h, null, null, null, { only: belowIds });
      if (above) this.drawTree(above.getContext("2d")!, w, h, null, null, null, { only: aboveIds });
      for (const [id, c] of copies)
        c.getContext("2d")!.drawImage(this.scene.findLayer(id)!.canvas, 0, 0);
      this.liveCache = {
        key,
        below,
        above,
        aboveIds: above ? new Set() : aboveIds,
        midIds,
        copies,
      };
    }
    const c = this.liveCache!;
    const ctx = this.scene.displayCtx;
    ctx.save();
    try {
      ctx.resetTransform();
      ctx.clearRect(0, 0, w, h);
      if (c.below) ctx.drawImage(c.below, 0, 0);
      this.drawTree(ctx, w, h, float, this.scene.moveOffset, null, {
        only: c.midIds,
        sources: c.copies,
      });
      ctx.resetTransform();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      if (c.above) ctx.drawImage(c.above, 0, 0);
      else if (c.aboveIds.size) this.drawTree(ctx, w, h, null, null, null, { only: c.aboveIds });
    } finally {
      ctx.restore();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    return true;
  }

  /** Redraw the screen — or only `box` (document units) of it: a stroke changes a small part, and
   *  redrawing every layer whole each frame made drawing on a large document slow (4000×6000:
   *  ~42 ms a frame in WebKit, 2026-11-04). */
  composite(box?: Box | null) {
    this.dropLiveCache(); // something else changed: a drag's copies may be stale
    const dpr = this.scene.pixelRatio;
    const ctx = this.scene.displayCtx;
    const docPxW = Math.round(this.scene.docWidth * dpr);
    const docPxH = Math.round(this.scene.docHeight * dpr);
    const rect = box ? deviceRect(box, dpr, docPxW, docPxH) : null;
    if (box && !rect) return; // all of it off the page
    const float = this.scene.floatPreview?.() ?? null;
    const start = performanceEnabled() ? performance.now() : null;
    if (!float) this.releaseFloatScratch();
    ctx.save();
    try {
      ctx.resetTransform();
      if (rect) {
        ctx.beginPath();
        ctx.rect(rect.x, rect.y, rect.w, rect.h);
        ctx.clip();
        ctx.clearRect(rect.x, rect.y, rect.w, rect.h);
      } else {
        ctx.clearRect(0, 0, docPxW, docPxH);
      }
      this.drawTree(ctx, docPxW, docPxH, float, this.scene.moveOffset, rect);
      if (start !== null) report("slow-redraw", undefined, performance.now() - start);
    } finally {
      ctx.restore();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  private releaseFloatScratch() {
    if (this.floatScratch) this.floatScratch.width = 0; // WebKit frees it sooner
    this.floatScratch = null;
  }

  /** `layer` with the float drawn onto it, on the reused scratch canvas. */
  private withFloat(
    layer: Layer,
    float: FloatPreview,
    base: HTMLCanvasElement = layer.canvas,
  ): HTMLCanvasElement {
    let s = this.floatScratch;
    if (!s) s = this.floatScratch = document.createElement("canvas");
    if (s.width !== layer.canvas.width || s.height !== layer.canvas.height) {
      s.width = layer.canvas.width;
      s.height = layer.canvas.height;
    }
    const c = s.getContext("2d")!;
    c.resetTransform();
    c.clearRect(0, 0, s.width, s.height);
    c.drawImage(base, 0, 0);
    c.setTransform(this.scene.pixelRatio, 0, 0, this.scene.pixelRatio, 0, 0); // the float draws in document units
    float.render(c);
    return s;
  }

  /** Other tinted layers are being drawn from the stroke's cache (see `liveId`). */
  get tintsCached(): boolean {
    return this.tintCache.size > 0;
  }

  /** A brush stroke opens on layer `id` (or closes: null). The tint cache lasts one stroke. */
  setLiveLayer(id: number | null) {
    this.liveId = id;
    for (const c of this.tintCache.values()) c.canvas.width = 0; // WebKit frees it sooner
    this.tintCache.clear();
  }

  /** `layer` (as `source`: its pixels, or with the float) in its tint: from the stroke's cache
   *  when another layer is the live one, else afresh on the scratch canvas. */
  private tintedLayer(layer: Layer, source: HTMLCanvasElement, tint: string): HTMLCanvasElement {
    if (this.liveId === null || this.liveId === layer.id || source !== layer.canvas) {
      return this.tinted(source, tint);
    }
    const hit = this.tintCache.get(layer.id);
    if (
      hit &&
      hit.tint === tint &&
      hit.canvas.width === source.width &&
      hit.canvas.height === source.height
    )
      return hit.canvas;
    const c = hit?.canvas ?? document.createElement("canvas");
    c.width = source.width;
    c.height = source.height;
    drawTinted(c.getContext("2d")!, source, c.width, c.height, tint);
    this.tintCache.set(layer.id, { canvas: c, tint });
    return c;
  }

  /** `source` (a layer's pixels, at its own size) in `tint`, on the reused scratch canvas. */
  tinted(source: HTMLCanvasElement, tint: string): HTMLCanvasElement {
    let s = this.tintScratch;
    if (!s) s = this.tintScratch = document.createElement("canvas");
    if (s.width !== source.width || s.height !== source.height) {
      s.width = source.width;
      s.height = source.height;
    }
    drawTinted(s.getContext("2d")!, source, s.width, s.height, tint);
    clearTimeout(this.tintIdle);
    this.tintIdle = setTimeout(() => {
      if (this.tintScratch) this.tintScratch.width = 0; // WebKit frees it sooner
      this.tintScratch = null;
    }, SCRATCH_IDLE_MS);
    return s;
  }

  /**
   * Draw the whole document onto `ctx` at `w` × `h` pixels — the ONE way layers are combined: the
   * screen (at the canvas's own size), the PNG export and a PSD's flattened preview (at document
   * size) all use it. Hidden layers and groups are skipped, a group's opacity multiplies its
   * members', and each layer draws in its tint and blend mode; a group has none ("pass through":
   * its members blend straight into what's below). The export paths used to loop the layers alone
   * and missed group visibility and opacity — a hidden group still showed in the PNG.
   */
  drawTree(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    float: FloatPreview | null = null,
    move: LayerManager["moveOffset"] = null,
    /** Draw only this part (canvas px; the caller has clipped to it): a source at the canvas's
     *  size gives just that part, so the copy is the part's size, not the layer's. */
    rect: PxRect | null = null,
    /** `only`: draw just these layers (by id), each as in the whole tree (its groups' visibility
     *  and opacity apply). `sources`: these layers' pixels from these canvases instead (a drag's
     *  copies, untinted). */
    part: { only?: Set<number>; sources?: Map<number, HTMLCanvasElement> } = {},
  ) {
    ctx.save();
    ctx.resetTransform();
    const drawNodes = (nodes: LayerNode[], parentAlpha: number) => {
      for (const node of nodes) {
        if (!node.visible) continue;
        const alpha = parentAlpha * (node.opacity / 100);
        if (node.type === "layer") {
          if (node.canvas.width === 0 || node.canvas.height === 0) continue;
          if (part.only && !part.only.has(node.id)) continue;
          ctx.globalAlpha = alpha;
          ctx.globalCompositeOperation = canvasOp(node.blend);
          // A drag's copy of the layer's pixels (untinted) stands in for its canvas.
          const base = part.sources?.get(node.id) ?? node.canvas;
          const floated = float?.layerId === node.id;
          const off = move?.ids.has(node.id) ? move : null;
          if (
            rect &&
            !off &&
            !floated &&
            base === node.canvas &&
            base.width === w &&
            base.height === h
          ) {
            // Safari can copy a whole CPU-backed layer even for a subrect. When we need
            // at least half of it anyway, draw directly under the existing clip and avoid a second
            // large copy through JS. Keep tints local to avoid a document-sized tint cache.
            if (!node.tint && rect.w * rect.h >= 0.5 * w * h) {
              ctx.drawImage(base, 0, 0);
              continue;
            }
            // Safari copies a CPU-backed (`willReadFrequently`) canvas WHOLE when it is drawn
            // from, whatever part is asked for and whether it changed or not: ~20 ms per
            // 4000×6000 layer, every frame, on a Mac and an iPad (Safari 27.2, 2026-11-04;
            // Playwright's WebKit showed it only for a changed canvas, so this first covered
            // the live layer alone; reported as WebKit bug 330116). Reading the part and drawing
            // that copies only the part (as the Blend tool reads under its dabs). A tint is put on
            // that part too (2026-11-11 review: a tinted layer was tinted WHOLE every frame — the
            // stroke layer through the scratch, the others into a document-sized cache each).
            const { x, y, w: rw, h: rh } = rect;
            // Sized (which also resets it) for EVERY layer, even at the same size: reused as it
            // was, WebKit drew later layers' parts in place of earlier ones — the screen went
            // stale through undo, redo and the eraser (tried in the 2026-11-11 review, reverted).
            const ps = (this.partScratch ??= document.createElement("canvas"));
            const rows = Math.max(1, Math.floor(MAX_STRIP_PIXELS / rw));
            for (let top = y; top < y + rh; top += rows) {
              const height = Math.min(rows, y + rh - top);
              ps.width = rw;
              ps.height = height;
              const pc = ps.getContext("2d")!;
              pc.putImageData(node.ctx.getImageData(x, top, rw, height), 0, 0);
              if (node.tint) fillTint(pc, rw, height, node.tint);
              ctx.drawImage(ps, x, top);
            }
            continue;
          }
          let source = floated ? this.withFloat(node, float!, base) : base;
          if (node.tint) source = this.tintedLayer(node, source, node.tint);
          if (off) {
            const k = w / this.scene.docWidth;
            ctx.drawImage(source, off.dx * k, off.dy * k, w, h);
          } else if (rect && source.width === w && source.height === h) {
            // The float and tint scratches are default canvases, which Safari draws parts of
            // cheaply (see above).
            const { x, y, w: rw, h: rh } = rect;
            ctx.drawImage(source, x, y, rw, rh, x, y, rw, rh);
          } else {
            ctx.drawImage(source, 0, 0, w, h);
          }
        } else {
          drawNodes(node.children, alpha);
        }
      }
    };
    try {
      drawNodes(this.scene.tree, 1);
    } finally {
      ctx.restore();
    }
  }
}
