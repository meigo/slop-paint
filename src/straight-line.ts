import type { InputPoint } from "./input";

/**
 * Straight lines: a roughly straight stroke held still at its end becomes a line (the stroke is
 * kept as an undo step), and Shift + drag draws one from the press. Pure — App does the drawing.
 */

type Pt = { x: number; y: number };

/** How long the pen rests before the stroke turns straight. */
export const HOLD_MS = 500;
/** How far it may drift meanwhile, in SCREEN px. Looser than `STILL_PX` (Stream's 50 ms pause): a
 *  Pencil held for half a second trembles past that. */
export const HOLD_PX = 4;
/** A shorter stroke (SCREEN px, end to end) stays as drawn. */
export const MIN_LINE_PX = 40;
/** The line's end stays where the stroke was held until the pen is this far away (SCREEN px), so a
 *  slide at the lift doesn't move it. */
export const LOCK_PX = 8;
/** How near a multiple of 45° (of the page) a line snaps to it. */
export const SNAP_DEGREES = 3;

/** How far the stroke may bow off the chord: this share of its length, or a few SCREEN px on a
 *  short one. */
const BOW = 0.05;
const BOW_MIN_PX = 4;
/** How much longer than the chord the path may be: more is a scribble along the line. */
const MAX_TRAVEL = 1.25;

/** Whether the stroke is straight enough to become a line. `px`: one screen px in document px. */
export function isStraight(points: readonly Pt[], px: number): boolean {
  if (points.length < 2) return false;
  const a = points[0];
  const b = points[points.length - 1];
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  if (chord < MIN_LINE_PX * px) return false;
  const ux = (b.x - a.x) / chord;
  const uy = (b.y - a.y) / chord;
  const bow = Math.max(BOW * chord, BOW_MIN_PX * px);
  let travel = 0;
  let from = a; // steps under a screen px (a resting pen's tremble) don't count as travel
  for (const p of points) {
    const x = p.x - a.x;
    const y = p.y - a.y;
    if (Math.abs(x * uy - y * ux) > bow) return false;
    const step = Math.hypot(p.x - from.x, p.y - from.y);
    if (step < px) continue;
    travel += step;
    from = p;
  }
  return travel <= MAX_TRAVEL * chord;
}

/** `end`, turned about `start` to a multiple of 45° when it is within `SNAP_DEGREES` of one. */
export function snapEnd(start: Pt, end: Pt): Pt {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const angle = Math.atan2(dy, dx);
  const step = Math.PI / 4;
  const snapped = Math.round(angle / step) * step;
  if (Math.abs(angle - snapped) > (SNAP_DEGREES * Math.PI) / 180) return { x: end.x, y: end.y };
  const ux = Math.cos(snapped);
  const uy = Math.sin(snapped);
  const along = dx * ux + dy * uy;
  return { x: start.x + ux * along, y: start.y + uy * along };
}

/** The stroke's pressure at `PROFILE_STEPS + 1` even steps along its length. */
const PROFILE_STEPS = 64;
export function pressureProfile(points: readonly InputPoint[]): number[] {
  const at = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    at.push(at[i - 1] + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const total = at[at.length - 1];
  const out: number[] = [];
  let i = 0;
  for (let k = 0; k <= PROFILE_STEPS; k++) {
    const s = (total * k) / PROFILE_STEPS;
    while (i < points.length - 2 && at[i + 1] < s) i++;
    const a = points[i];
    const b = points[Math.min(i + 1, points.length - 1)];
    const len = at[Math.min(i + 1, points.length - 1)] - at[i];
    const t = len > 0 ? Math.min(1, (s - at[i]) / len) : 0;
    out.push(a.pressure + (b.pressure - a.pressure) * t);
  }
  return out;
}

/** The line's pace, in document px per ms: well above where Ink's Pool starts. */
const PACE = 2;

/** The line as stroke points every `spacing` (document px), its pressure spread along it. The
 *  first point is `start` itself, time included: it seeds the brushes' noise, so the line keeps its
 *  bristles and wobble while its end moves. */
export function linePoints(
  start: InputPoint,
  end: Pt,
  profile: readonly number[],
  spacing: number,
): InputPoint[] {
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  const steps = Math.max(1, Math.ceil(length / spacing));
  const out: InputPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const at = t * (profile.length - 1);
    const k = Math.min(profile.length - 2, Math.floor(at));
    out.push({
      ...start,
      x: start.x + (end.x - start.x) * t,
      y: start.y + (end.y - start.y) * t,
      pressure: profile[k] + (profile[k + 1] - profile[k]) * (at - k),
      timestamp: start.timestamp + (t * length) / PACE,
    });
  }
  return out;
}

/** `points` without the rest at their end (everything within `radius` of the last point): the hold
 *  isn't part of the stroke, and Ink's Pool would leave a blot for it. */
export function withoutRest(points: InputPoint[], radius: number): InputPoint[] {
  const last = points[points.length - 1];
  let i = points.length - 1;
  while (i >= 0 && Math.hypot(points[i].x - last.x, points[i].y - last.y) <= radius) i--;
  if (i < 0) return points;
  const d = Math.hypot(points[i].x - last.x, points[i].y - last.y);
  return [...points.slice(0, i + 1), { ...last, timestamp: points[i].timestamp + d / PACE }];
}
