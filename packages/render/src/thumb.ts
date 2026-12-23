/** Small pictures of files, made on the device. One picture at a time is decoded, so forty photos don't fill the memory. */

async function shrink(source: ImageBitmap): Promise<Blob> {
  const canvas = new OffscreenCanvas(source.width, source.height);
  canvas.getContext("2d")?.drawImage(source, 0, 0);
  source.close();
  return canvas.convertToBlob({ type: "image/webp", quality: 0.82 });
}

async function photo(blob: Blob, width: number): Promise<Blob> {
  const options = { resizeWidth: width, resizeQuality: "medium" } as const;
  const bitmap = await createImageBitmap(blob, options).catch(async () => {
    // Only Safari reads an iPhone's HEIC itself.
    const { heicTo } = await import("heic-to");
    return createImageBitmap(await heicTo({ blob, type: "image/jpeg", quality: 0.8 }), options);
  });
  return shrink(bitmap);
}

const DRAWN = /^image\/(?:jpeg|png|webp|gif|heic|heif|avif|bmp)$/;
export const canThumb = (mime: string) => DRAWN.test(mime) || mime === "application/pdf";

let last: Promise<unknown> = Promise.resolve();

/** The first page or the photo, `width` pixels wide. Undefined for a file that can't be drawn or can't be read. */
export function thumb(blob: Blob, mime: string, width: number): Promise<Blob | undefined> {
  if (!canThumb(mime)) return Promise.resolve(undefined);
  const next = last.then(async () => {
    if (mime !== "application/pdf") return photo(blob, width);
    const { firstPage } = await import("./pdf.tsx");
    return firstPage(new Uint8Array(await blob.arrayBuffer()), width);
  });
  last = next.catch(() => undefined);
  return next.catch(() => undefined);
}
