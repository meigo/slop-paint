import { afterEach, expect, it, vi } from "vitest";
import { LayerManager } from "../layers";

function canvas() {
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    resetTransform: vi.fn(),
    setTransform: vi.fn(),
    scale: vi.fn(),
    drawImage: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    putImageData: vi.fn(),
    getImageData: vi.fn(() => ({ data: [1, 2, 3, 255] })),
  };
  return { width: 64, height: 64, getContext: () => ctx } as unknown as HTMLCanvasElement;
}

function setup() {
  const display = canvas();
  const ctx = display.getContext("2d")!;
  const layers = new LayerManager(display, ctx, () => {});
  layers.docWidth = layers.docHeight = 64;
  const create = vi.fn(canvas);
  vi.stubGlobal("document", { createElement: create });
  const request = vi.fn<(callback: FrameRequestCallback) => number>(() => 0);
  vi.stubGlobal("requestAnimationFrame", request);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  return { layers, ctx, create, request, renderer: layers.compositor };
}

afterEach(() => vi.unstubAllGlobals());

it("coalesces dirty areas and resets the batch after each frame", () => {
  const { renderer, request, ctx } = setup();
  renderer.schedule({ x0: 1, y0: 2, x1: 10, y1: 12 });
  renderer.schedule({ x0: 5, y0: 0, x1: 20, y1: 8 });
  expect(request).toHaveBeenCalledTimes(1);
  request.mock.calls[0][0](0);
  expect(ctx.clearRect).toHaveBeenCalledWith(1, 0, 19, 12);
  renderer.schedule();
  renderer.schedule({ x0: 0, y0: 0, x1: 5, y1: 5 });
  request.mock.calls[1][0](16);
  expect(ctx.clearRect).toHaveBeenLastCalledWith(0, 0, 64, 64);
});

it("uses the current float only for float-only frames and falls back on refusal", () => {
  const { layers, renderer, request, ctx } = setup();
  const live = vi.spyOn(renderer, "compositeLive").mockReturnValue(false);
  renderer.schedule(null, true);
  layers.floatPreview = () => ({ layerId: 7, render: vi.fn() });
  request.mock.calls[0][0](0);
  expect(live).toHaveBeenCalledWith(new Set([7]), new Set([7]));
  expect(ctx.clearRect).toHaveBeenCalledTimes(1);
  renderer.schedule(null, true);
  renderer.schedule();
  request.mock.calls[1][0](16);
  expect(live).toHaveBeenCalledTimes(1);
  expect(ctx.clearRect).toHaveBeenCalledTimes(2);
});

it("drops a drag copy when same-size canvas replacement invalidates its pixels", () => {
  const { layers, create } = setup();
  const layer = layers.createLayer();
  layers.tree = [layer];
  const ids = new Set([layer.id]);
  expect(layers.compositeLive(ids, ids)).toBe(true);
  const copy = create.mock.results.at(-1)!.value;
  expect(copy).not.toBe(layer.canvas);
  expect(copy.width).toBe(64);
  layers.setDocumentSize(64, 64);
  expect(copy.width).toBe(0);
  expect(layers.compositeLive(ids, ids)).toBe(true);
  expect(create.mock.results.at(-1)!.value.getContext("2d").drawImage).toHaveBeenCalledWith(
    layer.canvas,
    0,
    0,
  );
});

it("draws exports without screen offsets or floating previews", () => {
  const { layers, ctx } = setup();
  const layer = layers.createLayer();
  layers.tree = [layer];
  layers.moveOffset = { ids: new Set([layer.id]), dx: 3, dy: 6 };
  const render = vi.fn();
  layers.floatPreview = () => ({ layerId: layer.id, render });
  layers.drawTree(ctx, 32, 32);
  expect(render).not.toHaveBeenCalled();
  expect(ctx.drawImage).toHaveBeenCalledWith(layer.canvas, 0, 0, 32, 32);
  layers.composite();
  expect(render).toHaveBeenCalledTimes(1);
  expect(ctx.drawImage).toHaveBeenLastCalledWith(expect.anything(), 3, 6, 64, 64);
});

it("restores both screen and tree contexts after a failed redraw", () => {
  const { layers, ctx } = setup();
  layers.tree = [layers.createLayer()];
  vi.mocked(ctx.drawImage).mockImplementationOnce(() => {
    throw Error("draw failed");
  });
  expect(() => layers.composite()).toThrow("draw failed");
  expect(ctx.restore).toHaveBeenCalledTimes(2);
});

it("cancels a queued frame on teardown even when its id is zero", () => {
  const { renderer } = setup();
  renderer.schedule();
  renderer.dispose();
  expect(cancelAnimationFrame).toHaveBeenCalledWith(0);
});

it("draws untinted layers directly under the clip at half coverage", () => {
  const { layers, ctx } = setup();
  const layer = layers.createLayer();
  layers.tree = [layer];
  layers.composite({ x0: 0, y0: 8, x1: 64, y1: 40 });
  expect(ctx.rect).toHaveBeenCalledWith(0, 8, 64, 32);
  expect(ctx.clip).toHaveBeenCalledOnce();
  expect(ctx.drawImage).toHaveBeenCalledWith(layer.canvas, 0, 0);
  expect(layer.ctx.getImageData).not.toHaveBeenCalled();
  layers.composite({ x0: 0, y0: 8, x1: 64, y1: 39 });
  expect(layer.ctx.getImageData).toHaveBeenCalledWith(0, 8, 64, 31);
});

it("bounds tinted reads and covers the final partial strip at the correct offset", () => {
  const { layers, ctx } = setup();
  layers.docWidth = 2050;
  layers.docHeight = 1100;
  const layer = layers.createLayer();
  layer.tint = "#824456";
  layers.tree = [layer];
  layers.composite({ x0: 1, y0: 9, x1: 2049, y1: 1040 });
  expect(vi.mocked(layer.ctx.getImageData).mock.calls).toEqual([
    [1, 9, 2048, 512],
    [1, 521, 2048, 512],
    [1, 1033, 2048, 7],
  ]);
  expect(vi.mocked(ctx.drawImage).mock.calls.map((call) => call.slice(1))).toEqual([
    [1, 9],
    [1, 521],
    [1, 1033],
  ]);
});
