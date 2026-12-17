import { report } from "../diagnostics";
import { app, clearSticky, flashStatus } from "../appState.svelte.js";
import { psdBuffer } from "../export-psd";
import type { LayerManager } from "../layers";
import { history } from "../undo";
import { carryPendingLayer, probeSize, looksBlanked } from "../persist/autosave-plan";
import type { DocumentSession } from "./document-session";
import {
  keepLatestAutosave,
  LATEST_KEY,
  listAutosaves,
  loadAutosave,
  saveAutosave,
  setLatestAside,
  type AutosaveEntry,
} from "../persist/autosave";

export type RecoveryDialog = { blanked: boolean; entries: AutosaveEntry[] };

interface AutosaveUI {
  layers(): LayerManager;
  gestureActive(): boolean;
  endGesture(): void;
  previewOpen(): boolean;
  floatingId(): number | null;
  withPendingResolved<T>(fn: () => T): T;
  load(buffer: ArrayBuffer): boolean;
  dialog(value: RecoveryDialog | null): void;
}

export function createAutosaveController(session: DocumentSession, ui: AutosaveUI) {
  let startupDone: Promise<void> = Promise.resolve();
  let pendingSave: Promise<boolean> = Promise.resolve(true);

  function scheduleAutosave() {
    if (!autosaveReady) return;
    autosaveDirty = true;
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(autosaveWhenQuiet, 3000);
  }

  // A backgrounded tab can be killed at any moment (routinely on iPad), so don't wait out the
  // debounce. The write is async, so this shrinks the window rather than closing it.
  function watchPage() {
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
      clearTimeout(autosaveTimer);
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", checkBlankOnReturn);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }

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
  function watchPointers() {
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
  }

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
    const layers = ui.layers();
    if (!autosaveReady || !autosaveDirty || !layers || (session.replacing && !outgoing))
      return pendingSave;
    // The text dialog previews into its layer with no undo step until OK, and an empty text
    // previews an empty layer: the guard took that for a blanking (its dialog opened under the
    // text one). Saved once it closes — the text dialog's OK and Cancel bump the layer version,
    // which schedules the save; the filter dialog's close re-arms it (`endFilter`).
    if (ui.previewOpen()) return Promise.resolve(false); // (the filter dialog previews the same way)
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
      buffer = ui.withPendingResolved(() => psdBuffer(layers, false));
    } catch (e) {
      // Said, as a failed write is (below): it went only to the console, which an iPad hasn't got.
      autosaveDirty = true;
      report("autosave-encode", e);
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
        report("autosave-write", e);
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
   *  stays off until the stored copy has been checkpointed safely). */
  async function restoreAutosave(): Promise<boolean> {
    const sameDocument = session.track();
    try {
      const buffer = await loadAutosave();
      // The app takes input while the copy is read: work begun meanwhile (a stroke, New, Open)
      // isn't replaced by it. The stored copy becomes a checkpoint before autosave takes its slot.
      if (
        buffer &&
        (session.replacing ||
          ui.gestureActive() ||
          ui.floatingId() !== null ||
          history.canUndo ||
          history.canRedo ||
          !sameDocument())
      ) {
        await setLatestAside("checkpoint");
        flashStatus(
          "Kept what you just started — the autosaved drawing is in File ▸ Restore autosave…",
          10000,
        );
      } else if (buffer) {
        ui.load(buffer);
      } else markSaved();
      return true;
    } catch (e) {
      report("autosave-restore", e);
      console.error("autosave restore failed", e);
      flashStatus(
        `Couldn't load your autosaved work (${e instanceof Error ? e.message : String(e)}). Autosave is off so the saved copy isn't overwritten — reload to retry, or use File ▸ Open.`,
        0,
      );
      return false;
    }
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
  let probeCanvas: HTMLCanvasElement | null = null;

  /** Ids of the layers that have any pixels. Each is drawn into a small probe (high-quality
   *  downscaling averages, so a thin line still leaves some alpha) rather than read whole. */
  function inkedLayerIds(): Set<number> {
    // A live Outline preview is taken back out for the probe. A lifted float's layer isn't
    // settled until Apply (an undo step) or Cancel (none), so it counts as it did at the last save
    // (`carryPendingLayer`): probed with the float drawn in, a paste on an empty layer was saved as
    // inked and its Esc looked like a blanking, and a layer's whole content floating off the page
    // read as emptied.
    const floating = ui.floatingId();
    return carryPendingLayer(ui.withPendingResolved(probeInked), inkedAtSave, floating);
  }

  function probeInked(): Set<number> {
    const layers = ui.layers();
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
    const layers = ui.layers();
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
    const layers = ui.layers();
    if (!layers) return false;
    const existing = new Set(layers.flatLayers().map((l) => l.id));
    return looksBlanked(inkedAtSave, inked, existing, history.layerChanges - historyAtSave);
  }

  function haltForBlankLayers() {
    report("blank-layers");
    autosaveHalted = true;
    haltCount++;
    clearTimeout(autosaveTimer);
    flashStatus(AUTOSAVE_PAUSED, 0);
    void openRestoreDialog(true);
  }

  /** Do not swap or clear history until both the write and the checkpoint committed.
   * Keep the workspace inert across the asynchronous boundary so no edits slip in. */
  async function keepOutgoing(clear = false) {
    return session.preserveOutgoing(async () => {
      ui.endGesture();
      await startupDone;
      if (startupFailed) {
        await setLatestAside("checkpoint");
        startupFailed = false;
        autosaveReady = true;
        clearSticky("Couldn't load your autosaved work");
        // The failed startup copy is safe now. Do not save an untouched startup page over it.
        if (!history.canUndo && !history.canRedo && ui.floatingId() === null) return;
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
    });
  }

  /** Back from the background: were the layers blanked while away? */
  function checkBlankOnReturn() {
    const layers = ui.layers();
    if (!autosaveReady || autosaveHalted || !layers || ui.previewOpen()) return; // (see flushAutosave)
    if (blankedSince(inkedLayerIds())) haltForBlankLayers();
  }

  async function openRestoreDialog(blanked: boolean) {
    try {
      ui.dialog({ blanked, entries: await listAutosaves() });
    } catch (e) {
      flashStatus(
        `Couldn't list the autosaves — ${e instanceof Error ? e.message : String(e)}`,
        10000,
      );
    }
  }

  async function restoreAutosaveEntry(entry: AutosaveEntry) {
    if (session.replacing) return;
    const current = session.beginOpen();
    try {
      const buffer = await loadAutosave(entry.key);
      if (!current() || session.replacing) return;
      if (!buffer) throw new Error("that copy is gone");
      // An older copy takes the document's place: the latest (with any unsaved edits; paused over
      // blank layers, the newest good copy) is set aside first, or the next autosave overwrote it
      // — after reading the chosen copy, which may be in the slot this replaces; if that fails,
      // nothing is replaced. A clean document already at Latest needs no extra checkpoint.
      if (entry.key !== LATEST_KEY || !autosaveReady || autosaveDirty || ui.floatingId() !== null)
        await keepOutgoing();
      if (!current()) return;
      const whole = ui.load(buffer);
      app.projectName = entry.projectName;
      if (!whole) return; // layers came out empty: paused, with this dialog (`markResampled`)
      autosaveHalted = false;
      clearSticky(AUTOSAVE_PAUSED);
      ui.dialog(null);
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
    ui.dialog(null);
    flashStatus("Autosave is back on — the earlier copy stays in File ▸ Restore autosave…", 8000);
  }

  function start() {
    startupDone = restoreAutosave().then((ok) => {
      autosaveReady = ok;
      startupFailed = !ok;
      if (ok && (history.canUndo || history.canRedo || ui.floatingId() !== null))
        scheduleAutosave();
    });
  }
  function watch() {
    const stopPage = watchPage();
    const stopPointers = watchPointers();
    return () => {
      stopPage();
      stopPointers();
    };
  }
  return {
    start,
    watch,
    schedule: scheduleAutosave,
    markResampled,
    keepOutgoing,
    restoreAutosaveEntry,
    keepBlankLayers,
    openRestoreDialog: () => openRestoreDialog(autosaveHalted),
    resumeAfterPreview() {
      if (autosaveDirty) scheduleAutosave();
    },
  };
}
