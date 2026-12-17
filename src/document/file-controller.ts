import { noteAction } from "../diagnostics";
import { app, flashStatus } from "../appState.svelte.js";
import { downloadBlob } from "../download";
import { exportPsd, savePsd, psdBuffer } from "../export-psd";
import { fileAccessAvailable, isAbort, pickSaveFile, writeFile } from "../file-access";
import { nameFromFile, sanitizeFilename } from "../filename";
import type { LayerManager } from "../layers";
import { canShareFile, isStandalone, saveToFilesAvailable, shareFile } from "../share";
import type { DocumentSession } from "./document-session";

/** Resolve in-progress edits only while encoding. File pickers and permissions can
 * take arbitrarily long, so the session must still match at the point of writing. */
export function createFileController(
  session: DocumentSession,
  getLayers: () => LayerManager,
  withPendingResolved: <T>(fn: () => T) => T,
  showShareDialog: (file: File) => void,
) {
  function saveImage() {
    const layers = getLayers();
    if (!layers) return;
    const tmp = withPendingResolved(() => composeImage(layers));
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
  function composeImage(layers: LayerManager): HTMLCanvasElement {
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
    const layers = getLayers();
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
  function doSavePsd() {
    noteAction("save");
    const layers = getLayers();
    if (!layers) return;
    // The Home Screen app can't download at all: Save goes to the share sheet there.
    if (saveToFilesAvailable() && isStandalone()) return void doSaveToFiles();
    if (!fileAccessAvailable()) {
      withPendingResolved(() => savePsd(layers, `${sanitizeFilename(app.projectName)}.psd`));
      return;
    }
    if (session.file) void writeDocTo(session.file);
    else void doSaveAs();
  }

  /** Ask for a file and save there; the document belongs to that file from now on, and takes its
   *  name. Without file access (Safari, iPad) it's a plain Save, a download. */
  async function doSaveAs() {
    const layers = getLayers();
    if (!layers) return;
    if (!fileAccessAvailable()) return doSavePsd();
    const sameDocument = session.track();
    let handle: FileSystemFileHandle | null;
    try {
      handle = await pickSaveFile(
        `${sanitizeFilename(app.projectName)}${session.protectedSource ? "-copy" : ""}.psd`,
      );
      if (
        handle &&
        session.protectedSource &&
        (await handle.isSameEntry(session.protectedSource))
      ) {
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
    if (!handle || !(await writeDocTo(handle, sameDocument))) return;
    if (!sameDocument()) return; // replaced during the write: that file isn't this document's
    session.savedAs(handle);
    app.projectName = nameFromFile(handle.name);
  }

  /** Write the project over `handle`; whether it was written (a dismissed prompt says nothing).
   *  `doc` is the document the save was asked for: replaced meanwhile, nothing is written. */
  async function writeDocTo(
    handle: FileSystemFileHandle,
    sameDocument = session.track(),
  ): Promise<boolean> {
    const layers = getLayers();
    if (!layers) return false;
    try {
      await writeFile(handle, () => {
        if (!sameDocument()) throw new Error("another document was opened meanwhile");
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

  async function doSaveToFiles() {
    const layers = getLayers();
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
    showShareDialog(file);
  }

  return { saveImage, doExportPsd, doSavePsd, doSaveAs, doSaveToFiles };
}
