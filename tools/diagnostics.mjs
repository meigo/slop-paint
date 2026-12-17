// Local, authenticated operator dashboard. No report-reading route on the public Worker.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const local = args.includes("--local");
function query(sql) {
  const out = execFileSync(
    resolve("node_modules/.bin/wrangler"),
    [
      "d1",
      "execute",
      "DB",
      "--config",
      "wrangler.diagnostics.local.jsonc",
      local ? "--local" : "--remote",
      "--json",
      "--command",
      sql,
    ],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
  return JSON.parse(out)[0].results;
}
const command = args.filter((a) => a !== "--local");
if (command.length) {
  const [action, id] = command;
  if (!["resolve", "reopen"].includes(action) || !/^\d{1,15}$/.test(id) || command.length !== 2)
    throw Error("Expected resolve or reopen and a numeric dashboard ID");
  query(`UPDATE reports SET resolved=${action === "resolve" ? 1 : 0} WHERE (build,kind,error,location) IN
 (SELECT build,kind,error,location FROM reports WHERE rowid=${id})`);
}
const rows = query(`WITH groups AS (
 SELECT MIN(rowid) id, build,kind,error,location,SUM(hits) reports, MIN(resolved) done,
 MAX(last_seen) latest, sample FROM reports GROUP BY build,kind,error,location
) SELECT id,CASE done WHEN 1 THEN 'Resolved' ELSE 'Open' END status, reports,datetime(latest,'unixepoch') utc,
 build,kind,error,location,sample FROM groups ORDER BY done, latest DESC LIMIT 500`);
const cards = rows.map(({ sample, ...row }) => {
  const r = JSON.parse(sample);
  return {
    ...row,
    context: [
      r.platform,
      r.os || "",
      r.browser,
      r.version || "",
      r.tool,
      r.brush,
      r.width + "×" + r.height,
      r.layers + " layers",
      r.delay ? r.delay + "+ ms" : "",
    ].join(" "),
    actions: r.recent.join(" → "),
    frames: r.frames,
  };
});
console.table(
  cards.map(({ id, status, reports, utc, build, kind, error, location }) => ({
    id,
    status,
    reports,
    utc,
    build,
    kind,
    error,
    location,
  })),
);
const escape = (s) =>
  String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const file = resolve("test-results/diagnostics.html");
mkdirSync("test-results", { recursive: true });
writeFileSync(
  file,
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Slop Paint diagnostics</title>
<style>body{font:15px system-ui;background:#14202b;color:#eff6ff;margin:5vw auto;max-width:980px;padding:0 20px}article{background:#20303f;padding:18px;border-radius:12px;margin:12px 0}small,p{color:#c3d3de}b{color:#6be0c3}input,select{padding:10px;border-radius:7px;border:0;margin:6px 6px 8px 0}code{overflow-wrap:anywhere}</style>
<h1>Slop Paint · Diagnostics</h1><p>${local ? "Local test data" : "Production"} · ${new Date().toISOString()} · ${cards.length} groups shown (up to 500) · Latest sample per group</p>
<input aria-label="Filter reports" placeholder="Build, tool, error…" id="filter"><select aria-label="Status" id="status"><option value="">All statuses</option><option>Open</option><option>Resolved</option></select>
${cards.map((r) => `<article data-state="${escape(r.status)}"><small>#${escape(r.id)} · ${escape(r.status)} · ${escape(r.utc)} UTC · Build ${escape(r.build)}</small><h3>${escape(r.kind)} · ${escape(r.error)} · <b>${escape(r.reports)} reports</b></h3>${escape(r.context)}<p>${escape(r.actions)}</p><code>${escape(r.frames)}</code></article>`).join("") || "<p>No reports yet.</p>"}
<script>document.oninput=()=>{for(const a of document.querySelectorAll("article")){const s=document.querySelector("#status").value;a.hidden=(s&&a.dataset.state!==s)||!a.textContent.toLowerCase().includes(document.querySelector("#filter").value.toLowerCase())}}</script>`,
  { mode: 0o600 },
);
console.log("Private dashboard:", file);
