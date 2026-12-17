<script lang="ts">
  import {
    Plus,
    FolderPlus,
    Copy,
    ArrowDownToLine,
    Trash2,
    Eye,
    EyeOff,
    Lock,
    LockOpen,
    Grid2x2,
    ChevronRight,
    ChevronDown,
    GripVertical,
    Image,
    Type,
    Circle,
    CircleCheck,
  } from "@lucide/svelte";
  import { untrack } from "svelte";
  import { app, bumpLayerVersion, flashStatus, lastPixelArea } from "../appState.svelte.js";
  import type { PxRect } from "../dirty-rect";
  import { thumbStamp, thumbState, type ThumbStamp } from "./thumb-stamp";
  import { pushNameEdit, pushNodeFieldEdit, structuralEdit } from "../undo";
  import {
    isWithin,
    layersLeftAfter,
    rowOrder,
    topSelection,
    moveNodes,
    type LayerManager,
    type LayerNode,
    type Layer as AppLayer,
    type LayerGroup,
  } from "../layers";
  import { dragBlock, dropTarget, rowOrderAfter, type Drop, type RowBox } from "./layer-drop";
  import { autoScrollStep, ghostTop, pastThreshold, slideOffsets } from "./layer-drag-visual";
  import LayerProps from "./LayerProps.svelte";
  import { clampPanelWidth } from "../panel-layout";
  import { isDoubleTap, type Tap } from "./double-tap";
  import { parseTags, buildName } from "../spine-tags";
  import { fontLabel } from "../text-layout";
  import { drawTinted } from "../tint";
  import { selectOnFocus } from "./select-on-focus";

  let {
    layers,
    onWidthChange,
    onAddText,
    onEditText,
    endGesture,
    settlePending,
    beforeShut,
  }: {
    layers: LayerManager;
    /** Called when a resize drag ends, so the width can be saved. */
    onWidthChange: () => void;
    /** Add a text reference (App owns the dialog and its preview). */
    onAddText: () => void;
    /** Edit the selected text reference. */
    onEditText: () => void;
    /** Before an action that removes a layer or changes what it is (Delete, Bake): finish a canvas
     *  press still open, as its release would. A stroke went on drawing on the removed layer, with
     *  a dead undo step; a reference drag's release undid the Bake. */
    endGesture: () => void;
    /** Before an action that copies or merges a layer's pixels: finish an open canvas press, apply
     *  a lifted float and cancel an Outline preview, or the copy took half a stroke, the float's
     *  hole / the unapplied preview. */
    settlePending: () => void;
    /** Before the node is locked or hidden: a float lifted from it (or from inside it) is applied
     *  while its layer still takes edits. */
    beforeShut: (id: number) => void;
  } = $props();

  // Panel resize. The panel is docked RIGHT, so dragging its left-edge grip LEFT makes it wider —
  // hence (start - current). Pointer capture keeps the drag alive outside the 8px strip.
  let gripStartX = 0;
  let gripStartW = 0;

  function gripDown(e: PointerEvent) {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    gripStartX = e.clientX;
    gripStartW = app.layerPanelWidth;
  }

  function gripMove(e: PointerEvent) {
    if (!(e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) return;
    app.layerPanelWidth = clampPanelWidth(gripStartW + (gripStartX - e.clientX), window.innerWidth);
  }

  function gripUp(e: PointerEvent) {
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    onWidthChange();
  }

  // The layer tree is imperative, so the rows are rebuilt whenever layerVersion changes. Reading it
  // in a $derived is what makes {#key} re-render.
  const version = $derived(app.layerVersion);
  let listEl = $state<HTMLDivElement>()!;

  let editingId = $state<number | null>(null);
  let draft = $state("");
  let lastTap: Tap | null = null;

  // --- Header actions ---

  function addLayer() {
    structuralEdit(layers, () => layers.addLayer());
    bumpLayerVersion();
  }

  // --- Several rows selected (2026-10-02) ---
  // `app.layerSelection` holds rows picked together (empty = just the active one): Select mode
  // (the header's Select / Done) toggles a row per tap — the iPad has no modifier keys — and on a
  // desktop Cmd/Ctrl+click toggles and Shift+click picks a range. Group and Delete act on them;
  // painting stays on the active layer. Undo, ↑/↓ and leaving Select mode clear it (App).

  /** The picked rows still in the tree (an undone or deleted one drops out). */
  const picked = $derived.by(() => {
    void version;
    return new Set(app.layerSelection.filter((id) => layers.findNode(id)));
  });
  /** What Group and Delete act on: the picked rows, or the active one. */
  /** What Group and Delete act on: in Select mode exactly the checked rows (maybe none), else the
   *  picked rows, or the active one. */
  const targets = () => (app.layerSelecting || picked.size > 0 ? [...picked] : [layers.activeId]);
  const several = $derived(picked.size > 1);
  /** Group and Delete act on the pick: in Select mode always, and whenever several are picked. */
  const onPick = $derived(app.layerSelecting || several);
  /** Whether a row shows as selected: picked rows while picking, else the active one. */
  const shown = (id: number) =>
    app.layerSelecting || picked.size > 0 ? picked.has(id) : id === layers.activeId;
  const ONE_ROW = "works on the active row — tap Done first";

  function toggleSelecting() {
    app.layerSelecting = !app.layerSelecting;
    // The active row starts picked — unless it is inside a collapsed group, with no row to show
    // the check: Group and Delete then took a layer the user couldn't see.
    const seen = rowOrder(layers.tree).includes(layers.activeId);
    app.layerSelection = app.layerSelecting && seen ? [layers.activeId] : [];
  }

  /** Outside Select mode a pick of ONE row is that row made active: shown alone, it was highlighted
   *  while Group, Delete, Duplicate and Merge down acted on the (unhighlighted) active row. */
  function setPick(ids: number[]) {
    if (app.layerSelecting || ids.length !== 1) {
      app.layerSelection = ids;
      return;
    }
    app.layerSelection = [];
    const node = layers.findNode(ids[0]);
    if (node?.type === "layer") layers.setActive(node.id);
    else if (node) layers.activeId = node.id;
    bumpLayerVersion();
  }

  /** A tap on a row: picks it in Select mode or with Cmd/Ctrl / Shift, else makes it active. */
  /** A drag's release is followed by a click on the row; it mustn't count as a tap. */
  let ignoreClicksUntil = 0;

  function tapRow(node: LayerNode, e: MouseEvent) {
    if (performance.now() < ignoreClicksUntil) return;
    // In Select mode the pick is exactly what the checks show, even empty; a Cmd/Ctrl+click starts
    // from the active row (2026-10-02: unpicking the active row in Select mode didn't stick — the
    // next tap brought it back, as an empty pick fell back to it).
    const cur =
      app.layerSelecting || picked.size > 0
        ? [...picked]
        : rowOrder(layers.tree).includes(layers.activeId)
          ? [layers.activeId]
          : [];
    if (app.layerSelecting || e.metaKey || e.ctrlKey) {
      return setPick(
        cur.includes(node.id) ? cur.filter((id) => id !== node.id) : [...cur, node.id],
      );
    }
    if (e.shiftKey) {
      // From the active row, if it has one (it may be inside a collapsed group), else this row.
      const rows = rowOrder(layers.tree);
      const b = rows.indexOf(node.id);
      const a = rows.includes(layers.activeId) ? rows.indexOf(layers.activeId) : b;
      if (b >= 0) setPick(rows.slice(Math.min(a, b), Math.max(a, b) + 1));
      return;
    }
    app.layerSelection = [];
    if (node.type === "layer") layers.setActive(node.id);
    else layers.activeId = node.id;
    bumpLayerVersion();
  }

  function finishPicking() {
    app.layerSelection = [];
    app.layerSelecting = false;
  }

  function addGroup() {
    if (onPick) return groupPicked();
    // A member of a locked group can't leave it for a new group (as dragging, and Group on a pick).
    const why = dragBlock(layers.tree, layers.activeId);
    if (why) return flashStatus(why);
    structuralEdit(layers, () => layers.groupActive());
    bumpLayerVersion();
  }

  /** Group the picked rows into a new group, in the topmost one's place: one undo step. A member
   *  of a locked group can't leave it (as dragging). */
  function groupPicked() {
    const ids = targets();
    if (ids.length === 0) return flashStatus("Pick the rows to group first");
    for (const id of topSelection(layers.tree, ids)) {
      const why = dragBlock(layers.tree, id);
      if (why) return flashStatus(why);
    }
    structuralEdit(layers, () => layers.groupSelected(ids));
    finishPicking();
    layers.composite();
    bumpLayerVersion();
  }

  /** Delete the picked rows: one undo step, keeping at least one drawing layer. */
  function deletePicked() {
    const ids = targets();
    if (ids.length === 0) return flashStatus("Pick the rows to delete first");
    // A member of a locked group can't leave it, deleted either (as Group and dragging).
    for (const id of topSelection(layers.tree, ids)) {
      const why = dragBlock(layers.tree, id);
      if (why) return flashStatus(why);
    }
    if (layersLeftAfter(layers.tree, ids) < 1)
      return flashStatus("The document needs at least one layer");
    endGesture();
    structuralEdit(layers, () => layers.removeSelected(ids));
    finishPicking();
    layers.composite();
    bumpLayerVersion();
  }

  function removeNode() {
    if (onPick) return deletePicked();
    const why = dragBlock(layers.tree, layers.activeId);
    if (why) return flashStatus(why);
    const node = layers.findNode(layers.activeId);
    const members = (n: LayerNode): number =>
      n.type === "layer" ? 1 : n.children.reduce((sum, c) => sum + members(c), 0);
    if (node && layers.flatLayers().length - members(node) < 1)
      return flashStatus("The document needs at least one layer");
    endGesture();
    structuralEdit(layers, () => layers.removeNode(layers.activeId));
    layers.composite();
    bumpLayerVersion();
  }

  function duplicateLayer() {
    if (onPick) return flashStatus(`Duplicate ${ONE_ROW}`);
    settlePending();
    // The selected row decides: a group duplicates with everything in it.
    const node = layers.findNode(layers.activeId);
    structuralEdit(layers, () =>
      node?.type === "group"
        ? layers.duplicateGroup(node.id)
        : layers.duplicateLayer(layers.activeId),
    );
    layers.composite();
    bumpLayerVersion();
  }

  function mergeDown() {
    if (onPick) return flashStatus(`Merge down ${ONE_ROW}`);
    // A reference is re-drawn from its original, which would wipe what was merged onto it.
    const loc = layers.findParent(layers.activeId);
    const target = loc && loc.index > 0 ? loc.parent[loc.index - 1] : null;
    if (layers.findNode(layers.activeId)?.type === "group")
      return flashStatus("Merge down merges a layer — pick a layer, not a group");
    if (!target) return flashStatus("Nothing below to merge onto");
    if (target.type === "group")
      return flashStatus("The row below is a group — merge down works onto a layer");
    if (target?.type === "layer" && target.ref) {
      flashStatus("The layer below is a reference — Bake it first to merge onto it");
      return;
    }
    // Merge writes into the layer below and removes this one: both must be editable.
    const src = layers.findNode(layers.activeId);
    if (target && layers.isLocked(target)) return flashStatus("The layer below is locked");
    if (src && layers.isLocked(src)) return flashStatus("Layer is locked");
    // Merge keeps what is seen: a hidden layer would be burned in, or what is merged onto a hidden
    // one would vanish (Photoshop refuses too).
    if (src && layers.isHidden(src)) return flashStatus("Layer is hidden — show it to merge it");
    if (target && layers.isHidden(target))
      return flashStatus("The layer below is hidden — show it to merge onto it");
    const warning = layers.mergeWarning(layers.activeId);
    if (warning) return flashStatus(warning);
    settlePending();
    // Merge also writes pixels onto the layer below, so that layer's pixels join the undo step.
    structuralEdit(
      layers,
      () => layers.mergeDown(layers.activeId),
      () => {
        const loc = layers.findParent(layers.activeId);
        const below = loc && loc.index > 0 ? loc.parent[loc.index - 1] : null;
        return below?.type === "layer" ? below : null;
      },
    );
    layers.composite();
    bumpLayerVersion();
  }

  // --- Drag reorder (2026-10-01, as slop-vector-editor; ../SLOP-LAYER-DRAG.md) ---
  // Pointer events on the grip; `layer-drop.ts` decides where a drop lands; the panel only draws
  // that (the rows' slides, the floating row, the destination group's lines); the tree changes once, on release,
  // through `moveNodes` as one undo step. Grabbing a PICKED row drags every picked row as one
  // block (2026-10-02); any other row drags alone. Nothing moves a DOM node. It replaced SortableJS, which
  // moved Svelte's nodes and had the order read back from the DOM (a duplicate row, a double-fired
  // drop, and no say in locks).

  /** A press on a grip; `live` once it has travelled past the threshold and become a drag. The
   *  rows, the grab offset and the content height are measured then, once. */
  let dragging: {
    /** The rows being dragged, top first: the picked ones, or the grabbed row alone. */
    ids: number[];
    pointerId: number;
    row: HTMLElement;
    startX: number;
    startY: number;
    clientY: number;
    live: boolean;
    boxes: RowBox[];
    grab: number;
    rowPx: number;
    contentHeight: number;
  } | null = null;
  let drop = $state<Drop | null>(null);
  /** The floating copy of the grabbed row, in content coordinates. */
  let ghost = $state<{
    top: number;
    label: string;
    pad: string;
    height: number;
    count: number;
  } | null>(null);
  /** How far each row slides (2026-10-01, as slop-spine): the dragged row's own place — a group
   *  with its members — moves to the drop slot, dimmed, and the rows it passes close up; no extra
   *  gap, so the list keeps its height. And the rows being dragged, dimmed. */
  let shifted = $state.raw<Map<number, number>>(new Map());
  let dimmed = $state.raw<Set<number>>(new Set());
  let scrollFrame = 0;

  /** Every rendered row, in the list's content coordinates. */
  function rowBoxes(): RowBox[] {
    const off = listEl.scrollTop - listEl.getBoundingClientRect().top;
    return [...listEl.querySelectorAll<HTMLElement>("[data-row-id]")].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        kind: el.dataset.rowKind === "group" ? "group" : "layer",
        id: Number(el.dataset.rowId),
        top: r.top + off,
        bottom: r.bottom + off,
      };
    });
  }

  function startDrag(e: PointerEvent, node: LayerNode) {
    if (e.button !== 0 || dragging) return;
    const row = (e.currentTarget as Element).closest<HTMLElement>("[data-row-id]");
    if (!row) return;
    // A picked row takes every picked row along; another row goes alone.
    const ids =
      picked.size > 1 && picked.has(node.id) ? topSelection(layers.tree, picked) : [node.id];
    for (const id of ids) {
      const why = dragBlock(layers.tree, id);
      if (why) return flashStatus(why);
    }
    e.preventDefault();
    try {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    } catch {
      // Capture is a convenience (and refused for a simulated pointer); the window still hears it.
    }
    dragging = {
      ids,
      pointerId: e.pointerId,
      row,
      startX: e.clientX,
      startY: e.clientY,
      clientY: e.clientY,
      live: false,
      boxes: [],
      grab: 0,
      rowPx: 0,
      contentHeight: 0,
    };
    drop = null;
  }

  /** The press became a drag: measure the rows once — rows sliding aside must not move the targets
   *  they are measured against — dim what moves, lift the copy and start the edge scroll. */
  function lift(d: NonNullable<typeof dragging>) {
    d.live = true;
    d.boxes = rowBoxes();
    const r = d.row.getBoundingClientRect();
    d.grab = d.startY - r.top;
    d.rowPx = r.height;
    d.contentHeight = listEl.scrollHeight;
    // The grabbed row's name on the floating copy, with the count when several go.
    const grabbed = layers.findNode(Number(d.row.dataset.rowId));
    const ids = new Set<number>();
    const collect = (n: LayerNode) => {
      ids.add(n.id);
      if (n.type === "group") n.children.forEach(collect);
    };
    for (const id of d.ids) {
      const n = layers.findNode(id);
      if (n) collect(n);
    }
    dimmed = ids;
    ghost = {
      top: 0,
      label: grabbed ? parseTags(grabbed.name).baseName || "(unnamed)" : "",
      pad: d.row.style.paddingLeft,
      height: r.height,
      count: d.ids.length,
    };
    document.documentElement.classList.add("layer-dragging");
    scrollFrame = requestAnimationFrame(edgeScroll);
  }

  function update(d: NonNullable<typeof dragging>) {
    if (!ghost) return;
    const y = d.clientY - listEl.getBoundingClientRect().top + listEl.scrollTop;
    drop = dropTarget(layers.tree, d.boxes, y, d.ids);
    shifted = slideOffsets(d.boxes, drop ? rowOrderAfter(layers.tree, d.ids, drop) : []);
    ghost = { ...ghost, top: ghostTop(y, d.grab, d.contentHeight, d.rowPx) };
    document.documentElement.classList.toggle("layer-drop-refused", drop === null);
  }

  /** Near the list's top or bottom edge, scroll it — once a frame while the drag lasts. */
  function edgeScroll() {
    const d = dragging;
    if (!d) return;
    if (!listEl?.isConnected) return finishDrag();
    const view = listEl.getBoundingClientRect();
    const step = autoScrollStep(d.clientY, view.top, view.bottom);
    const max = Math.max(d.contentHeight - listEl.clientHeight, 0);
    const next = Math.min(Math.max(listEl.scrollTop + step, 0), max);
    if (next !== listEl.scrollTop) {
      listEl.scrollTop = next;
      update(d);
    }
    scrollFrame = requestAnimationFrame(edgeScroll);
  }

  // The cursor classes sit on <html>, outside this component: never leave them behind.
  $effect(() => () => finishDrag());

  /** Puts everything back as it was before the press. */
  function finishDrag() {
    cancelAnimationFrame(scrollFrame);
    dragging = null;
    drop = null;
    ghost = null;
    shifted = new Map();
    dimmed = new Set();
    document.documentElement.classList.remove("layer-dragging", "layer-drop-refused");
  }

  function moveDrag(e: PointerEvent) {
    const d = dragging;
    if (!d || e.pointerId !== d.pointerId) return;
    d.clientY = e.clientY;
    if (!d.live) {
      if (!pastThreshold(e.clientX - d.startX, e.clientY - d.startY)) return;
      lift(d);
    }
    update(d);
  }

  /** The pointer whose drag Escape put back: its release's click must not tap the row either. */
  let escapedPointer: number | null = null;

  function endDrag(e: PointerEvent, apply: boolean) {
    if (e.pointerId === escapedPointer) {
      escapedPointer = null;
      ignoreClicksUntil = performance.now() + 400;
    }
    const d = dragging;
    if (!d || e.pointerId !== d.pointerId) return;
    d.clientY = e.clientY;
    // A press that never became a drag lands nothing.
    if (apply && d.live) update(d);
    const target = apply && d.live ? drop : null;
    // The release's click lands on the row: don't let it pick or unpick it.
    if (d.live) ignoreClicksUntil = performance.now() + 400;
    const ids = d.ids;
    // Clear the slides first, in the same tick as the commit, or the re-ordered rows would
    // animate back from their slides.
    finishDrag();
    if (!target) return;
    structuralEdit(layers, () => moveNodes(layers.tree, ids, target.parentId, target.index));
    layers.composite();
    bumpLayerVersion();
  }

  /** A row's slide while a drag is open, and its transition (only while open: at the drop the rows
   *  jump straight to their new order). */
  const slide = (id: number) => {
    const dy = shifted.get(id);
    return dy ? `translateY(${dy}px)` : null;
  };
  const slideTransition = $derived(ghost ? "transform 150ms ease" : null);

  /** Each shown thumbnail's redraw, by layer id (the floating drag row can show a second one). */
  const thumbDraws = new Map<number, Set<(area?: PxRect | null) => void>>();

  /** Each layer's thumbnail, kept between rebuilds of the rows (2026-11-13): every rebuild — a row
   *  tap, a rename, the eye — drew every thumbnail from its whole layer canvas, which Safari copies
   *  whole each time. One is redrawn from its layer only when the layer's pixels changed
   *  (`thumb-stamp.ts`) or its tint did; the rows' canvases are copies of these. */
  const thumbCache = new Map<
    number,
    { canvas: HTMLCanvasElement; stamp: ThumbStamp; tint: string | undefined }
  >();

  /** `layer`'s kept thumbnail (`w` × `h`), brought up to date first — only over `area` (the
   *  layer's canvas px) when that is the one edit since it was drawn. */
  function cachedThumb(layer: AppLayer, area: PxRect | null, w: number, h: number) {
    const now = thumbStamp(layer.id);
    let kept = thumbCache.get(layer.id);
    const state = kept && kept.tint === layer.tint ? thumbState(kept.stamp, now) : "stale";
    if (kept && state === "current") return kept.canvas;
    if (!kept) {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      kept = { canvas, stamp: now, tint: layer.tint };
      thumbCache.set(layer.id, kept);
    }
    const ctx = kept.canvas.getContext("2d")!;
    if (state === "part" && area && !layer.tint) drawThumbPart(ctx, kept.canvas, layer, area);
    else {
      ctx.clearRect(0, 0, w, h);
      if (layer.tint) {
        // The layer as it is drawn: in its tint (see `drawTree`).
        drawTinted(ctx, layer.canvas, w, h, layer.tint);
      } else {
        ctx.drawImage(layer.canvas, 0, 0, w, h);
      }
    }
    kept.stamp = now;
    kept.tint = layer.tint;
    return kept.canvas;
  }

  // Thumbnails of layers no longer in the document are let go.
  $effect(() => {
    void app.layerVersion;
    untrack(() => {
      const live = new Set(layers.flatLayers().map((l) => l.id));
      for (const [id, kept] of thumbCache) {
        if (live.has(id)) continue;
        kept.canvas.width = 0;
        thumbCache.delete(id);
      }
    });
  });

  /** Svelte action: draw a layer's thumbnail into its row's canvas. */
  function thumbnail(node: HTMLCanvasElement, layer: AppLayer) {
    const draw = (area: PxRect | null = null) => {
      const ctx = node.getContext("2d");
      if (!ctx) return;
      const thumb = cachedThumb(layer, area, node.width, node.height);
      ctx.clearRect(0, 0, node.width, node.height);
      ctx.drawImage(thumb, 0, 0);
    };
    draw();
    const id = layer.id;
    if (!thumbDraws.has(id)) thumbDraws.set(id, new Set());
    thumbDraws.get(id)!.add(draw);
    return {
      update: () => draw(),
      destroy: () => thumbDraws.get(id)?.delete(draw),
    };
  }

  // A pixel edit on one layer (a stroke, a fill) redraws just its thumbnail: a `layerVersion` bump
  // per stroke rebuilt every row and thumbnail (2026-10-17 review).
  $effect(() => {
    void app.pixelVersion;
    untrack(() => {
      const area = lastPixelArea();
      thumbDraws.get(app.pixelLayerId)?.forEach((draw) => draw(area));
    });
  });

  /** Redraw only the thumbnail pixels over `area` (the layer's canvas px): drawing from the whole
   *  layer just after a stroke made WebKit copy all of it (~30 ms for a 4000×6000 layer). The area
   *  is grown to whole thumbnail pixels, so each one is redrawn from all of the layer under it; the
   *  part is read with getImageData (the layer is CPU-backed), as the screen's redraw does. */
  function drawThumbPart(
    ctx: CanvasRenderingContext2D,
    node: HTMLCanvasElement,
    layer: AppLayer,
    area: PxRect,
  ) {
    const { width: lw, height: lh } = layer.canvas;
    const sx = node.width / lw;
    const sy = node.height / lh;
    const tx0 = Math.floor(area.x * sx);
    const ty0 = Math.floor(area.y * sy);
    const tx1 = Math.min(node.width, Math.ceil((area.x + area.w) * sx));
    const ty1 = Math.min(node.height, Math.ceil((area.y + area.h) * sy));
    if (tx1 <= tx0 || ty1 <= ty0) return;
    const x0 = Math.floor(tx0 / sx);
    const y0 = Math.floor(ty0 / sy);
    const x1 = Math.min(lw, Math.ceil(tx1 / sx));
    const y1 = Math.min(lh, Math.ceil(ty1 / sy));
    const part = document.createElement("canvas");
    part.width = x1 - x0;
    part.height = y1 - y0;
    part
      .getContext("2d")!
      .putImageData(layer.ctx.getImageData(x0, y0, part.width, part.height), 0, 0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(tx0, ty0, tx1 - tx0, ty1 - ty0);
    ctx.clip();
    ctx.clearRect(tx0, ty0, tx1 - tx0, ty1 - ty0);
    ctx.drawImage(part, x0 * sx, y0 * sy, part.width * sx, part.height * sy);
    ctx.restore();
    part.width = 0; // WebKit holds a canvas's pixels until it is collected
  }

  // --- Rename: double-click (mouse) or double-tap (iPad doesn't fire dblclick reliably) ---

  function startEdit(node: LayerNode) {
    draft = parseTags(node.name).baseName;
    editingId = node.id;
    // The strip's pencil can rename a row inside a collapsed group, which has no field to show:
    // open the groups, or the field appeared unprompted whenever the group was next expanded.
    let opened = false;
    for (const g of layers.flatAll()) {
      if (g.type === "group" && g.collapsed && g !== node && isWithin(layers.tree, node.id, g.id)) {
        g.collapsed = false;
        opened = true;
      }
    }
    if (opened) bumpLayerVersion();
  }

  /** Svelte action: focus the rename field as it appears. `autofocus` acts only when nothing has
   *  focus, and Chrome leaves it on the strip's pencil button: the field stayed unfocused and the
   *  letters typed ran tool shortcuts. */
  function focusNow(node: HTMLInputElement) {
    node.focus();
  }

  function commitEdit(node: LayerNode) {
    // Escape already closed it: Chrome still fires blur as the field is removed.
    if (editingId !== node.id) return;
    const base = draft.trim();
    if (base) {
      const before = node.name;
      node.name = buildName(base, parseTags(node.name).tags);
      pushNameEdit(layers, node.id, before, node.name);
      bumpLayerVersion();
    }
    editingId = null;
  }

  function onNamePointerDown(e: PointerEvent, node: LayerNode) {
    if (app.layerSelecting) return; // a tap there picks the row; no rename while picking
    const tap: Tap = {
      target: `${node.type}:${node.id}`,
      t: e.timeStamp,
      x: e.clientX,
      y: e.clientY,
    };
    if (isDoubleTap(lastTap, tap)) {
      e.stopPropagation();
      e.preventDefault();
      lastTap = null;
      startEdit(node);
      return;
    }
    lastTap = tap;
  }

  // --- Spine tags ---

  // Every row toggle gets a real 20px box: these were bare 12-14px icons, the smallest targets in
  // an iPad-first app.
  const rowBtn = "flex size-5 shrink-0 cursor-pointer items-center justify-center rounded";
  // 28px list actions, borderless, as in slop-animator's layer list header.
  const headerBtn =
    "flex size-7 cursor-pointer items-center justify-center rounded text-text-secondary hover:bg-surface-hover";
</script>

<svelte:window
  onpointermove={moveDrag}
  onpointerup={(e) => endDrag(e, true)}
  onpointercancel={(e) => endDrag(e, false)}
  onkeydowncapture={(e) => {
    // Escape puts the drag back — and only that: the app's own Escape mustn't also run.
    if (e.key !== "Escape" || !dragging) return;
    escapedPointer = dragging.pointerId;
    finishDrag();
    e.preventDefault();
    e.stopPropagation();
  }}
/>

{#snippet nameCell(node: LayerNode)}
  {#if editingId === node.id}
    <input
      class="layer-rename-input"
      value={draft}
      use:focusNow
      use:selectOnFocus
      oninput={(e) => (draft = e.currentTarget.value)}
      onblur={() => commitEdit(node)}
      onclick={(e) => e.stopPropagation()}
      onpointerdown={(e) => e.stopPropagation()}
      onkeydown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          editingId = null;
        }
        e.stopPropagation();
      }}
    />
  {:else}
    <span
      class="flex-1 overflow-hidden text-ellipsis whitespace-nowrap"
      ondblclick={(e) => {
        e.stopPropagation();
        if (!app.layerSelecting) startEdit(node); // a tap there picks the row, as the double-tap
      }}
      onpointerdown={(e) => onNamePointerDown(e, node)}
      role="presentation">{parseTags(node.name).baseName || "(unnamed)"}</span
    >
  {/if}
{/snippet}

{#snippet pickMark(id: number)}
  <!-- Select mode only: whether the row is picked. -->
  {#if app.layerSelecting}
    <span class="flex shrink-0 {picked.has(id) ? 'text-accent' : 'text-text-muted'}"
      >{#if picked.has(id)}<CircleCheck size={15} />{:else}<Circle size={15} />{/if}</span
    >
  {/if}
{/snippet}

{#snippet grip(node: LayerNode)}
  <!-- `touch-action: none`, or iPad takes the drag for a scroll and cancels the pointer. The moves
       and the release are heard on the window. -->
  <span
    class="flex shrink-0 cursor-grab items-center self-stretch text-text-muted hover:text-text-secondary"
    style="touch-action: none"
    title="Drag to move this {node.type}"
    onpointerdown={(e) => startDrag(e, node)}
    onlostpointercapture={(e) => endDrag(e, false)}
    role="presentation"><GripVertical size={14} /></span
  >
{/snippet}

{#snippet layerRow(layer: AppLayer, depth: number)}
  <!-- ONE line. Left is identity (grip, thumbnail, name); right is state you scan ACROSS rows in
       fixed 20px columns — lock, alpha lock, eye — so they line up whatever the nesting. The
       per-layer CONTROLS (opacity, tags) live in the properties strip above the list, so a row
       never grows when selected and the row under the Pencil never moves. -->
  <!-- As slop-animator's rows: full width, so the rail and the selected bar sit on the panel edge,
       with the CONTENT indented 16px per group level; names at text-sm, the selected one brighter. -->
  <div
    class="layer-item {depth > 0
      ? 'group-rail'
      : ''} flex min-w-0 cursor-pointer items-center gap-1 border-b border-border-light py-1 pr-[6px] text-sm transition-colors hover:bg-surface-hover {shown(
      layer.id,
    )
      ? 'ui-selected text-text'
      : 'text-text-secondary'}"
    class:opacity-40={dimmed.has(layer.id)}
    style:padding-left="{8 + 16 * depth}px"
    style:transform={slide(layer.id)}
    style:transition={slideTransition}
    data-row-id={layer.id}
    data-row-kind="layer"
    title={app.layerSelecting
      ? "Tap to pick this layer, or unpick it"
      : "Tap to draw on this layer · double-tap the name to rename"}
    onclick={(e) => tapRow(layer, e)}
    role="presentation"
  >
    {@render pickMark(layer.id)}
    {@render grip(layer)}
    <!-- 20px (was 28), drawn at 40 so it stays sharp on a retina screen. -->
    <canvas
      class="thumb-checkerboard size-5 shrink-0 rounded-sm border border-border"
      width="40"
      height="40"
      use:thumbnail={layer}
    ></canvas>
    {@render nameCell(layer)}
    <!-- Same columns, glyphs and colours as slop-animator's layer list. Alpha lock ("lock
         transparency") is the checkerboard, the usual transparency glyph — a second padlock beside the
         layer lock read as a duplicate — and fainter than the others when off, being the rarely-on one.
         A reference (image or text) can't be painted until it's baked, so it has no alpha lock: its
         kind's icon takes the column instead, so the lock and eye still line up. -->
    {#if layer.ref?.src.text?.fontMissing}
      <!-- Amber, as for anything that won't behave as expected: its font isn't on this device. -->
      <span
        class="flex size-5 shrink-0 items-center justify-center text-warn"
        title="Text reference — its font, {fontLabel(
          layer.ref.src.text.spec,
        )}, isn't on this device: add it in the text dialog (+)"><Type size={15} /></span
      >
    {:else if layer.ref?.src.text}
      <span
        class="flex size-5 shrink-0 items-center justify-center text-text-muted"
        title="Text reference — to letter over; edit it in the layer strip, Bake it to paint on it"
        ><Type size={15} /></span
      >
    {:else if layer.ref}
      <span
        class="flex size-5 shrink-0 items-center justify-center text-text-muted"
        title="Reference — moves and scales from its original; Bake it to paint on it"
        ><Image size={15} /></span
      >
    {:else}
      <button
        class="{rowBtn} {layer.alphaLock ? 'text-accent' : 'text-text-muted/50 hover:text-text'}"
        aria-pressed={layer.alphaLock}
        title={layer.alphaLock
          ? "Alpha lock on — paint lands only on existing pixels; click to turn off"
          : "Alpha lock off — click to paint only over existing pixels"}
        onclick={(e) => {
          e.stopPropagation();
          layer.alphaLock = !layer.alphaLock;
          pushNodeFieldEdit(layers, layer.id, "alphaLock", !layer.alphaLock, layer.alphaLock);
          bumpLayerVersion();
        }}
      >
        <Grid2x2 size={15} />
      </button>
    {/if}
    <!-- Amber when the layer can't be drawn on, whether by its own lock or a locked group's; the
         icon is the layer's OWN lock, which a group lock leaves as it was (as slop-animator). -->
    <button
      class="{rowBtn} {layers.isLocked(layer) ? 'text-warn' : 'text-text-muted hover:text-text'}"
      title={layer.locked
        ? "Locked — click to unlock"
        : layers.isLocked(layer)
          ? "Locked by its group — click to lock this layer too"
          : "Unlocked — click to lock drawing"}
      onclick={(e) => {
        e.stopPropagation();
        if (!layer.locked) beforeShut(layer.id);
        layer.locked = !layer.locked;
        pushNodeFieldEdit(layers, layer.id, "locked", !layer.locked, layer.locked);
        bumpLayerVersion();
      }}
    >
      {#if layer.locked}<Lock size={15} />{:else}<LockOpen size={15} />{/if}
    </button>
    <button
      class="{rowBtn} {layer.visible ? 'text-text-muted hover:text-text' : 'text-warn'}"
      title={layer.visible ? "Visible — click to hide" : "Hidden — click to show"}
      onclick={(e) => {
        e.stopPropagation();
        if (layer.visible) beforeShut(layer.id);
        layers.toggleVisibility(layer.id);
        pushNodeFieldEdit(layers, layer.id, "visible", !layer.visible, layer.visible);
        bumpLayerVersion();
      }}
    >
      {#if layer.visible}<Eye size={15} />{:else}<EyeOff size={15} />{/if}
    </button>
  </div>
{/snippet}

{#snippet groupRow(group: LayerGroup, depth: number)}
  <div class="layer-group {depth > 0 ? 'group-rail' : ''} border-b border-border">
    <div
      class="flex min-w-0 cursor-default items-center gap-1 py-1 pr-[6px] text-sm font-semibold transition-colors {shown(
        group.id,
      )
        ? 'ui-selected text-text'
        : 'text-text-secondary hover:bg-surface-hover'}"
      class:opacity-40={dimmed.has(group.id)}
      class:ui-drop-target={drop?.parentId === group.id}
      style:padding-left="{8 + 16 * depth}px"
      style:transform={slide(group.id)}
      style:transition={slideTransition}
      data-row-id={group.id}
      data-row-kind="group"
      title={app.layerSelecting
        ? "Tap to pick this group (with everything in it), or unpick it"
        : "Layer group · double-tap the name to rename"}
      onclick={(e) => tapRow(group, e)}
      role="presentation"
    >
      {@render pickMark(group.id)}
      {@render grip(group)}
      <!-- `-ml-0.5 mr-0.5`: the chevron glyph carries its own padding on the left; shifting the box
           2px left and giving it back on the right balances the ink without moving the name. -->
      <button
        class="mr-0.5 -ml-0.5 flex w-[15px] shrink-0 cursor-pointer justify-center text-text-secondary hover:text-text"
        title={group.collapsed ? "Expand group" : "Collapse group"}
        onclick={(e) => {
          e.stopPropagation();
          group.collapsed = !group.collapsed;
          // Rows hidden by the collapse leave the pick: they stayed picked with no check to show
          // it, and Group / Delete took them.
          const kept = app.layerSelection.filter(
            (id) => id === group.id || !isWithin(layers.tree, id, group.id),
          );
          if (group.collapsed && kept.length !== app.layerSelection.length) setPick(kept);
          bumpLayerVersion();
        }}
      >
        {#if group.collapsed}<ChevronRight size={15} />{:else}<ChevronDown size={15} />{/if}
      </button>
      {@render nameCell(group)}
      <!-- The alpha-lock column, empty (a group has no pixels of its own), so the group's lock and
           eye line up with every layer's. -->
      <span class="size-5 shrink-0" role="presentation"></span>
      <button
        class="{rowBtn} {layers.isLocked(group) ? 'text-warn' : 'text-text-muted hover:text-text'}"
        title={group.locked
          ? "Group locked — click to unlock (members keep their own locks)"
          : layers.isLocked(group)
            ? "Locked by its parent group — click to lock this group too"
            : "Unlocked — click to lock every layer in this group"}
        onclick={(e) => {
          e.stopPropagation();
          if (!group.locked) beforeShut(group.id);
          group.locked = !group.locked;
          pushNodeFieldEdit(layers, group.id, "locked", !group.locked, group.locked);
          bumpLayerVersion();
        }}
      >
        {#if group.locked}<Lock size={15} />{:else}<LockOpen size={15} />{/if}
      </button>
      <button
        class="{rowBtn} {group.visible ? 'text-text-muted hover:text-text' : 'text-warn'}"
        title={group.visible ? "Group visible — click to hide" : "Group hidden — click to show"}
        onclick={(e) => {
          e.stopPropagation();
          if (group.visible) beforeShut(group.id);
          layers.toggleVisibility(group.id);
          pushNodeFieldEdit(layers, group.id, "visible", !group.visible, group.visible);
          bumpLayerVersion();
        }}
      >
        {#if group.visible}<Eye size={15} />{:else}<EyeOff size={15} />{/if}
      </button>
    </div>

    <!-- A collapsed group's members aren't rendered: a drop on its header goes in at the top. -->
    <!-- No margin or padding: members run full width (their rail on the panel edge) and indent
         their own content by depth, as slop-animator's `group-members`. -->
    {#if !group.collapsed}
      <div>
        {@render nodeList(group.children, depth + 1)}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet nodeList(nodes: LayerNode[], depth = 0)}
  <!-- Top of the list is the top of the stack: render the array in reverse. -->
  {#each [...nodes].reverse() as node (node.id)}
    {#if node.type === "group"}
      {@render groupRow(node, depth)}
    {:else}
      {@render layerRow(node, depth)}
    {/if}
  {/each}
{/snippet}

<div
  class="layer-panel relative z-2 flex shrink-0 flex-col overflow-hidden border-l border-border bg-surface"
  style:width="{app.layerPanelWidth}px"
>
  <!-- Resize grip on the docked edge: an 8px hit strip, tinted on hover. `touch-action: none` or
       iPad treats the drag as a scroll and cancels the pointer stream. -->
  <div
    class="group absolute inset-y-0 left-0 z-30 w-2 cursor-col-resize"
    style="touch-action: none"
    role="separator"
    aria-orientation="vertical"
    aria-label="Resize layer panel"
    title="Drag to resize the layer panel"
    onpointerdown={gripDown}
    onpointermove={gripMove}
    onpointerup={gripUp}
    onpointercancel={gripUp}
  >
    <div class="absolute inset-y-0 left-0 w-1 group-hover:bg-text/10"></div>
  </div>
  <!-- h-10: the tool-options row's height (Toolbar row 2, `min-h-10`), which this header sits
       beside on a wide screen, so their bottom borders make one line. -->
  <div
    class="flex h-10 shrink-0 items-center justify-between border-b border-border px-2.5 text-xs font-semibold text-text-secondary"
  >
    <!-- Select / Done, where the "Layers" heading was (no room for both in the narrowest panel):
         picking several rows for Group and Delete. -->
    <button
      class="h-7 shrink-0 rounded px-1.5 text-xs font-semibold whitespace-nowrap {app.layerSelecting
        ? 'ui-on'
        : 'text-text-secondary hover:bg-surface-hover'}"
      aria-pressed={app.layerSelecting}
      title={app.layerSelecting
        ? `Done picking (${picked.size} picked) — Group and Delete act on the picked rows`
        : "Select several layers or groups, to group or delete them together"}
      onclick={toggleSelecting}>{app.layerSelecting ? "Done" : "Select"}</button
    >
    <div class="flex items-center gap-1">
      <!-- Grouped create │ derive │ destroy, as in slop-animator (SLOP-TIMELINE-UI.md §4): Delete
           stands alone so a mis-tap on Merge can't delete. -->
      <button class={headerBtn} onclick={addLayer} title="Add layer">
        <Plus size={16} />
      </button>
      <button
        class={headerBtn}
        onclick={addGroup}
        title={onPick
          ? `Group the ${picked.size} picked ${picked.size === 1 ? "row" : "rows"} (Ctrl+G)`
          : "Group the selected layer or group (Ctrl+G)"}
      >
        <FolderPlus size={16} />
      </button>
      <button
        class={headerBtn}
        onclick={onAddText}
        title="Add text — ghost type and guide lines to letter over"
      >
        <Type size={16} />
      </button>
      <span class="-mx-0.5 h-5 w-px shrink-0 bg-border" role="presentation"></span>
      <button
        class="{headerBtn} {onPick ? 'opacity-40' : ''}"
        aria-disabled={onPick}
        onclick={duplicateLayer}
        title={onPick ? `Duplicate ${ONE_ROW}` : "Duplicate layer or group"}
      >
        <Copy size={16} />
      </button>
      <button
        class="{headerBtn} {onPick ? 'opacity-40' : ''}"
        aria-disabled={onPick}
        onclick={mergeDown}
        title={onPick ? `Merge down ${ONE_ROW}` : "Merge down onto the layer below"}
      >
        <ArrowDownToLine size={16} />
      </button>
      <span class="-mx-0.5 h-5 w-px shrink-0 bg-border" role="presentation"></span>
      <button
        class={headerBtn}
        onclick={removeNode}
        title={onPick
          ? `Delete the ${picked.size} picked ${picked.size === 1 ? "row" : "rows"}`
          : "Delete layer or group"}
      >
        <Trash2 size={16} />
      </button>
    </div>
  </div>

  <LayerProps
    {layers}
    onSettingsChange={() => bumpLayerVersion()}
    onRename={startEdit}
    {onEditText}
    {endGesture}
  />

  <div class="layer-list flex-1 overflow-y-auto" bind:this={listEl}>
    <div class="relative">
      <!-- Rebuilt whenever the tree changes (the manager is imperative). -->
      {#key version}
        {@render nodeList(layers.tree)}
      {/key}
      {#if ghost}
        <!-- Several picked rows dragged (2026-10-03, as slop-vector-editor): the edges of one or
             two fainter rows peek out below the ghost, a pile of cards — never more than two. Not
             for a group's block: that is one node. -->
        {#each [1, 2].slice(0, Math.min(ghost.count - 1, 2)) as n (n)}
          <div
            data-drag-stack
            class={[
              "pointer-events-none absolute border-x border-b bg-surface-raised shadow-md",
              n === 1 ? "z-9 border-accent/60" : "z-8 border-accent/30",
            ]}
            style="top: {ghost.top + 6 * n}px; height: {ghost.height}px; left: {8 *
              n}px; right: {8 * n}px"
          ></div>
        {/each}
        <!-- The grabbed row, following the pointer. -->
        <div
          data-drag-ghost
          class="pointer-events-none absolute inset-x-0 z-10 flex items-center gap-1 border-y border-accent bg-surface-raised pr-[6px] text-sm text-text shadow-lg"
          style="top: {ghost.top}px; height: {ghost.height}px; padding-left: {ghost.pad}"
        >
          <span class="shrink-0 text-text-muted"><GripVertical size={14} /></span>
          <span class="min-w-0 flex-1 truncate">{ghost.label}</span>
          {#if ghost.count > 1}
            <span class="shrink-0 rounded bg-accent px-1.5 text-[10px] text-accent-text"
              >{ghost.count}</span
            >
          {/if}
        </div>
      {/if}
    </div>
  </div>
</div>
