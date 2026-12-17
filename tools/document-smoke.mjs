// node tools/document-smoke.mjs — isolated WebKit profile, disposable IndexedDB.
/* global Event, KeyboardEvent, File, FileReader, IDBObjectStore, createImageBitmap, document, indexedDB, navigator, window -- inside Playwright page callbacks */
import assert from "node:assert/strict";
import { webkit } from "playwright";
import { createServer } from "vite";
import { writePsd } from "ag-psd";

const server = await createServer({ server: { port: 0, hmr: false }, logLevel: "error" });
await server.listen();
const browser = await webkit.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(server.resolvedUrls.local[0]);
  await page.getByText("Background", { exact: true }).first().waitFor();
  async function menu(item) {
    await page.getByRole("button", { name: /^File/ }).first().click();
    await page.getByRole("menuitem", { name: item }).first().click();
  }
  async function create(name) {
    await menu(/^New/);
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.getByRole("button", { name: "512 x 512" }).click();
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.waitForFunction((n) => document.title.startsWith(n), name);
  }
  // Seed a failed startup with identifiable bytes and verify both stored copies.
  await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("slop-paint", 1);
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(new Uint8Array([1, 2, 3]).buffer, "autosave");
    tx.objectStore("kv").put(
      { projectName: "Broken", savedAt: 123, layerCount: 1, inkedCount: 1 },
      "autosave-meta",
    );
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });
  await page.reload();
  await page.getByText(/Couldn't load your autosaved work/).waitFor();
  await create("Replacement");
  async function stored(key) {
    return page.evaluate(async (k) => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open("slop-paint", 1);
        req.onsuccess = () => resolve(req.result);
      });
      const req = db.transaction("kv").objectStore("kv").get(k);
      const value = await new Promise((resolve) => (req.onsuccess = () => resolve(req.result)));
      db.close();
      return value instanceof ArrayBuffer ? Array.from(new Uint8Array(value).slice(0, 4)) : value;
    }, key);
  }
  async function waitForCopy(key, name) {
    for (let i = 0; i < 100; i++) {
      const data = await stored(key);
      const entry = [].concat(data ?? []).find((e) => e.projectName === name);
      if (entry) return entry;
      await page.waitForTimeout(100);
    }
    assert.fail(`Missing ${name} in ${key}`);
  }
  await waitForCopy("autosave-meta", "Replacement");
  assert.deepEqual(await stored("autosave"), [56, 66, 80, 83]);
  const old = await waitForCopy("autosave-checkpoints", "Broken");
  assert.deepEqual(await stored(old.key), [1, 2, 3]);
  console.log("ok   failed startup preserved and autosave resumed");

  await create("Outgoing");
  await page.locator('button[title^="Select (S)"]').first().click();
  await page.locator('button[title="Select all"]').click();
  const marquee = page.locator('button[title="Deselect (Esc)"]');
  await marquee.waitFor();
  // Simulate WebKit silently refusing a copy canvas, then retry with a working canvas.
  await page.evaluate(() => {
    const create = document.createElement.bind(document);
    document.createElement = (...args) => {
      const c = create(...args);
      if (args[0] === "canvas") c.getContext = () => null;
      return c;
    };
    try {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "x", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    } finally {
      document.createElement = create;
    }
  });
  await page.getByText(/Couldn’t copy the selection/).waitFor();
  assert.equal(await marquee.count(), 1);
  await page.locator('button[title="Copy (Ctrl+C)"]').click();
  await create("Next");
  assert.equal(await marquee.count(), 0);
  console.log("ok   failed Cut leaves the selection intact and New clears it");
  await waitForCopy("autosave-checkpoints", "Outgoing");
  console.log("ok   New checkpoints the outgoing drawing under its original name");

  const clean = await waitForCopy("autosave-meta", "Next");
  await page.evaluate(() =>
    document.body.dispatchEvent(new Event("paste", { bubbles: true, cancelable: true })),
  );
  await page.locator('button[title="Apply (Enter)"]').waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  for (let n = 0; n < 50 && (await stored("autosave-meta")).savedAt === clean.savedAt; n++)
    await page.waitForTimeout(100);
  assert.ok((await stored("autosave-meta")).savedAt > clean.savedAt);
  await page.keyboard.press("Escape");
  console.log("ok   an unapplied paste triggers autosave on a previously clean drawing");

  await page.evaluate(() => {
    const read = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function (file) {
      if (file.name === "Slow.psd") {
        window.finishRead = () =>
          new Promise((resolve) => {
            this.addEventListener("loadend", () => resolve(), { once: true });
            read.call(this, file);
          });
      } else read.call(this, file);
    };
  });
  const buffer = Buffer.from(writePsd({ width: 8, height: 8, children: [{ name: "Ink" }] }));
  for (const name of ["Slow.psd", "Latest.psd"]) {
    const chooser = page.waitForEvent("filechooser");
    await menu(/^Open/);
    await (await chooser).setFiles({ name, mimeType: "image/vnd.adobe.photoshop", buffer });
  }
  await page.waitForFunction(() => document.title.startsWith("Latest"));
  await page.evaluate(() => window.finishRead());
  assert.match(await page.title(), /^Latest/);
  assert.deepEqual(errors, []);
  console.log("ok   stale file read cannot replace the latest open");
  // Check real browser pixels and deliberately fail the second layer allocation.
  const checks = await page.evaluate(async () => {
    const { LayerManager } = await import("/src/layers.ts");
    const { matchesCopy } = await import("/src/paste.ts");
    const canvas = document.createElement("canvas");
    const m = new LayerManager(canvas, canvas.getContext("2d"), () => {});
    m.setDocumentSize(8, 8);
    const bottom = m.addLayer("red");
    bottom.ctx.fillStyle = "red";
    bottom.ctx.fillRect(0, 0, 8, 8);
    const top = m.addLayer("blue");
    top.ctx.fillStyle = "blue";
    top.ctx.fillRect(0, 0, 8, 8);
    const bmp = await createImageBitmap(top.canvas);
    const rect = { w: 8, h: 8 };
    const copy = [matchesCopy(bmp, top.canvas, rect), matchesCopy(bmp, bottom.canvas, rect)];
    bmp.close();
    const before = m.flatLayers().map((l) => l.canvas);
    const create = document.createElement.bind(document);
    const intact = [];
    for (const resize of [
      () => m.scaleDocument(12, 12),
      () => m.setDocumentSize(12, 12),
      () => m.setPixelRatio(2),
    ]) {
      let count = 0;
      document.createElement = (...args) => {
        const c = create(...args);
        if (args[0] === "canvas" && ++count === 2) c.getContext = () => null;
        return c;
      };
      try {
        resize();
        intact.push(false);
      } catch {
        intact.push(
          m.docWidth === 8 &&
            m.docHeight === 8 &&
            m.pixelRatio === 1 &&
            m
              .flatLayers()
              .every(
                (l, i) =>
                  l.canvas === before[i] && l.ctx.getImageData(0, 0, 1, 1).data[i * 2] === 255,
              ),
        );
      } finally {
        document.createElement = create;
      }
    }
    const middle = m.createLayer("transparent");
    m.tree.splice(1, 0, middle);
    top.blend = "multiply";
    const pixel = () => {
      const ctx = canvas.getContext("2d");
      m.drawTree(ctx, 8, 8);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    };
    const beforeMerge = pixel();
    const merged = m.mergeDown(top.id);
    const afterMerge = pixel();
    const { history, structuralEdit } = await import("/src/undo.ts");
    history.clear();
    for (let i = 0; i < 10; i++) structuralEdit(m, () => m.addLayer());
    for (let i = 0; i < 10; i++) history.undo();
    const retained = history.bytes;
    history.clear();
    return { copy, intact, beforeMerge, merged, afterMerge, retained };
  });
  assert.deepEqual(checks, {
    copy: [true, false],
    intact: [true, true, true],
    beforeMerge: [0, 0, 0, 255],
    merged: false,
    afterMerge: [0, 0, 0, 255],
    retained: 10 * 8 * 8 * 4,
  });
  console.log("ok   Multiply pixels protected and redo charges ten detached canvases");
  console.log("ok   equal-size image identity and resize rollback in all three modes");

  await create("Unsaved");
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    window.restorePut = () => (IDBObjectStore.prototype.put = put);
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === "autosave") throw new Error("simulated quota failure");
      return put.call(this, value, key);
    };
  });
  await menu(/^New/);
  await page.getByLabel("Name", { exact: true }).fill("Discarded");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.waitForFunction(() => !document.body.textContent.includes("New Document"));
  assert.match(await page.title(), /^Unsaved/);
  await page.evaluate(() => window.restorePut());
  await create("Retry");
  await waitForCopy("autosave-checkpoints", "Unsaved");
  console.log("ok   failed write keeps the outgoing project and retry preserves it");

  await page.evaluate(async () => {
    const c = document.createElement("canvas");
    const blob = await new Promise((r) => c.toBlob(r));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        read: () =>
          new Promise((resolve) => {
            window.releaseClipboard = () =>
              resolve([{ types: ["image/png"], getType: async () => blob }]);
          }),
      },
    });
  });
  await menu(/^Import image from clipboard/);
  await page.waitForFunction(() => !!window.releaseClipboard);
  await create("Other");
  await page.evaluate(() => window.releaseClipboard());
  await page.waitForTimeout(500);
  assert.equal(await page.locator(".layer-item").count(), 2);
  console.log("ok   delayed clipboard import leaves the replacement document untouched");

  await page.evaluate(() => {
    delete window.releaseClipboard;
  });
  await menu(/^Import image from clipboard/);
  await page.waitForFunction(() => !!window.releaseClipboard);
  await page.evaluate(() => window.releaseClipboard());
  await page.waitForFunction(() => document.querySelectorAll(".layer-item").length === 3);
  await page.keyboard.press("Control+z");
  await page.waitForFunction(() => document.querySelectorAll(".layer-item").length === 2);
  console.log("ok   clipboard import adds one layer and one undo removes it");

  await page.evaluate(() => {
    navigator.clipboard.read = async () => [
      {
        types: ["image/png"],
        getType: async () => {
          throw new Error("clipboard data unavailable");
        },
      },
    ];
  });
  await menu(/^Import image from clipboard/);
  await page.getByText(/Can't read the clipboard.*clipboard data unavailable/).waitFor();
  assert.equal(await page.locator(".layer-item").count(), 2);
  console.log("ok   unavailable clipboard data leaves the layer stack intact");

  // Simulate the desktop pickers, including an explicit selection of the original.
  const risky = writePsd({
    width: 8,
    height: 8,
    children: [{ name: "Adjustment", adjustment: { type: "invert" } }],
  });
  await page.evaluate(
    (bytes) => {
      const file = new File([new Uint8Array(bytes)], "Original.psd");
      window.writes = [];
      const handle = (name) => ({
        name,
        getFile: async () => file,
        isSameEntry: async (other) => other.name === name,
        createWritable: async () => ({
          write: async () => window.writes.push(name),
          close: async () => {},
        }),
      });
      window.showOpenFilePicker = async () => [handle(file.name)];
      window.showSaveFilePicker = async ({ suggestedName }) => {
        window.suggestion = suggestedName;
        return handle(window.pickCopy ? suggestedName : file.name);
      };
    },
    Array.from(new Uint8Array(risky)),
  );
  await menu(/^Open/);
  await page.waitForFunction(() => document.title.startsWith("Original"));
  await menu(/^Save(\s|$)/);
  await page.getByText(/Choose another file to preserve/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await page.evaluate(() => (window.pickCopy = true));
  await menu(/^Save(\s|$)/);
  await page.waitForFunction(() => window.writes.length > 0);
  assert.deepEqual(await page.evaluate(() => window.writes), ["Original-copy.psd"]);
  console.log("ok   Save refuses to overwrite a PSD containing an adjustment layer");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}
