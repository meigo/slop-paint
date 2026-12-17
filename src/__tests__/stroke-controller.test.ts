import { afterEach, expect, it, vi } from "vitest";
import { createStrokeController } from "../stroke-controller";
import { drawStroke } from "../brush";
import { pushStrokeEdit } from "../undo";
import type { LayerManager } from "../layers";
import type { Selection } from "../selection";

vi.mock("../appState.svelte.js", () => ({
  app: {
    currentTool: "brush",
    brushType: "smooth",
    brushSettings: { size: 4, smoothing: 0 },
    sizeRange: 1,
  },
  isStrokeTool: () => true,
  activePressureCurve: () => ({ evaluate: (p: number) => p }),
  flashStatus: vi.fn(),
  bumpPixelVersion: vi.fn(),
}));
vi.mock("../layers", () => ({ canvasBacked: () => true }));
vi.mock("../brush", () => ({ drawStroke: vi.fn(), widthRange: () => ({ max: 4 }) }));
vi.mock("../undo", () => ({
  pushStrokeEdit: vi.fn(),
  StrokeBackup: class {
    keep() {}
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function layer(id: number) {
  const noop = () => {};
  return {
    id,
    canvas: { width: 100, height: 100 },
    ctx: {
      save: noop,
      restore: noop,
      getTransform: noop,
      setTransform: noop,
      resetTransform: noop,
      drawImage: noop,
      clearRect: noop,
      beginPath: noop,
      rect: noop,
      clip: noop,
    },
  };
}

function setup() {
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    frames.set(++next, fn);
    return next;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => layer(0).ctx }) });
  const layers = { active: layer(1), docWidth: 100, composite: vi.fn(), setLiveLayer: vi.fn() };
  const controller = createStrokeController({
    layers: layers as unknown as LayerManager,
    selection: { applyClip: vi.fn() } as unknown as Selection,
    zoom: 1,
    hasRefHandles: () => false,
    paintBlock: () => "",
    hideBrushCursor: vi.fn(),
    hideSwatch: vi.fn(),
    scheduleComposite: vi.fn(),
    runTool: vi.fn(),
  });
  const points = [{ x: 20, y: 20, pressure: 0.5, timestamp: 1 }];
  controller.handleStroke(points, false);
  return { frames, layers, controller, points };
}

it("a second press before the next animation frame draws on its own layer", () => {
  const { frames, layers, controller, points } = setup();
  const first = layers.active.ctx;
  controller.handleStroke(points, true);
  expect(frames.size).toBe(0);
  expect(pushStrokeEdit).toHaveBeenCalledTimes(1);
  layers.active = layer(2);
  controller.handleStroke([...points], false);
  expect(frames.size).toBe(1);
  for (const frame of frames.values()) frame(0);
  expect(drawStroke).toHaveBeenCalledTimes(2);
  expect(vi.mocked(drawStroke).mock.calls[0][0]).toBe(first);
  expect(vi.mocked(drawStroke).mock.calls[1][0]).toBe(layers.active.ctx);
  controller.dispose();
});

it("ending early commits once and ignores remaining samples until release", () => {
  const { frames, controller, points } = setup();
  controller.endGesture();
  expect(controller.active).toBe(false);
  expect(controller.isDrawing).toBe(true);
  points.push({ ...points[0], x: 40 });
  controller.handleStroke(points, false);
  controller.handleStroke(points, true);
  expect(controller.isDrawing).toBe(false);
  expect(frames.size).toBe(0);
  expect(drawStroke).toHaveBeenCalledTimes(1);
  expect(pushStrokeEdit).toHaveBeenCalledTimes(1);
  controller.dispose();
});

it("teardown drops queued previews", () => {
  const { frames, controller } = setup();
  controller.dispose();
  expect(frames.size).toBe(0);
  expect(controller.active).toBe(false);
});
