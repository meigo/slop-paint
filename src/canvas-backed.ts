import { report } from "./diagnostics";

/** Whether `c` got its memory: an iPad refuses a canvas over its limit WITHOUT an error, and it
 *  then draws nothing (see `unbackedLayerCount`). A pixel at the far corner is written and read
 *  back, then cleared. */
export function canvasBacked(c: HTMLCanvasElement): boolean {
  const ok = probe(c);
  if (!ok) report("canvas-memory");
  return ok;
}
function probe(c: HTMLCanvasElement) {
  const ctx = c.getContext("2d");
  if (!ctx) return false;
  try {
    ctx.fillStyle = "#010203";
    ctx.fillRect(c.width - 1, c.height - 1, 1, 1);
    const d = ctx.getImageData(c.width - 1, c.height - 1, 1, 1).data;
    ctx.clearRect(c.width - 1, c.height - 1, 1, 1);
    return d[0] === 1 && d[1] === 2 && d[2] === 3 && d[3] === 255;
  } catch {
    return false;
  }
}
