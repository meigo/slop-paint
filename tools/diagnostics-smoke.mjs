// Runs against a built local Worker only. Never submit synthetic reports to production.
/* global window, document, ErrorEvent */
import { webkit } from "playwright";
import assert from "node:assert/strict";

const origin = "http://127.0.0.1:8799";
const browser = await webkit.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(30000);
  const requests = [];
  page.on("request", (r) => {
    if (r.url() === origin + "/api/diagnostics") requests.push(r);
  });
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.getByText("Background", { exact: true }).first().waitFor();
  const fire = () =>
    page.evaluate(() => {
      const error = new TypeError("Private sketch.psd");
      error.stack =
        "Private sketch.psd@" +
        document.querySelector("script[src]").src +
        ":12:34\nhttps://secret.example/art:1:2";
      window.dispatchEvent(new ErrorEvent("error", { error }));
    });
  const settings = async () => {
    await page.getByRole("button", { name: /^Edit/ }).first().click();
    await page
      .getByRole("menuitem", { name: /^Settings/ })
      .first()
      .click();
    return page.getByRole("combobox", { name: /Share diagnostics/ });
  };
  await fire();
  const toggle = await settings();
  assert.equal(await toggle.inputValue(), "off");
  assert.equal(requests.length, 0);
  await toggle.selectOption("errors");
  const response = page.waitForResponse((r) => r.url() === origin + "/api/diagnostics");
  await fire();
  assert.equal((await response).status(), 204);
  await fire();
  await page.waitForTimeout(100);
  assert.equal(requests.length, 1);
  const r = requests[0];
  assert.equal(r.postDataJSON().frames, "12:34");
  assert.doesNotMatch(r.postData(), /Private|secret|sketch|psd/);
  assert.equal(r.headers().referer, undefined);
  assert.equal(r.headers().cookie, undefined);
  await page.reload();
  const saved = await settings();
  assert.equal(await saved.inputValue(), "errors");
  await saved.selectOption("off");
  await fire();
  await page.waitForTimeout(200);
  assert.equal(requests.length, 1);
  console.log(
    "ok   opt-in, persistence, duplicate suppression, private fields, opt-out and local ingestion",
  );
} finally {
  await browser.close();
}
