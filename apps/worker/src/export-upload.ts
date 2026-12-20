// An export's archive written to file storage as a multipart upload (base.ts builds it): equal parts but the last,
// as R2 requires, so the record holds at most one part beside what the encryptor hands it.
import { createHash } from "node:crypto";

/** Every part of an export's multipart upload but the last is this size: R2's smallest, to hold the least. */
const EXPORT_PART_BYTES = 5 * 1024 * 1024;

/**
 * Writes `stream` as the multipart upload's parts, each `EXPORT_PART_BYTES` but the last, and completes it: its
 * size and SHA-256, which the site shows so the person can check the download.
 */
export async function uploadParts(
  upload: Pick<R2MultipartUpload, "uploadPart"> & {
    complete(parts: Array<R2UploadedPart>): Promise<unknown>;
  },
  stream: ReadableStream<Uint8Array>,
): Promise<{ readonly bytes: number; readonly sha256: string }> {
  const hash = createHash("sha256");
  const parts: Array<R2UploadedPart> = [];
  let pending: Array<Uint8Array> = [];
  let held = 0;
  let total = 0;
  const send = async (size: number) => {
    const part = new Uint8Array(size);
    let at = 0;
    while (at < size) {
      const head = pending[0];
      if (!head) break;
      const take = Math.min(head.length, size - at);
      part.set(head.subarray(0, take), at);
      at += take;
      if (take === head.length) pending.shift();
      else pending[0] = head.subarray(take);
    }
    parts.push(await upload.uploadPart(parts.length + 1, part));
  };
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
    total += value.length;
    pending.push(value);
    held += value.length;
    while (held >= EXPORT_PART_BYTES) {
      await send(EXPORT_PART_BYTES);
      held -= EXPORT_PART_BYTES;
    }
  }
  if (held > 0 || parts.length === 0) await send(held);
  pending = [];
  await upload.complete(parts);
  return { bytes: total, sha256: hash.digest("hex") };
}
