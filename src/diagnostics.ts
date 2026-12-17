import {
  actions,
  errors,
  validReport,
  type Report,
  type DiagnosticKind,
} from "./diagnostic-schema";

export const available = import.meta.env.MODE === "diagnostics" && import.meta.env.PROD;

type Context = Pick<Report, "width" | "height" | "layers" | "tool" | "brush">;
let context: (() => Context) | undefined;
const preference = "slop-paint-diagnostics-v1";
export type Consent = "off" | "errors" | "performance";
export function consent(): Consent {
  if (!available) return "off";
  try {
    const v = localStorage.getItem(preference);
    if (v === "errors" || v === "performance") return v;
  } catch {
    /* Leave reporting off when storage is blocked. */
  }
  return "off";
}
let enabled = consent();
let recent: string[] = [];
const sent = new Set<string>();
export function setConsent(mode: Consent) {
  if (!available) return;
  enabled = mode;
  recent = [];
  try {
    localStorage.setItem(preference, mode);
  } catch {
    /* Current page only. */
  }
}
export function configureDiagnostics(read: () => Context) {
  if (!available) return;
  context = read;
  window.addEventListener("storage", (e) => {
    if (e.key === preference || e.key === null) {
      enabled = consent();
      recent = [];
    }
  });
}
export function noteAction(action: string) {
  if (!available) return;
  if (enabled === "off" || !actions.includes(action) || recent.at(-1) === action) return;
  recent.push(action);
  if (recent.length > 5) recent.shift();
}
export function performanceEnabled() {
  if (!available) return false;
  return enabled === "performance";
}
export function environment(ua: string) {
  const browser = /Edg(?:iOS|A)?\//.test(ua)
    ? "Edge"
    : /Chrome|CriOS/.test(ua)
      ? "Chrome"
      : /Firefox|FxiOS/.test(ua)
        ? "Firefox"
        : /Safari/.test(ua)
          ? "Safari"
          : "Other";
  const platform = /iPhone|iPad|iPod/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Mac OS X/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /Linux/.test(ua)
            ? "Linux"
            : "Other";
  const version = Number(
    ua.match(
      browser === "Edge" ? /Edg(?:iOS|A)?\/(\d+)/ : /(?:Chrome|CriOS|Firefox|FxiOS|Version)\/(\d+)/,
    )?.[1] ?? 0,
  );
  const os = Number(ua.match(/(?:OS |Mac OS X |Android |Windows NT )(\d+)/)?.[1] ?? 0);
  return { browser, version, platform, os };
}

// Only line and column pairs pointing at this exact bundle. Never serialize the stack.
export function locations(stack: string, url: string) {
  const frames: string[] = [];
  for (const line of stack.slice(0, 8192).split("\n")) {
    const i = line.lastIndexOf(url + ":");
    if (i < 0) continue;
    const match = line.slice(i + url.length).match(/^:(\d{1,7}):(\d{1,8})\)?\s*$/);
    if (match) frames.push(match[1] + ":" + match[2]);
    if (frames.length === 4) break;
  }
  return frames.join(",");
}

export function report(kind: DiagnosticKind, reason?: unknown, ms = 0) {
  if (!available) return;
  if (enabled === "off" || !context || sent.size >= 10) return;
  if (kind === "slow-redraw" && (!performanceEnabled() || ms < 100)) return;
  try {
    const url = import.meta.url;
    const build = new URL(url).pathname.match(/^\/assets\/index-([\w-]{8})\.js$/)?.[1];
    if (!build) return; // Never send from the development server.
    const err = reason instanceof Error || reason instanceof DOMException ? reason : null;
    const error = err && errors.includes(err.name) ? err.name : "Other";
    const frames = locations(err?.stack ?? "", url);
    const key = [kind, error, frames.split(",")[0]].join("/");
    if (sent.has(key)) return;
    const data: Report = {
      ...context(),
      ...environment(navigator.userAgent),
      kind,
      error,
      frames,
      build,
      recent,
      delay:
        kind === "slow-redraw" ? (ms >= 1000 ? 1000 : ms >= 500 ? 500 : ms >= 250 ? 250 : 100) : 0,
    };
    if (!validReport(data)) return;
    sent.add(key);
    void fetch("/api/diagnostics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* Diagnostics must never interrupt a drawing or recursively report themselves. */
  }
}
