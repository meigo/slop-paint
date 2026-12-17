import { noteAction } from "../diagnostics";
import { app, flashStatus } from "../appState.svelte.js";
import { loadPsd, preparePsd, prepareImageDocument, isPsdBuffer } from "../export-psd";
import { fileAccessAvailable, pickOpenFile } from "../file-access";
import { nameFromFile } from "../filename";
import { canvasBacked, type Layer, type LayerManager } from "../layers";
import { layerMemoryBytes, formatBytes, IPAD_MEMORY_WARN_BYTES } from "../persist/autosave-plan";
import { MAX_DOC_PX } from "../resize";
import { history } from "../undo";
import type { DocumentSession } from "./document-session";
import type { createAutosaveController } from "./autosave-controller";

interface DocumentUI {
  layers(): LayerManager;
  fileInput(): HTMLInputElement;
  closeNew(): void;
  closeResize(): void;
  closePreviews(): void;
  clearOutline(): void;
  resetSelection(): void;
  applyFloat(): void;
  endGesture(): void;
  wantedDpr(): number;
  bumpLayerVersion(): void;
  resizeCanvas(): void;
  fitDocumentInView(): void;
  debouncedSave(): void;
  onAppleTouch: boolean;
}

export function createDocumentController(
  session: DocumentSession,
  autosave: Pick<ReturnType<typeof createAutosaveController>, "markResampled" | "keepOutgoing">,
  ui: DocumentUI,
) {
  const { markResampled, keepOutgoing } = autosave;
  const {
    endGesture,
    wantedDpr,
    bumpLayerVersion,
    resizeCanvas,
    fitDocumentInView,
    debouncedSave,
  } = ui;
  const memoryLimit = ui.onAppleTouch ? IPAD_MEMORY_WARN_BYTES : 2 * 1024 ** 3;

  /** New, Open and Restore each commit a staged tree. Resize changes the existing
   * tree in place, keeping its file association and document identity. */
  function replaceDocument(
    layers: LayerManager,
    width: number,
    height: number,
    handle: FileSystemFileHandle | null = null,
    protect = false,
  ) {
    session.replace(handle, protect);
    noteAction("replace");
    ui.resetSelection();
    layers.docWidth = width;
    layers.docHeight = height;
    return refreshDocument(layers);
  }

  function refreshDocument(layers: LayerManager, fit = true) {
    app.docWidth = layers.docWidth;
    app.docHeight = layers.docHeight;
    history.clear();
    resizeCanvas(); // also composites the new layers
    bumpLayerVersion();
    const whole = markResampled();
    if (fit) fitDocumentInView();
    return whole;
  }
  /** Edit ▸ Settings ▸ Sharp layers: resample the open document to the new resolution. */
  function setLayerResolution(hi: boolean) {
    const layers = ui.layers();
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
    ui.applyFloat(); // a float is at the old resolution
    ui.clearOutline();
    try {
      layers.setPixelRatio(wantedDpr());
    } catch {
      app.hiResLayers = !hi;
      return flashStatus(
        "Couldn’t change resolution — the original layers are intact. Try a smaller document.",
        10000,
      );
    }
    refreshDocument(layers, false);
    debouncedSave();
    flashStatus(
      hi
        ? "Layers are at screen resolution now — undo history cleared"
        : "Layers are at document pixels now — undo history cleared",
      6000,
    );
  }

  async function newDocument(width: number, height: number, name: string) {
    const layers = ui.layers();
    if (!layers || session.replacing) return;
    const current = session.beginOpen();
    let bg: Layer, top: Layer;
    try {
      bg = layers.createLayer("Background", width, height);
      top = layers.createLayer("Layer 1", width, height);
      for (const l of [bg, top]) {
        l.ctx.resetTransform();
        if (!canvasBacked(l.canvas)) throw new Error();
        l.ctx.scale(layers.pixelRatio, layers.pixelRatio);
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
      ui.closeNew();
      return replacementFailed(e);
    }
    if (!current()) return;
    ui.clearOutline();
    app.projectName = name.trim() || "untitled";
    layers.tree = [bg, top];
    layers.activeId = top.id;
    replaceDocument(layers, width, height);
    ui.closeNew();
  }

  function confirmResize(w: number, h: number, dpr: number) {
    const layers = ui.layers();
    const count = layers.flatLayers().length;
    const bytes =
      layerMemoryBytes(count, w, h, dpr) +
      layerMemoryBytes(count, app.docWidth, app.docHeight, layers.pixelRatio);
    return (
      bytes <= memoryLimit ||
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
    const layers = ui.layers();
    if (!layers) return;
    // The same size changes nothing in either mode: keep the undo history it would clear.
    if (width === app.docWidth && height === app.docHeight) {
      ui.closeResize();
      return flashStatus("Same size — nothing changed");
    }
    if (!confirmResize(width, height, layers.pixelRatio)) return;
    endGesture(); // a press still down finishes at the old size (see newDocument)
    ui.clearOutline();
    // A float and its Cancel snapshot are in the old canvas's coordinates: Apply landed off by the
    // anchor shift, Cancel wrote the old snapshot back at 0,0. Apply it first, as Sharp layers does.
    ui.applyFloat();
    try {
      if (mode === "scale") layers.scaleDocument(width, height);
      else layers.setDocumentSize(width, height, anchorX, anchorY);
    } catch {
      return flashStatus(
        "Resize failed — the original layers are intact. Try a smaller size or turn off Sharp layers.",
        10000,
      );
    }
    refreshDocument(layers);
    ui.closeResize();
  }

  /** Open a project: through the file dialog where the page can keep the file (then Save writes
   *  back to it), else the plain file input. */
  async function doOpenPsd() {
    if (session.replacing) return;
    if (!fileAccessAvailable()) {
      ui.fileInput()?.click();
      return;
    }
    const current = session.beginOpen();
    try {
      const handle = await pickOpenFile();
      if (handle && current()) openProjectFile(await handle.getFile(), handle, current);
    } catch (e) {
      if (!current()) return;
      flashStatus(`Couldn't open — ${e instanceof Error ? e.message : String(e)}`, 10000);
    }
  }

  function handleFileLoad() {
    const fileInputEl = ui.fileInput();
    const file = fileInputEl?.files?.[0];
    fileInputEl.value = "";
    if (file && !session.replacing) openProjectFile(file, null);
  }

  /** Load a PSD as the document, or an image as a new document at its size. `handle` is the file it
   *  came from (Chrome/Edge), which Save then writes back to — a PSD's only: Save would write a PSD
   *  over the image; null for the file input, whose files can't be written. */
  function openProjectFile(
    file: File,
    handle: FileSystemFileHandle | null,
    current = session.beginOpen(),
  ) {
    const layers = ui.layers();
    if (!layers || session.replacing || !current()) return;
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
      if (!layers || session.replacing || !current()) return image?.close();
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
          : preparePsd(buffer, layers, layers.pixelRatio, bumpLayerVersion, refDecodeFailed, {
              checkMemory(bytes) {
                const limit = memoryLimit;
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
        ui.closePreviews();
        await keepOutgoing();
        if (!current()) return;
        size = commit();
      } catch (e) {
        failed(e);
        return;
      } finally {
        image?.close();
      }
      ui.clearOutline();
      app.projectName = nameFromFile(file.name);

      if (copy)
        flashStatus(
          "Some PSD features cannot be preserved. Save a copy to keep the original intact.",
          12000,
        );
      replaceDocument(layers, size.width, size.height, psd ? handle : null, copy);
    };
    reader.readAsArrayBuffer(file);
  }

  /** Make an autosaved PSD the document (startup, or File ▸ Restore autosave…). False when the
   *  device refused some layers' memory: autosave is paused then (see `markResampled`). */
  function loadAutosaveBuffer(buffer: ArrayBuffer): boolean {
    const layers = ui.layers();
    if (!layers) return false;
    const dpr = layers.pixelRatio;
    endGesture(); // a press still down finishes on the old document, not the new one
    const { width, height } = loadPsd(buffer, layers, dpr, bumpLayerVersion, refDecodeFailed);
    ui.clearOutline();
    return replaceDocument(layers, width, height);
  }

  /** An opened reference whose original can't be decoded: said once, as its handles never come. */
  function refDecodeFailed(name: string) {
    flashStatus(`Couldn't read the original of "${name}" — it keeps its saved pixels`, 6000);
    bumpLayerVersion();
  }

  function replacementFailed(e: unknown) {
    flashStatus(
      `Kept the current drawing — ${e instanceof Error ? e.message : String(e)}. Save it manually and retry.`,
      10000,
    );
  }

  return {
    newDocument,
    resizeDocument,
    setLayerResolution,
    doOpenPsd,
    handleFileLoad,
    loadAutosaveBuffer,
  };
}
