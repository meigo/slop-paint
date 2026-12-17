import { validReport } from "../src/diagnostic-schema";

interface Statement {
  bind(...values: (string | number)[]): Statement;
  run(): Promise<unknown>;
}
interface Env {
  DB: { prepare(sql: string): Statement };
  REPORT_LIMIT: { limit(input: { key: string }): Promise<{ success: boolean }> };
}
const reply = (status: number) =>
  new Response(null, { status, headers: { "Cache-Control": "no-store" } });
const maxBytes = 1024;
export default {
  async fetch(req: Request, env: Env) {
    const url = new URL(req.url);
    if (url.pathname !== "/api/diagnostics" || url.search) return reply(404);
    if (req.method !== "POST") return reply(405);
    if (req.headers.get("Origin") !== url.origin) return reply(403);
    if (req.headers.get("Content-Type") !== "application/json") return reply(415);
    const size = Number(req.headers.get("Content-Length"));
    if (!size || size > maxBytes || !req.body) return reply(413);
    // One shared budget per Cloudflare location, with no user or IP keys.
    if (!(await env.REPORT_LIMIT.limit({ key: "diagnostics" })).success) return reply(429);
    let r: unknown;
    try {
      const bytes = await req.arrayBuffer();
      if (bytes.byteLength > maxBytes) return reply(413);
      r = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return reply(400);
    }
    if (!validReport(r)) return reply(400);
    await env.DB.prepare(
      `INSERT INTO reports(day,build,kind,error,location,sample,last_seen)
 VALUES(date('now'),?,?,?,?,?,unixepoch())
 ON CONFLICT(day,build,kind,error,location) DO UPDATE SET
 hits=hits+1,sample=excluded.sample,last_seen=excluded.last_seen,resolved=0`,
    )
      .bind(r.build, r.kind, r.error, r.frames.split(",")[0], JSON.stringify(r))
      .run();
    return reply(204);
  },
  async scheduled(_event: unknown, env: Env) {
    await env.DB.prepare("DELETE FROM reports WHERE day <= date('now','-30 days')").run();
  },
};
