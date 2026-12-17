import { expect, it, vi } from "vitest";
import { createSelectionController } from "../selection-controller";
import { pushPixelEdit } from "../undo";
import type { LayerManager } from "../layers";
import type { Selection } from "../selection";

vi.mock("../appState.svelte.js", () => ({ app: {}, flashStatus: vi.fn() }));
vi.mock("../undo", () => ({ pushPixelEdit: vi.fn() }));

function setup() {
  vi.clearAllMocks();
  const source = { id: 1, name: "Ink", ctx: {} };
  const before = { pixels: "original" };
  const hole = { pixels: "lifted" };
  const layers = {
    active: source,
    activeId: 1,
    pixelRatio: 2,
    getSnapshot: () => before,
    snapshotOf: () => hole,
    findLayer: () => source,
    restoreTo: vi.fn(),
    floatPreview: () => null,
    composite: vi.fn(() => layers.floatPreview()),
  };
  const selection = {
    active: true,
    state: "selected",
    hasFloating: false,
    liftPixels: () => ({}),
    beginTransform() {
      this.hasFloating = true;
    },
    renderFloatingTo: vi.fn(),
    onCommit() {},
    onCancel() {},
    commit() {
      this.onCommit();
      this.hasFloating = false;
    },
    cancel() {
      this.onCancel();
      this.hasFloating = false;
    },
  };
  const controller = createSelectionController({
    layers: layers as unknown as LayerManager,
    selection: selection as unknown as Selection,
    refPaintRefused: "",
    paintBlock: () => "",
    selecting: () => false,
    inkBounds: () => null,
    refHandlesBlock: () => "",
    hasRefHandles: () => false,
    canPaste: () => true,
    endGesture: vi.fn(),
    selectTool: vi.fn(),
    storeRefPlacement: vi.fn(),
    clearOutline: vi.fn(),
    scheduleComposite: vi.fn(),
    bumpLayerVersion: vi.fn(),
  });
  controller.bind();
  controller.enterFreeTransform();
  layers.active = { id: 2, name: "Paper", ctx: {} };
  layers.activeId = 2;
  return { controller, source, layers, selection, before, hole };
}

it("applies to the source once and removes the preview before redrawing", () => {
  const { controller, layers, selection, source, before } = setup();
  expect(layers.floatPreview()).toMatchObject({ layerId: 1 });
  controller.onLayerChange();
  expect(selection.renderFloatingTo).toHaveBeenCalledWith(source.ctx);
  expect(pushPixelEdit).toHaveBeenCalledExactlyOnceWith(layers, source, before);
  expect(layers.composite).toHaveLastReturnedWith(null);
  expect(controller.floatingId()).toBeNull();
});

it("restores the original layer on cancel without adding undo history", () => {
  const { controller, layers, source, before } = setup();
  controller.resolveFloat(false);
  expect(layers.restoreTo).toHaveBeenCalledWith(source, before);
  expect(pushPixelEdit).not.toHaveBeenCalled();
  expect(controller.floatingId()).toBeNull();
});

it("restores the hole and keeps the transform editable when export rendering fails", () => {
  const { controller, layers, selection, source, hole } = setup();
  selection.renderFloatingTo.mockImplementation(() => {
    throw Error("render failed");
  });
  expect(() => controller.withFloatApplied(() => 0)).toThrow("render failed");
  expect(layers.restoreTo).toHaveBeenCalledWith(source, hole);
  expect(controller.floatingId()).toBe(1);
});
