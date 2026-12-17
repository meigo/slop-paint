import { describe, it, expect } from "vitest";
import { History, offCanvasRects, rectsBounds, type Command } from "../history";

function counterCmd(state: { n: number }, delta: number): Command {
  return {
    undo: () => {
      state.n -= delta;
    },
    redo: () => {
      state.n += delta;
    },
  };
}

describe("History", () => {
  it("undo reverts the last command and redo re-applies it", () => {
    const s = { n: 0 };
    const h = new History();
    s.n += 5;
    h.push(counterCmd(s, 5));
    expect(s.n).toBe(5);
    h.undo();
    expect(s.n).toBe(0);
    h.redo();
    expect(s.n).toBe(5);
  });

  it("pushing a new command after undo clears the redo stack", () => {
    const s = { n: 0 };
    const h = new History();
    s.n += 5;
    h.push(counterCmd(s, 5));
    h.undo();
    s.n += 2;
    h.push(counterCmd(s, 2));
    h.redo(); // nothing to redo
    expect(s.n).toBe(2);
    expect(h.canRedo).toBe(false);
  });

  it("undo/redo are no-ops on empty stacks", () => {
    const h = new History();
    expect(h.canUndo).toBe(false);
    h.undo();
    h.redo();
    expect(h.canUndo).toBe(false);
  });

  it("caps the undo stack at its max size", () => {
    const s = { n: 0 };
    const h = new History(3);
    for (let i = 0; i < 5; i++) {
      s.n += 1;
      h.push(counterCmd(s, 1));
    }
    let undone = 0;
    while (h.canUndo) {
      h.undo();
      undone++;
    }
    expect(undone).toBe(3); // only the last 3 are retained
  });

  it("drops the oldest commands when the byte budget is exceeded", () => {
    const s = { n: 0 };
    const h = new History(50, 25);
    for (let i = 0; i < 3; i++) {
      s.n += 1;
      h.push({ ...counterCmd(s, 1), bytes: 10 });
    }
    // 30 bytes > 25 → drop the oldest; 20 bytes / 2 commands remain
    let undone = 0;
    while (h.canUndo) {
      h.undo();
      undone++;
    }
    expect(undone).toBe(2);
  });

  it("keeps a single command even if it is over the byte budget", () => {
    const h = new History(50, 10);
    h.push({ ...counterCmd({ n: 0 }, 1), bytes: 99 });
    expect(h.canUndo).toBe(true);
    h.undo();
    expect(h.canUndo).toBe(false);
  });

  it("a step with no pixels doesn't evict a step that alone is over the budget", () => {
    const s = { n: 0 };
    const h = new History(50, 10);
    h.push({ ...counterCmd(s, 1), bytes: 5 });
    h.push({ ...counterCmd(s, 1), bytes: 99 }); // a big Move: evicts the step before it
    h.push(counterCmd(s, 1)); // an eye toggle: no bytes
    let undone = 0;
    while (h.canUndo) {
      h.undo();
      undone++;
    }
    expect(undone).toBe(2); // the toggle and the Move
  });
});

describe("History.onChange", () => {
  /** The toolbar mirrors canUndo/canRedo into $state through this hook — a plain class getter is
   *  not a reactive dependency, so if the hook stops firing the buttons silently stop greying. */
  function tracked() {
    const st = { n: 0 };
    const h = new History();
    const seen: { undo: boolean; redo: boolean }[] = [];
    h.onChange = () => seen.push({ undo: h.canUndo, redo: h.canRedo });
    return { st, h, seen };
  }

  it("fires on push, undo, redo and clear, reporting the state AFTER the change", () => {
    const { st, h, seen } = tracked();
    h.push(counterCmd(st, 1));
    expect(seen.at(-1)).toEqual({ undo: true, redo: false });
    h.undo();
    expect(seen.at(-1)).toEqual({ undo: false, redo: true });
    h.redo();
    expect(seen.at(-1)).toEqual({ undo: true, redo: false });
    h.clear();
    expect(seen.at(-1)).toEqual({ undo: false, redo: false });
    expect(seen).toHaveLength(4);
  });

  it("does not fire when undo/redo have nothing to do", () => {
    const { h, seen } = tracked();
    h.undo();
    h.redo();
    expect(seen).toHaveLength(0);
  });

  it("reports redo as unavailable once a push clears the redo stack", () => {
    const { st, h, seen } = tracked();
    h.push(counterCmd(st, 1));
    h.undo();
    expect(h.canRedo).toBe(true);
    h.push(counterCmd(st, 2));
    expect(seen.at(-1)).toEqual({ undo: true, redo: false });
  });
});

describe("History.layerChanges", () => {
  it("counts each push, undo and redo by the layers its step can change", () => {
    const s = { n: 0 };
    const h = new History();
    h.push(counterCmd(s, 1)); // one layer by default
    expect(h.layerChanges).toBe(1);
    h.push({ ...counterCmd(s, 1), layers: 3 }); // a Move of three layers: one step
    expect(h.layerChanges).toBe(4);
    h.undo();
    h.redo();
    expect(h.layerChanges).toBe(10);
    h.clear();
    expect(h.layerChanges).toBe(10); // only grows: the guard takes differences
  });
});

describe("rectsBounds", () => {
  it("is the smallest rect holding them all", () => {
    expect(rectsBounds([{ x: 64, y: 0, w: 64, h: 64 }])).toEqual({ x: 64, y: 0, w: 64, h: 64 });
    expect(
      rectsBounds([
        { x: 64, y: 128, w: 64, h: 64 },
        { x: 0, y: 0, w: 10, h: 3 },
        { x: 192, y: 64, w: 8, h: 64 },
      ]),
    ).toEqual({ x: 0, y: 0, w: 200, h: 192 });
  });
});

describe("offCanvasRects", () => {
  it("is the strips a shift carries off the canvas, without overlap", () => {
    expect(offCanvasRects(100, 50, 0, 0)).toEqual([]);
    expect(offCanvasRects(100, 50, 10, 0)).toEqual([{ x: 90, y: 0, w: 10, h: 50 }]);
    expect(offCanvasRects(100, 50, -10, 0)).toEqual([{ x: 0, y: 0, w: 10, h: 50 }]);
    expect(offCanvasRects(100, 50, 0, -5)).toEqual([{ x: 0, y: 0, w: 100, h: 5 }]);
    expect(offCanvasRects(100, 50, 10, 5)).toEqual([
      { x: 90, y: 0, w: 10, h: 50 },
      { x: 0, y: 45, w: 90, h: 5 },
    ]);
    expect(offCanvasRects(100, 50, -10, -5)).toEqual([
      { x: 0, y: 0, w: 10, h: 50 },
      { x: 10, y: 0, w: 90, h: 5 },
    ]);
  });

  it("is the whole canvas once the shift is a canvas or more", () => {
    expect(offCanvasRects(100, 50, 300, 7)).toEqual([{ x: 0, y: 0, w: 100, h: 50 }]);
    expect(offCanvasRects(100, 50, 3, -80)).toEqual([
      { x: 97, y: 0, w: 3, h: 50 },
      { x: 0, y: 0, w: 97, h: 50 },
    ]);
  });
});

describe("history retention after switching stacks", () => {
  it("charges detached additions and drops the most distant redo first", () => {
    const state = { n: 3 };
    const h = new History(50, 20);
    for (let i = 0; i < 3; i++) h.push({ ...counterCmd(state, 1), bytes: 0, redoBytes: 10 });
    h.undo();
    h.undo();
    h.undo();
    expect(state.n).toBe(0);
    h.redo();
    h.redo();
    expect(state.n).toBe(2);
    expect(h.canRedo).toBe(false);
  });
  it("releases redo-only bytes when branching", () => {
    const state = { n: 2 };
    const h = new History(50, 20);
    h.push({ ...counterCmd(state, 1), bytes: 10 });
    h.push({ ...counterCmd(state, 1), bytes: 0, redoBytes: 10 });
    h.undo();
    h.push({ ...counterCmd(state, 1), bytes: 10 });
    h.undo();
    expect(h.canUndo).toBe(true);
  });
  it("a deletion costs memory again on redo", () => {
    const state = { n: 2 };
    const h = new History(50, 20);
    h.push({ ...counterCmd(state, 1), bytes: 10, redoBytes: 0 });
    h.undo();
    h.redo();
    h.push({ ...counterCmd(state, 1), bytes: 15 });
    h.undo();
    expect(h.canUndo).toBe(false);
  });
});
