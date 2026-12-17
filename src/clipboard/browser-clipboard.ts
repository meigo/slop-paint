import type { SelectionRect } from "../selection";
import { imageUrlFromClipboard } from "../paste";

/** The selection's pixels, scaled to document (CSS) pixels like the PNG export. */
function toDocResolution(pixels: HTMLCanvasElement, rect: SelectionRect): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(rect.w));
  out.height = Math.max(1, Math.round(rect.h));
  out.getContext("2d")!.drawImage(pixels, 0, 0, out.width, out.height);
  return out;
}

/**
 * Also put the copy on the SYSTEM clipboard as a PNG, so it can be pasted into other apps.
 * Best effort: the internal copy already worked. Safari needs the ClipboardItem built
 * synchronously inside the gesture with a Blob PROMISE (from slop-animator).
 */
export function copyToSystemClipboard(pixels: HTMLCanvasElement, rect: SelectionRect) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return;
  const canvas = toDocResolution(pixels, rect);
  const png = new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png"),
  );
  void navigator.clipboard.write([new ClipboardItem({ "image/png": png })]).catch(() => {});
}

/** Prefer an actual image anywhere in the clipboard over a link in an earlier item.
 * Only fetch an image address if no item offers image bytes. */
export async function clipboardImage(items: ClipboardItems): Promise<Blob | null> {
  for (const item of items) {
    const type = item.types.find((t) => t.startsWith("image/"));
    if (type) return item.getType(type);
  }
  for (const item of items) {
    const read = async (type: string) =>
      item.types.includes(type) ? (await item.getType(type)).text() : "";
    const url = imageUrlFromClipboard(
      await read("text/html"),
      await read("text/uri-list"),
      await read("text/plain"),
    );
    const blob = url ? await fetchImage(url) : null;
    if (blob) return blob;
  }
  return null;
}

/** Fetch an image from another site (it must allow cross-origin reads); `null` if it can't be
 *  read or isn't an image. */
export async function fetchImage(url: string): Promise<Blob | null> {
  try {
    const res = await fetch(url, { mode: "cors", credentials: "omit" });
    const blob = res.ok ? await res.blob() : null;
    return blob?.type.startsWith("image/") ? blob : null;
  } catch {
    return null; // blocked cross-origin, or offline
  }
}

/** What the clipboard holds, for a message when it holds no image: "text/plain, text/uri-list". */
export function clipboardTypes(items: ClipboardItems): string {
  const types = [...new Set(items.flatMap((i) => [...i.types]))];
  return types.length ? types.join(", ") : "nothing";
}
