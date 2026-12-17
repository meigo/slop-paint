import { expect, it, vi } from "vitest";
import { locations, environment } from "../diagnostics";
import { validReport, type Report } from "../diagnostic-schema";
import worker from "../../worker";

const sample: Report = {
  kind: "exception",
  error: "TypeError",
  build: "aB_4-9fZ",
  frames: "2:300,3:400",
  recent: ["brush", "stroke"],
  tool: "brush",
  brush: "ink",
  width: 800,
  height: 600,
  layers: 2,
  platform: "iOS",
  os: 18,
  browser: "Safari",
  version: 18,
  delay: 0,
};
it("keeps only coordinates from the exact executing bundle", () => {
  const url = "https://paint.test/assets/index-aB_4-9fZ.js";
  expect(
    locations(
      "Error: private.psd\n at Alice (" +
        url +
        ":12:34)\nf@" +
        url +
        ":23:45\nhttps://private.test/f.jpg:1:2",
      url,
    ),
  ).toBe("12:34,23:45");
});
it("reduces browser strings to platform and major versions", () => {
  expect(environment("iPad; CPU OS 18_2 like Mac OS X Version/18.2 Safari/605.1")).toEqual({
    platform: "iOS",
    os: 18,
    browser: "Safari",
    version: 18,
  });
});
it.each([
  { message: "private" },
  { recent: ["Alice"] },
  { error: "art.psd" },
  { width: -1 },
  { frames: "https://paint.test" },
  { tool: "custom" },
  { delay: 250 },
  { kind: "slow-redraw", delay: 123 },
  { build: "foo/bar?" },
  { layers: 1.5 },
])("rejects unexpected data %j", (extra) => {
  expect(validReport({ ...sample, ...extra })).toBe(false);
});
const origin = "https://paint.test";
function request(body: unknown, source = origin) {
  const data = JSON.stringify(body);
  return new Request(origin + "/api/diagnostics", {
    method: "POST",
    body: data,
    headers: {
      origin: source,
      "content-type": "application/json",
      "content-length": String(new TextEncoder().encode(data).length),
    },
  });
}
function bindings() {
  const run = vi.fn().mockResolvedValue({});
  const statement = { bind: vi.fn(), run };
  statement.bind.mockReturnValue(statement);
  const DB = { prepare: vi.fn(() => statement) };
  const REPORT_LIMIT = { limit: vi.fn().mockResolvedValue({ success: true }) };
  return { DB, REPORT_LIMIT, statement };
}
it("accepts only same-origin bounded reports and exposes no read endpoint", async () => {
  const env = bindings();
  for (const [req, status] of [
    [new Request(origin + "/api/diagnostics"), 405],
    [new Request(origin + "/dashboard"), 404],
    [request(sample, "https://other.test"), 403],
    [request({ ...sample, secret: "X" }), 400],
    [request("x".repeat(1025)), 413],
  ] as const)
    expect((await worker.fetch(req, env)).status).toBe(status);
  expect(env.DB.prepare).not.toHaveBeenCalled();
});
it("limits writes before accessing storage", async () => {
  const env = bindings();
  env.REPORT_LIMIT.limit.mockResolvedValue({ success: false });
  expect((await worker.fetch(request(sample), env)).status).toBe(429);
  expect(env.DB.prepare).not.toHaveBeenCalled();
});
it("groups reports by build, category, exception class and top frame", async () => {
  const env = bindings();
  expect((await worker.fetch(request(sample), env)).status).toBe(204);
  expect(env.statement.bind).toHaveBeenCalledWith(
    sample.build,
    sample.kind,
    sample.error,
    "2:300",
    JSON.stringify(sample),
  );
  expect(env.statement.run).toHaveBeenCalledOnce();
});
