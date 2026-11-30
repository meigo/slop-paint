import { describe, expect, it } from "vitest";
import type { InputPoint } from "../input";
import {
  isStraight,
  linePoints,
  pressureProfile,
  snapEnd,
  withoutRest,
  MIN_LINE_PX,
} from "../straight-line";

const pt = (x: number, y: number, pressure = 0.5, timestamp = 0): InputPoint => ({
  x,
  y,
  pressure,
  timestamp,
});
const path = (f: (t: number) => [number, number], n = 60) =>
  Array.from({ length: n + 1 }, (_, i) => pt(...f(i / n)));

describe("isStraight", () => {
  it("takes a wobbly line, at any angle", () => {
    expect(
      isStraight(
        path((t) => [300 * t, 5 * Math.sin(t * 9)]),
        1,
      ),
    ).toBe(true);
    expect(
      isStraight(
        path((t) => [-200 * t, 180 * t]),
        1,
      ),
    ).toBe(true);
  });
  it("leaves a curve, a corner and a closed shape", () => {
    expect(
      isStraight(
        path((t) => [300 * t, 60 * Math.sin(t * Math.PI)]),
        1,
      ),
    ).toBe(false);
    expect(
      isStraight(
        path((t) => (t < 0.5 ? [400 * t, 0] : [200, 400 * t - 200])),
        1,
      ),
    ).toBe(false);
    expect(
      isStraight(
        path((t) => [100 * Math.cos(t * 6.283), 100 * Math.sin(t * 6.283)]),
        1,
      ),
    ).toBe(false);
  });
  it("leaves a scribble back and forth along a line", () => {
    const there = path((t) => [300 * t, 0]);
    expect(isStraight([...there, ...there.slice().reverse(), ...there], 1)).toBe(false);
  });
  it("measures its shortest line on screen", () => {
    const l = path((t) => [(MIN_LINE_PX - 1) * t, 0]);
    expect(isStraight(l, 1)).toBe(false);
    expect(isStraight(l, 0.5)).toBe(true); // at 200%
  });
  it("isn't put off by a long trembling rest at the end", () => {
    const rest = Array.from({ length: 400 }, (_, i) => pt(100 + (i % 2) * 0.6, 0));
    expect(isStraight([...path((t) => [100 * t, 0]), ...rest], 1)).toBe(true);
  });
  it("refuses a single point", () => {
    expect(isStraight([pt(0, 0)], 1)).toBe(false);
  });
});

describe("snapEnd", () => {
  it("snaps near 0, 45, 90 and 180 degrees, and not further off", () => {
    expect(snapEnd(pt(0, 0), pt(100, 3)).y).toBeCloseTo(0);
    const d = snapEnd(pt(0, 0), pt(100, 97));
    expect(d.x).toBeCloseTo(d.y);
    expect(snapEnd(pt(0, 0), pt(-2, 100)).x).toBeCloseTo(0);
    expect(snapEnd(pt(5, 5), pt(-95, 3)).y).toBeCloseTo(5);
    expect(snapEnd(pt(0, 0), pt(100, 10))).toEqual({ x: 100, y: 10 });
  });
  it("leaves a zero-length line alone", () => {
    expect(snapEnd(pt(7, 8), pt(7, 8))).toEqual({ x: 7, y: 8 });
  });
});

describe("linePoints", () => {
  const profile = pressureProfile([pt(0, 0, 0.2), pt(50, 0, 0.8), pt(100, 0, 0.4)]);
  it("spreads the stroke's pressure along a line of another length", () => {
    const l = linePoints(pt(10, 10, 0.2, 1000), { x: 10, y: 410 }, profile, 4);
    expect(l[0]).toMatchObject({ x: 10, y: 10, pressure: 0.2, timestamp: 1000 });
    expect(l[l.length >> 1].pressure).toBeCloseTo(0.8);
    expect(l.at(-1)).toMatchObject({ x: 10, y: 410 });
    expect(l.at(-1)!.pressure).toBeCloseTo(0.4);
  });
  it("is spaced evenly, and fast enough never to pool", () => {
    const l = linePoints(pt(0, 0), { x: 300, y: 400 }, profile, 4);
    for (let i = 1; i < l.length; i++) {
      const d = Math.hypot(l[i].x - l[i - 1].x, l[i].y - l[i - 1].y);
      expect(d).toBeLessThanOrEqual(4.001);
      expect(d / (l[i].timestamp - l[i - 1].timestamp)).toBeGreaterThan(0.3);
    }
  });
  it("draws a press that hasn't moved, and a one-point profile", () => {
    const l = linePoints(pt(1, 2), { x: 1, y: 2 }, pressureProfile([pt(1, 2, 0.6)]), 4);
    expect(l).toHaveLength(2);
    expect(l.every((p) => p.x === 1 && p.y === 2 && p.pressure === 0.6)).toBe(true);
  });
});

describe("withoutRest", () => {
  it("drops the hold's time but ends where the pen rested", () => {
    const pts = [
      ...Array.from({ length: 11 }, (_, i) => pt(i * 10, 0, 0.5, i * 8)),
      ...Array.from({ length: 30 }, (_, i) => pt(100, 0, 0.5, 80 + i * 16)),
    ];
    const cut = withoutRest(pts, 4);
    expect(cut).toHaveLength(11);
    expect(cut.at(-1)).toMatchObject({ x: 100, y: 0 });
    expect(cut.at(-1)!.timestamp).toBeLessThan(100);
  });
});
