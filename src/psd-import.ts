import { readPsd, type Psd, type Layer } from "ag-psd";
import { MAX_DOC_PX } from "./resize";
import { layerMemoryBytes } from "./persist/autosave-plan";
import { tintFromPsd } from "./tint";
import { refFromPlaced } from "./ref-placement";

function checkSize(w: number, h: number) {
  if (w < 1 || h < 1 || w > MAX_DOC_PX || h > MAX_DOC_PX)
    throw new Error(`${w}×${h} px — a document is at most ${MAX_DOC_PX} a side`);
}

/** Read the record bounds without allocating pixel buffers. The decoded source and
 * the new full-document canvases coexist during import. */
export function psdImportBytes(buffer: ArrayBuffer, dpr: number): number {
  const header = new DataView(buffer);
  checkSize(header.getUint32(18), header.getUint32(14));
  const psd = readPsd(buffer, {
    skipThumbnail: true,
    skipLayerImageData: true,
    skipCompositeImageData: true,
    skipLinkedFilesData: true,
  });
  let count = 0;
  let decoded = 0;
  function visit(layer: Layer) {
    if (layer.children) return layer.children.forEach(visit);
    count++;
    for (const rect of [layer, layer.mask, layer.realMask]) {
      if (!rect) continue;
      const w = (rect.right ?? 0) - (rect.left ?? 0);
      const h = (rect.bottom ?? 0) - (rect.top ?? 0);
      if (w && h) {
        checkSize(w, h);
        decoded += w * h * 4;
      }
    }
  }
  psd.children?.forEach(visit);
  if (!count) decoded += psd.width * psd.height * 4;
  return decoded + layerMemoryBytes(Math.max(count, 1), psd.width, psd.height, dpr);
}

/** Save a copy when rebuilding the PSD would discard editing data. */
export function needsPsdCopy(psd: Psd): boolean {
  function lossy(l: Layer): boolean {
    if (
      l.mask ||
      l.realMask ||
      l.vectorMask ||
      l.filterMask ||
      l.adjustment ||
      l.text ||
      l.vectorFill ||
      l.vectorStroke ||
      l.clipping ||
      l.artboard ||
      l.knockout ||
      (l.fillOpacity ?? 1) !== 1 ||
      l.linkGroup ||
      l.protected?.position !== l.protected?.composite
    )
      return true;
    if (l.children)
      return (
        !!l.effects || (!!l.blendMode && l.blendMode !== "pass through") || l.children.some(lossy)
      );
    if (
      (l.left ?? 0) < 0 ||
      (l.top ?? 0) < 0 ||
      (l.right ?? 0) > psd.width ||
      (l.bottom ?? 0) > psd.height
    )
      return true;
    const p = l.placedLayer;
    if (
      p &&
      (p.filter ||
        p.type !== "raster" ||
        (p.warp && p.warp.style !== "none") ||
        !refFromPlaced(p, psd.linkedFiles))
    )
      return true;
    const e = l.effects;
    if (!e) return false;
    const fill = e.solidFill?.[0];
    return (
      !tintFromPsd(e) ||
      e.solidFill?.length !== 1 ||
      (fill?.opacity ?? 1) !== 1 ||
      (fill?.blendMode ?? "normal") !== "normal" ||
      Object.keys(e).some((key) => !["solidFill", "scale", "disabled"].includes(key))
    );
  }
  return (
    (psd.bitsPerChannel ?? 8) !== 8 ||
    (psd.colorMode ?? 3) !== 3 ||
    (psd.channels ?? 3) > 4 ||
    !!psd.imageResources?.xmpMetadata ||
    !!psd.children?.some(lossy)
  );
}
