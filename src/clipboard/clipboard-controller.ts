import { app, flashStatus } from "../appState.svelte.js";
import { canvasBacked } from "../canvas-backed";
import type { DocumentSession } from "../document/document-session";
import type { Layer, LayerManager, RefSource } from "../layers";
import { isTextEntry } from "../lib/text-entry";
import {
  matchesCopy,
  imageUrlFromClipboard,
  placeExternalImage,
  placeInternalPaste,
  referenceLayerName,
  REFERENCE_OPACITY,
} from "../paste";
import { decodeRefSource } from "../ref-image";
import { cornersFromRect } from "../ref-placement";
import type { Selection, SelectionRect } from "../selection";
import { structuralEdit } from "../undo";
import {
  clipboardImage,
  clipboardTypes,
  copyToSystemClipboard,
  fetchImage,
} from "./browser-clipboard";

interface ClipboardUI {
  readonly layers: LayerManager;
  readonly selection: Selection;
  onCopy(): void;
  endGesture(): void;
  clearOutline(): void;
  groupSelected: string;
  deleteBlock(layer: Layer): string;
  deleteSelection(): void;
  startPasteFloat(pixels: HTMLCanvasElement, rect: SelectionRect): boolean;
  canPaste(): boolean;
  dialogOpen(): boolean;
  bumpLayerVersion(): void;
  syncRefHandles(): void;
}

/** One internal clipboard per workspace. It survives document changes, but
 * outstanding browser reads and decodes belong to the document that requested them. */
export function createClipboardController(session: DocumentSession, ui: ClipboardUI) {
  let pixelClipboard: { canvas: HTMLCanvasElement; rect: SelectionRect } | null = null;

  function trackImport() {
    const sameDocument = session.track();
    return () => sameDocument() && !session.replacing;
  }

  function remember(canvas: HTMLCanvasElement, rect: SelectionRect) {
    pixelClipboard = { canvas, rect: { ...rect } };
    ui.onCopy();
    copyToSystemClipboard(canvas, rect);
  }

  function copySelection() {
    const { layers, selection } = ui;
    if (selection?.hasFloating) return copyFloat(selection);
    if (!selection || selection.state !== "selected" || !selection.rect || !layers) return;
    // A group row has no pixels of its own; the active layer then falls back to the bottom one,
    // and Copy took Background's (2026-10-17 review).
    if (layers.activeIsGroup) return flashStatus(ui.groupSelected);
    ui.clearOutline(); // copy the art, not the preview
    const pixels = selection.copyPixels(layers.active.ctx, layers.pixelRatio);
    if (!pixels) return flashStatus("Couldn’t copy the selection — try a smaller area");
    remember(pixels, selection.rect);
    return true;
  }

  /** Copy the float as it is shown — scaled, rotated or warped — cropped to its bounds. Pasting it
   *  lands next to where it floats. */
  function copyFloat(selection: Selection) {
    // A mesh's inner points can be dragged past its outer ring, so bound every grid point.
    const pts =
      selection.state === "warping" ? selection.warpGrid.flat() : selection.getScreenBounds();
    if (!pts?.length) return;
    const x0 = Math.floor(Math.min(...pts.map((p) => p.x)));
    const y0 = Math.floor(Math.min(...pts.map((p) => p.y)));
    const x1 = Math.ceil(Math.max(...pts.map((p) => p.x)));
    const y1 = Math.ceil(Math.max(...pts.map((p) => p.y)));
    const rect = { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
    const dpr = ui.layers.pixelRatio;
    const pixels = document.createElement("canvas");
    pixels.width = Math.round(rect.w * dpr);
    pixels.height = Math.round(rect.h * dpr);
    if (!canvasBacked(pixels)) {
      pixels.width = 0;
      return flashStatus("Couldn’t copy the transform — try a smaller area");
    }
    const ctx = pixels.getContext("2d")!;
    // Layer resolution, like a marquee copy: doc units × dpr, shifted to the crop's corner.
    ctx.setTransform(dpr, 0, 0, dpr, -rect.x * dpr, -rect.y * dpr);
    selection.renderFloatingTo(ctx);
    remember(pixels, rect);
  }

  function cutSelection() {
    ui.endGesture();
    // Refused before the copy, for the reasons Delete refuses: the copy used to replace the
    // clipboard and then the delete said no.
    const { selection, layers } = ui;
    if (selection?.state === "selected" && layers) {
      const why = ui.deleteBlock(layers.active);
      if (why) return flashStatus(why);
    }
    if (copySelection()) ui.deleteSelection();
  }

  function pasteInternal(): boolean {
    if (!pixelClipboard) return false;
    const copy = document.createElement("canvas");
    copy.width = pixelClipboard.canvas.width;
    copy.height = pixelClipboard.canvas.height;
    if (!canvasBacked(copy)) {
      copy.width = 0;
      flashStatus("Not enough memory to paste the selection");
      return false;
    }
    copy.getContext("2d")!.drawImage(pixelClipboard.canvas, 0, 0);
    return ui.startPasteFloat(
      copy,
      placeInternalPaste(pixelClipboard.rect, app.docWidth, app.docHeight),
    );
  }

  async function pasteImageBlob(blob: Blob, current: () => boolean) {
    const bmp = await createImageBitmap(blob);
    try {
      if (!current()) return;
      if (pixelClipboard && matchesCopy(bmp, pixelClipboard.canvas, pixelClipboard.rect)) {
        pasteInternal();
        return;
      }
    } finally {
      bmp.close();
    }
    // An image from another app is a reference (as in slop-animator), not pixels for this layer.
    await importReferenceFile(blob, current); // a clipboard file is always "image.png": the layer is "ref"
  }

  /** Paste a clipboard image; one this browser can't decode (an SVG or TIFF fetched from a copied
   *  <img>) falls back to the last copy made here, and says why. Its rejection used to escape every
   *  paste path: no fallback, only the global handler's lasting "Error —". */
  async function pasteClipboardImage(blob: Blob, current = trackImport()) {
    try {
      await pasteImageBlob(blob, current);
    } catch (e) {
      if (!current()) return;
      console.error("pasting the clipboard image failed", e);
      const what = pasteInternal() ? "pasted the last copy made here" : "nothing pasted";
      const why = e instanceof Error ? e.message : String(e);
      flashStatus(`Couldn't read the copied image (${why}) — ${what}`, 10000);
    }
  }

  /** Read an image file (or a pasted one) whole — its bytes go into the PSD as the Smart Object's
   *  embedded original — and add it as a reference. */
  async function importReferenceFile(blob: Blob, current: () => boolean, fileName?: string) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (!current()) return;
    const ext = blob.type.startsWith("image/") ? blob.type.slice(6) : "png";
    const src = await decodeRefSource(bytes, fileName ?? `pasted.${ext}`);
    if (!current()) {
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
    const { layers, selection } = ui;
    if (!layers || !selection) return;
    if (!ui.canPaste()) return;
    ui.endGesture();
    ui.clearOutline();
    if (selection.hasFloating) selection.commit(); // a float belongs to the layer it came from
    const rect = placeExternalImage(src.width, src.height, app.docWidth, app.docHeight);
    structuralEdit(layers, () => {
      const layer = layers.addLayerBelow(referenceLayerName(fileName));
      layer.opacity = REFERENCE_OPACITY;
      layer.ref = { src, corners: cornersFromRect(rect) };
      layers.renderRef(layer);
    });
    layers.composite();
    ui.bumpLayerVersion();
    ui.syncRefHandles();
    flashStatus("Reference added — drag to place it; pick your layer to draw again", 6000);
  }

  function handleImageFile(imageInputEl: HTMLInputElement) {
    const file = imageInputEl?.files?.[0];
    imageInputEl.value = "";
    if (!file) return;
    const current = trackImport();
    void importReferenceFile(file, current, file.name).catch(() => {
      if (current()) flashStatus("Couldn't read that image");
    });
  }

  /** Ctrl/Cmd+V: an image on the system clipboard wins, else the internal copy. */
  function handlePaste(e: ClipboardEvent) {
    const t = e.target as HTMLElement | null;
    if (isTextEntry(t)) return;
    // Not behind a dialog: it added a reference there, and under the text dialog its undo step
    // held the uncommitted text layer, so Cancel and then Undo brought the cancelled text back.
    if (ui.dialogOpen()) return;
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
    const current = trackImport();
    void fetchImage(url).then(async (blob) => {
      if (!current()) return;
      if (blob) return pasteClipboardImage(blob, current);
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
  function watchBeforePaste() {
    const onBeforePaste = (e: Event) => {
      if (!isTextEntry(e.target as HTMLElement | null) && !ui.dialogOpen()) e.preventDefault();
    };
    window.addEventListener("beforepaste", onBeforePaste);
    return () => window.removeEventListener("beforepaste", onBeforePaste);
  }

  /** File ▸ Import image from clipboard: only an image on the SYSTEM clipboard, always as a
   *  reference (Edit ▸ Paste also falls back to the internal copy, so it is not obviously this).
   *  `clipboard.read()` is called before any await, so Safari still counts it as the tap's. */
  async function importReferenceFromClipboard() {
    const current = trackImport();
    let items: ClipboardItems;
    let blob: Blob | null;
    try {
      if (!navigator.clipboard?.read) throw new Error("unsupported");
      items = await navigator.clipboard.read();
      if (!current()) return;
      blob = await clipboardImage(items);
    } catch (e) {
      if (!current()) return;
      // Say what the browser said: iOS refuses for several reasons (the Paste callout dismissed, no
      // tap to count the read as the user's, no support), and each has a different remedy.
      const why = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      return flashStatus(`Can't read the clipboard (${why}) — try File ▸ Import image…`, 10000);
    }
    if (!current()) return;
    if (blob) {
      try {
        await importReferenceFile(blob, current);
      } catch (e) {
        if (!current()) return;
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
    const current = trackImport();
    // Why the system clipboard couldn't be read (Chrome: its Clipboard permission blocked or the
    // prompt dismissed) — said out loud, as "Nothing to paste" hid an image the user HAD copied.
    let readError = "";
    let holds = "";
    try {
      if (!navigator.clipboard?.read) throw new Error("not supported here");
      const items = await navigator.clipboard.read();
      if (!current()) return;
      holds = clipboardTypes(items);
      const blob = await clipboardImage(items);
      if (!current()) return;
      if (blob) return void (await pasteClipboardImage(blob, current));
    } catch (e) {
      readError = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
    if (!current()) return;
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

  return {
    copySelection,
    cutSelection,
    pasteFromMenu,
    importReferenceFromClipboard,
    handlePaste,
    handleImageFile,
    watchBeforePaste,
  };
}
