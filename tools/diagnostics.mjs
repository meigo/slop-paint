// Local, authenticated operator dashboard. No report-reading route on the public Worker.
import { execFile } from "node:child_process";
import { URL } from "node:url";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const local = args.includes("--local");
const snapshot = args.includes("--snapshot");
const run = promisify(execFile);
async function query(sql) {
  const { stdout: out } = await run(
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
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 30000 },
  );
  return JSON.parse(out)[0].results;
}
const command = args.filter((a) => !["--local", "--snapshot", "--no-open"].includes(a));
if (command.length) {
  const [action, id] = command;
  if (!["resolve", "reopen"].includes(action) || !/^\d{1,15}$/.test(id) || command.length !== 2)
    throw Error("Expected resolve or reopen and a numeric dashboard ID");
  await query(`UPDATE reports SET resolved=${action === "resolve" ? 1 : 0} WHERE (build,kind,error,location) IN
 (SELECT build,kind,error,location FROM reports WHERE rowid=${id})`);
}
async function reports() {
  const rows = await query(`WITH groups AS (
 SELECT MIN(rowid) id, build,kind,error,location,SUM(hits) reports, MIN(resolved) done,
 MAX(last_seen) latest, sample FROM reports GROUP BY build,kind,error,location
) SELECT id,CASE done WHEN 1 THEN 'Resolved' ELSE 'Open' END status, reports,datetime(latest,'unixepoch') utc,
 build,kind,error,location,sample FROM groups ORDER BY done, latest DESC LIMIT 500`);
  return rows.map(({ sample, ...row }) => {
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
}
const template = readFileSync(new URL("./diagnostics.html", import.meta.url), "utf8");
const escape = (s) =>
  String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
function render(cards) {
  const content = cards
    .map(
      (r) =>
        `<article data-state="${escape(r.status)}"><small>#${escape(r.id)} · ${escape(r.status)} · ${escape(r.utc)} UTC · Build ${escape(r.build)}</small><h3>${escape(r.kind)} · ${escape(r.error)} · <b>${escape(r.reports)} reports</b></h3>${escape(r.context)}<p>${escape(r.actions)}</p><code>${escape(r.frames)}</code></article>`,
    )
    .join("");
  return template
    .replace("{{environment}}", local ? "Local test data" : "Production")
    .replace("{{time}}", new Date().toISOString().slice(0, 19).replace("T", " ") + " UTC")
    .replace("{{mode}}", snapshot ? "hidden" : "")
    .replace("{{reports}}", () => content || "<p>No reports yet.</p>");
}
if (snapshot || command.length) {
  const cards = await reports();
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
  if (snapshot) {
    const file = resolve("test-results/diagnostics.html");
    mkdirSync("test-results", { recursive: true });
    writeFileSync(file, render(cards), { mode: 0o600 });
    console.log("Private snapshot:", file);
  }
} else {
  // A random path and strict Host check keep unrelated browser pages from triggering D1 queries.
  const path = "/" + randomBytes(24).toString("hex");
  let host;
  let pending;
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    if (req.headers.host !== host || req.method !== "GET" || req.url !== path) {
      res.writeHead(404).end();
      return;
    }
    try {
      pending ??= reports()
        .then(render)
        .finally(() => {
          pending = undefined;
        });
      const html = await pending;
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
    } catch (error) {
      console.error("Could not load reports:", error.message);
      res
        .writeHead(503, { "Content-Type": "text/plain; charset=utf-8" })
        .end("Could not load reports. Check Wrangler access in Terminal and reload.");
    }
  });
  server.listen(0, "127.0.0.1", async () => {
    host = "127.0.0.1:" + server.address().port;
    const url = "http://" + host + path;
    console.log("Private dashboard:", url);
    console.log("Keep this terminal open. Press Ctrl+C to stop.");
    if (args.includes("--no-open")) return;
    const [program, ...params] =
      process.platform === "darwin"
        ? ["open", url]
        : process.platform === "win32"
          ? ["explorer.exe", url]
          : ["xdg-open", url];
    try {
      await run(program, params);
    } catch {
      console.log("Open the dashboard link above in your browser.");
    }
  });
}
