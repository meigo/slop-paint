import { afterEach, expect, it, vi } from "vitest";
import { clipboardImage, clipboardTypes, fetchImage } from "../clipboard/browser-clipboard";

function item(parts: Record<string, Blob>): ClipboardItem {
  return {
    presentationStyle: "unspecified",
    types: Object.keys(parts),
    getType: async (type: string) => parts[type],
  };
}
const url = "https://example.test/ink.png";
const link = item({ "text/plain": new Blob([url]) });
const png = new Blob(["pixels"], { type: "image/png" });

afterEach(() => vi.unstubAllGlobals());

it("prefers image bytes from any item to the first item's URL", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect(await clipboardImage([link, item({ "image/png": png })])).toBe(png);
  expect(fetch).not.toHaveBeenCalled();
});
it("reads an image URL without sending credentials", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(png));
  vi.stubGlobal("fetch", fetch);
  const result = await clipboardImage([link]);
  expect(fetch).toHaveBeenCalledWith(url, { mode: "cors", credentials: "omit" });
  expect(await result?.text()).toBe("pixels");
});
it("falls back to the next item when a server returns a non-image", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(new Response("html")).mockResolvedValueOnce(new Response(png)),
  );
  const result = await clipboardImage([
    link,
    item({ "text/html": new Blob(['<img src="https://example.test/other">']) }),
  ]);
  expect(result?.type).toBe("image/png");
});
it("treats a blocked or unsuccessful request as no image", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("blocked"))
      .mockResolvedValueOnce(new Response(png, { status: 404 })),
  );
  expect(await fetchImage(url)).toBeNull();
  expect(await fetchImage(url)).toBeNull();
});
it("reports each clipboard type once and handles an empty clipboard", async () => {
  expect(clipboardTypes([link, link, item({ "image/png": png })])).toBe("text/plain, image/png");
  expect(clipboardTypes([])).toBe("nothing");
  expect(await clipboardImage([])).toBeNull();
});
