// Desktop WebKit microbenchmark. Timings include a readback to flush the display canvas.
// The largest pixel read measures one RGBA buffer, not the browser's process memory.
/* global document, performance -- inside page.evaluate */
import { URL } from "node:url";
import { devices, webkit } from "playwright";
import { createServer } from "vite";

const server = await createServer({ server: { port: 0 }, logLevel: "error" });
let browser;
try {
  await server.listen();
  browser = await webkit.launch();
  const page = await browser.newPage(devices["iPad Pro 11 landscape"]);
  // Load only the compositor and its dependencies, without app startup or autosave.
  await page.route("**/bench.html", (r) =>
    r.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto(new URL("bench.html", server.resolvedUrls.local[0]).href);
  const rows = await page.evaluate(async () => {
    const { LayerManager } = await import("/src/layers.ts");
    const width = 2048,
      height = 1536;
    const screen = document.createElement("canvas");
    screen.width = width;
    screen.height = height;
    const ctx = screen.getContext("2d");
    const layers = new LayerManager(screen, ctx, () => {});
    layers.docWidth = width;
    layers.docHeight = height;
    let peak = 0,
      bytes = 0;
    for (let i = 0; i < 6; i++) {
      const layer = layers.createLayer();
      layers.tree.push(layer);
      const c = layer.ctx;
      c.fillStyle = ["#fff", "#bf462a", "#78b981", "#4477ff", "#234565", "#e6ca55"][i];
      c.fillRect(0, 0, width, height);
      c.clearRect(120 + i * 70, 210 + i * 30, 610, 530);
      layer.opacity = i ? 55 : 100;
      if (i === 2) layer.tint = "#824456";
      if (i === 4) layer.blend = "multiply";
      const read = c.getImageData.bind(c);
      c.getImageData = (x, y, w, h) => {
        peak = Math.max(peak, w * h * 4);
        bytes += w * h * 4;
        return read(x, y, w, h);
      };
    }
    layers.composite();
    const rows = [];
    for (const [name, w, h] of [
      ["dab", 96, 96],
      ["stroke", 768, 512],
      ["wide", 1800, 1100],
      ["diagonal", 2017, 1511],
      ["whole", width, height],
    ]) {
      const box = { x0: 11, y0: 13, x1: 11 + w, y1: 13 + h };
      const times = [];
      peak = 0;
      for (let i = 0; i < 17; i++) {
        const pen = layers.tree[3].ctx;
        pen.fillStyle = i % 2 ? "#2277aa" : "#8024bc";
        pen.fillRect(11, 13, w, h);
        bytes = 0;
        const start = performance.now();
        layers.composite(name === "whole" ? null : box);
        ctx.getImageData(11, 13, 1, 1);
        if (i >= 2) times.push(performance.now() - start);
      }
      times.sort((a, b) => a - b);
      rows.push({
        name,
        medianMs: times[7],
        p90Ms: times[13],
        largestReadKiB: Math.ceil(peak / 1024),
        readKiBPerDraw: Math.ceil(bytes / 1024),
      });
      // Compare all pixels with an independent full redraw after the same edit.
      const actual = ctx.getImageData(0, 0, width, height).data;
      layers.composite();
      const expected = ctx.getImageData(0, 0, width, height).data;
      for (let i = 0; i < actual.length; i++)
        if (actual[i] !== expected[i])
          throw Error(
            name + " differs at byte " + i + " (" + actual[i] + " vs " + expected[i] + ")",
          );
    }
    layers.compositor.dispose();
    return rows;
  });
  console.table(rows);
} finally {
  await browser?.close();
  await server.close();
}
