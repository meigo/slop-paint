// loadPsd on a PSD with no drawing layer (only an empty group, or a layer section with 0 records).
// Node has no DOM: a fake canvas stands in, for ag-psd and for the layers loadPsd creates.
import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { writePsd, initializeCanvas } from "ag-psd";
import { loadPsd, psdBuffer } from "../export-psd";
import { LayerManager } from "../layers";

function fakeCanvas(width: number, height: number) {
  const image = (w: number, h: number) => ({
    width: w,
    height: h,
    data: new Uint8ClampedArray(w * h * 4),
  });
  const ctx = {
    createImageData: image,
    getImageData: (_x: number, _y: number, w: number, h: number) => image(w, h),
    putImageData: () => {},
    drawImage: () => {},
    scale: () => {},
    setTransform: () => {},
    resetTransform: () => {},
  };
  return {
    width,
    height,
    toDataURL: () => "data:image/jpeg;base64,AAAA",
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
}
initializeCanvas(fakeCanvas as never);

const g = globalThis as { document?: unknown };
const hadDocument = "document" in g;
beforeAll(() => {
  g.document = { createElement: () => fakeCanvas(0, 0) };
});
afterAll(() => {
  if (!hadDocument) delete g.document;
});

function manager() {
  const m = new LayerManager(
    null as unknown as HTMLCanvasElement,
    null as unknown as CanvasRenderingContext2D,
    () => {},
  );
  // The document that was open before, at another size, with its layer (id 2) active.
  m.tree = [{ type: "layer", id: 2, name: "Old" } as never];
  m.activeId = 2;
  m.docWidth = 100;
  m.docHeight = 100;
  return m;
}

/** A minimal RGB PSD whose layer-info section is present but holds 0 layer records. */
function zeroRecordPsd(w: number, h: number): ArrayBuffer {
  const bytes: number[] = [];
  const u8 = (v: number) => bytes.push(v & 0xff);
  const u16 = (v: number) => (u8(v >> 8), u8(v));
  const u32 = (v: number) => (u16(v >>> 16), u16(v));
  for (const c of "8BPS") u8(c.charCodeAt(0));
  u16(1); // version
  for (let i = 0; i < 6; i++) u8(0);
  u16(3); // channels
  u32(h);
  u32(w);
  u16(8); // depth
  u16(3); // RGB
  u32(0); // color mode data
  u32(0); // image resources
  u32(6); // layer & mask info: the layer info section below, nothing else
  u32(2); //   layer info length
  u16(0); //   layer count 0
  u16(0); // composite: raw
  for (let i = 0; i < 3 * w * h; i++) u8(200);
  return new Uint8Array(bytes).buffer;
}

describe("loadPsd without a drawing layer", () => {
  it("a PSD of one empty group gets an empty layer, active, at the file's size", () => {
    const buf = writePsd(
      { width: 8, height: 6, children: [{ name: "[slot] arm", children: [] }] },
      { generateThumbnail: false },
    );
    const m = manager();
    expect(loadPsd(buf, m, 1)).toEqual({ width: 8, height: 6 });
    expect(m.tree.map((n) => n.type)).toEqual(["group", "layer"]);
    const layer = m.active;
    expect(layer).toBeDefined();
    expect(layer.id).toBe(m.tree[1].id);
    expect([layer.canvas.width, layer.canvas.height]).toEqual([8, 6]);
    expect([m.docWidth, m.docHeight]).toEqual([100, 100]); // the caller sets the new size
  });

  it("a PSD whose layer section has 0 records opens as its flat image", () => {
    const m = manager();
    expect(loadPsd(zeroRecordPsd(4, 3), m, 1)).toEqual({ width: 4, height: 3 });
    expect(m.tree.length).toBe(1);
    expect(m.active.name).toBe("Background");
    expect([m.active.canvas.width, m.active.canvas.height]).toEqual([4, 3]);
  });
});

describe("node ids", () => {
  it("a layer made after many others never takes an opened layer's id", () => {
    const m = manager();
    const buf = writePsd(
      { width: 8, height: 6, children: [{ name: "Ink" }, { name: "Colour" }] },
      { generateThumbnail: false },
    );
    loadPsd(buf, m, 1);
    const opened = new Set(m.flatAll().map((n) => n.id));
    // A long session: opened files had their own counter from 1000, so the ~1000th new layer
    // took an opened one's id.
    for (let i = 0; i < 1100; i++) {
      const made = m.addLayer();
      expect(opened.has(made.id)).toBe(false);
      m.tree = m.tree.filter((n) => n !== made);
    }
  });
});

describe("isPsdBuffer", () => {
  it("tells a PSD from an image by its signature", async () => {
    const { isPsdBuffer } = await import("../export-psd");
    const psd = writePsd({ width: 4, height: 4, children: [] });
    expect(isPsdBuffer(psd)).toBe(true);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
    expect(isPsdBuffer(png)).toBe(false);
    expect(isPsdBuffer(new ArrayBuffer(2))).toBe(false);
  });
});

describe("project round trip", () => {
  it("preserves group, paint and alpha locks independently", () => {
    const m = manager();
    m.docWidth = 8;
    m.docHeight = 6;
    m.drawTree = () => {};
    const ink = m.createLayer("Ink");
    ink.locked = true;
    const colour = m.createLayer("Colour");
    colour.alphaLock = true;
    m.tree = [
      {
        type: "group",
        id: 8000,
        name: "Page",
        locked: true,
        visible: true,
        opacity: 100,
        collapsed: false,
        children: [ink, colour],
      },
    ];
    const buffer = psdBuffer(m, false);
    const back = manager();
    let copy = false;
    loadPsd(buffer, back, 1, undefined, undefined, {
      checkMemory() {},
      requireCopy() {
        copy = true;
      },
    });
    expect(back.tree[0].locked).toBe(true);
    expect(back.flatLayers().map((l) => [l.locked, l.alphaLock])).toEqual([
      [true, false],
      [false, true],
    ]);
    expect(copy).toBe(false);
  });

  it("rejects oversized headers before allocation and leaves the current document intact", () => {
    const m = manager();
    const buf = zeroRecordPsd(4, 3);
    new DataView(buf).setUint32(18, 8193);
    expect(() => loadPsd(buf, m, 1)).toThrow(/8192/);
    expect(m.active.name).toBe("Old");
  });
});
