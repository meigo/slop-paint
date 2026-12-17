import { describe, it, expect } from "vitest";
import { writePsd, type Layer } from "ag-psd";
import { needsPsdCopy, psdImportBytes } from "../psd-import";
import { tintEffects } from "../tint";

describe("PSD import", () => {
  it("counts nested full-size destination layers at the selected resolution", () => {
    const buf = writePsd({
      width: 8,
      height: 6,
      children: [{ children: [{ name: "A" }, { name: "B" }] }],
    });
    expect(psdImportBytes(buf, 2) - psdImportBytes(buf, 1)).toBe(2 * 8 * 6 * 4 * 3);
  });
  const risky: Layer[] = [
    { mask: {} },
    { adjustment: { type: "invert" } },
    { text: { text: "Hello" } },
    { effects: { ...tintEffects("#123456"), dropShadow: [{}] } },
    { clipping: true },
    { left: -1 },
  ];
  it.each(risky)("protects a nested unsupported layer %#", (layer) => {
    expect(needsPsdCopy({ width: 8, height: 6, children: [{ children: [layer] }] })).toBe(true);
  });
  it("allows normal project tints", () => {
    expect(
      needsPsdCopy({ width: 8, height: 6, children: [{ effects: tintEffects("#123456") }] }),
    ).toBe(false);
  });
});
