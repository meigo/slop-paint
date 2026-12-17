import { report } from "./diagnostics";
import { mount } from "svelte";
import App from "./App.svelte";
import { clearSticky, flashStatus } from "./appState.svelte.js";
import "./app.css";

// An iPad has no console to look at, so an uncaught error says so in the status bar and stays there
// (sticky) — with where it came from, since a silent failure there otherwise just looks like "undo
// does nothing".
function reportError(what: unknown, where = "") {
  const err = what instanceof Error ? what : null;
  const message = err ? `${err.name}: ${err.message}` : String(what);
  const frame = err?.stack?.split("\n").find((l) => l.includes("/")) ?? where;
  clearSticky("Error —"); // the latest error only, beside any other lasting condition
  flashStatus(`Error — ${message}${frame ? ` (${frame.trim().replace(/^at /, "")})` : ""}`, 0);
}
window.addEventListener("error", (e) => {
  report("exception", e.error);
  reportError(e.error ?? e.message, `${e.filename.split("/").pop()}:${e.lineno}:${e.colno}`);
});
window.addEventListener("unhandledrejection", (e) => {
  report("rejection", e.reason);
  reportError(e.reason);
});

mount(App, { target: document.getElementById("app")! });
