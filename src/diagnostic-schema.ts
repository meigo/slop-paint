// Public wire format. No free text, URLs, exception messages or user-defined names.
const kinds = [
  "exception",
  "rejection",
  "autosave-write",
  "autosave-encode",
  "autosave-restore",
  "blank-layers",
  "canvas-memory",
  "slow-redraw",
] as const;
export type DiagnosticKind = (typeof kinds)[number];
const tools = ["brush", "eraser", "blend", "fill", "select", "move", "eyedropper", "outline"];
const brushes = [
  "smooth",
  "ink",
  "calligraphy",
  "dry",
  "watercolor",
  "pencil",
  "charcoal",
  "airbrush",
  "blend",
];
export const errors = [
  "Error",
  "TypeError",
  "SyntaxError",
  "RangeError",
  "ReferenceError",
  "URIError",
  "QuotaExceededError",
  "InvalidStateError",
  "SecurityError",
  "AbortError",
  "NotAllowedError",
  "DataCloneError",
  "UnknownError",
  "NotFoundError",
  "Other",
];
export const actions = [...tools, "undo", "redo", "replace", "save", "paste", "warp", "stroke"];
const platforms = ["iOS", "Android", "macOS", "Windows", "Linux", "Other"];
const browsers = ["Chrome", "Safari", "Firefox", "Edge", "Other"];

export interface Report {
  kind: DiagnosticKind;
  error: string;
  build: string;
  frames: string;
  tool: string;
  brush: string;
  recent: string[];
  width: number;
  height: number;
  layers: number;
  platform: string;
  os: number;
  browser: string;
  version: number;
  delay: number;
}
const integer = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n <= max;
export function validReport(value: unknown): value is Report {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const r = value as Report;
  return (
    Object.keys(r).length === 15 &&
    kinds.includes(r.kind) &&
    errors.includes(r.error) &&
    tools.includes(r.tool) &&
    brushes.includes(r.brush) &&
    typeof r.build === "string" &&
    /^[a-zA-Z0-9_-]{8}$/.test(r.build) &&
    typeof r.frames === "string" &&
    /^(?:[0-9]{1,7}:[0-9]{1,8}(?:,[0-9]{1,7}:[0-9]{1,8}){0,3})?$/.test(r.frames) &&
    Array.isArray(r.recent) &&
    r.recent.length <= 5 &&
    r.recent.every((a) => actions.includes(a)) &&
    integer(r.width, 100000) &&
    integer(r.height, 100000) &&
    integer(r.layers, 10000) &&
    platforms.includes(r.platform) &&
    browsers.includes(r.browser) &&
    integer(r.os, 999) &&
    integer(r.version, 999) &&
    (r.kind === "slow-redraw" ? [100, 250, 500, 1000].includes(r.delay) : r.delay === 0)
  );
}
