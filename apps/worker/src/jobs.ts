import {
  chunkFile,
  chunkNote,
  EMBED_MODEL,
  embedText,
  extracts,
  isImage,
  needsReading,
  pdfHidesText,
  pdfJpegs,
  pdfTextUnseen,
  quantize,
  mediaType,
  readText,
  splitPages,
} from "@brainiac/base";
import type { ChunkInput, Extracted, OcrReading } from "@brainiac/base";

import { scan } from "@brainiac/core";

import type { JobMessage, JobWork } from "./base.ts";
import { lookupDoi } from "./connectors/doi.ts";
import type { Web } from "./connectors/doi.ts";
import { readLink } from "./connectors/links.ts";
import { readProfile } from "./connectors/profiles.ts";
import type { Env } from "./env.ts";
import type { Remind } from "./reminders.ts";

/** The OCR Worker (apps/ocr): what it read in an image, for the checks and the MRZ parse only. */
export interface Ocr {
  read(image: Uint8Array): Promise<OcrReading | undefined>;
}

/** The part of Workers AI ingest uses: document-to-text and embeddings, no generation. */
export interface Models {
  toMarkdown(file: MarkdownDocument, options?: ConversionRequestOptions): Promise<ConversionResponse>;
  run(
    model: typeof EMBED_MODEL,
    inputs: { input: Array<string> },
  ): Promise<{ readonly data?: ReadonlyArray<{ readonly embedding: Array<number> }> }>;
}

/**
 * The jobs queue's consumer: does each job's work outside the record, then hands the result back, which the
 * record installs only if the note or file is still at the job's revision. A failure retries the message; the
 * record's lease also re-sends anything never acknowledged.
 */
export async function consume(
  batch: MessageBatch<JobMessage>,
  env: Pick<Env, "BASE" | "TREG_TOKEN" | "BROWSER"> &
    Partial<Pick<Env, "STAGE">> & { readonly AI?: Models; readonly OCR: Ocr },
  /** The outside world, for lookups: a test answers in its place. */
  web: Web = fetch,
  /** Sends a record's expiry reminder email; a stage that sends no email sends nothing, and counts them sent. */
  remind: Remind = async () => {},
): Promise<void> {
  // Only the standalone dev server runs without Workers AI. A deployed stage missing it fails the batch, which
  // retries, rather than indexing without vectors and leaving PDFs unread for good.
  if (!env.AI && env.STAGE !== "standalone") throw new Error("Workers AI isn't bound on this stage.");
  // A batch's jobs run two at a time, so a re-index backlog doesn't hold a fresh upload behind it one at a time, and
  // no more than two files' bytes (up to 25 MB each) and their PDF checks are held at once: ten would pass the
  // Worker's 128 MB. Its OCR calls go one at a time: each holds an image's bytes in the OCR Worker's memory while it
  // waits its turn.
  const ocr = oneAtATime(env.OCR);
  const waiting = [...batch.messages];
  const run = async (message: (typeof waiting)[number]) => {
    try {
      const base = env.BASE.get(env.BASE.idFromString(message.body.base));
      const work = await base.jobInput(message.body.jobId);
      if (work?.kind === "index") {
        const chunks = chunkNote(work.note);
        const vectors = await embed(env.AI, chunks);
        await base.installIndex(
          message.body.jobId,
          chunks.map((chunk, i) => {
            const vector = vectors[i];
            return vector ? { ...chunk, vector } : chunk;
          }),
        );
      } else if (work?.kind === "doi") {
        await base.installLookup(message.body.jobId, await lookupDoi(work.doi, web));
      } else if (work?.kind === "drift") {
        await base.installProfile(message.body.jobId, await readProfile(work.work, env.TREG_TOKEN, web));
      } else if (work?.kind === "link") {
        const { BROWSER } = env;
        const print = BROWSER && ((url: string) => BROWSER.quickAction("pdf", { url }));
        const read = await readLink(work.work, { token: env.TREG_TOKEN, print }, web);
        await base.installLink(message.body.jobId, read.seen, read.pdf);
      } else if (work?.kind === "remind") {
        await remind(message.body.base, work.reminder);
        await base.installReminders(message.body.jobId, work.reminder.covered);
      } else if (work?.kind === "file") {
        const extracted = await extract(env.AI, ocr, work);
        // Only pages that can be indexed are embedded: none, while a page needs reading.
        // A page that needs reading, or text the checks will find something in, keeps the file from clearing.
        const unread = extracts(work.mime) && extracted.pages?.some(needsReading);
        const found =
          (extracted.text !== undefined && scan(extracted.text).length > 0) ||
          (extracted.ocr ?? []).some((image) => scan(image.text, "ocr").length > 0);
        const readable = unread || found ? undefined : extracted.pages;
        // A file that shows more than its text is searched only with consent; without it, nothing to embed yet.
        const searched = !extracted.more || work.consent;
        const pages =
          work.embed && readable && searched ? chunkFile({ ...work, kind: work.fileKind }, readable) : [];
        await base.installFile(message.body.jobId, extracted, await embed(env.AI, pages));
      }
      message.ack();
    } catch (error) {
      console.error("job failed", message.body.jobId, error);
      message.retry();
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(JOBS_AT_ONCE, waiting.length) }, async () => {
      for (let message = waiting.shift(); message; message = waiting.shift()) await run(message);
    }),
  );
}

/** How many of a batch's jobs run at once (see `consume`). */
const JOBS_AT_ONCE = 2;

/**
 * All of a file's text and its pages: a PDF's text layer through `toMarkdown`, plain text as it is. OCR reads a
 * photo and a PDF's JPEGs for the checks and the MRZ parse only (`ocr`): a photo gets no pages, so it stays unread.
 * A PDF that shows more than its text layer (`pdfHidesText`: a picture, a form) is never all read whatever OCR
 * found in it, so it says so (`more`), and its pages are only its text; one whose text layer isn't what its pages
 * print (`pdfTextUnseen`: a scan with its software's reading under it, or invisible text) gets none. Anything else is
 * unread.
 */
async function extract(
  ai: Models | undefined,
  ocr: Ocr,
  file: Extract<JobWork, { kind: "file" }>,
): Promise<Extracted> {
  if (isImage(file.mime)) {
    const reading = await ocr.read(file.bytes);
    return { text: undefined, pages: undefined, ...(reading && { ocr: [reading] }) };
  }
  if (mediaType(file.mime) !== "application/pdf") {
    const text = readText(file.bytes, file.mime);
    return { text, pages: text === undefined ? undefined : [text] };
  }
  const jpegs = pdfJpegs(file.bytes);
  // Without Workers AI nothing reads a PDF's text layer, so it stays unread, as one it can't convert does.
  if (!ai) return { text: undefined, pages: undefined, pageImages: jpegs.length > 0 };
  const result = await ai.toMarkdown(
    // Named by its id, never the person's filename.
    { name: `${file.sha256.slice(0, 16)}.pdf`, blob: new Blob([file.bytes], { type: "application/pdf" }) },
    // Metadata (title, keywords) comes before `## Contents`: the checks read it, search never holds it.
    { conversionOptions: { pdf: { metadata: true } } },
  );
  // Its JPEGs (a scan's pages, a photo of a passport) are read one at a time even if `toMarkdown` fails,
  // so a scan that fails text conversion still has its images checked for secrets and passport MRZs.
  const readings: Array<OcrReading> = [];
  for (const jpeg of jpegs) {
    const reading = await ocr.read(jpeg);
    if (reading) readings.push(reading);
  }
  // A PDF it can't convert (encrypted, corrupt) stays unread for good, which the person sees; a failed call throws.
  if (result.format === "error")
    return {
      text: undefined,
      pages: undefined,
      pageImages: jpegs.length > 0,
      ...(readings.length > 0 && { ocr: readings }),
    };
  // A PDF that may show more than its text layer: all of the text is checked, and the file is never all read. One
  // whose text layer isn't what its pages show gets no pages, picture or not.
  const more = pdfHidesText(file.bytes);
  return {
    text: result.data,
    pages: pdfTextUnseen(file.bytes) ? undefined : splitPages(result.data),
    pageImages: jpegs.length > 0,
    ...(more && { more }),
    ...(readings.length > 0 && { ocr: readings }),
  };
}

/** `ocr`, its calls made one after another. */
function oneAtATime(ocr: Ocr): Ocr {
  let turn: Promise<unknown> = Promise.resolve();
  return {
    read(image) {
      const reading = turn.then(() => ocr.read(image));
      turn = reading.catch(() => undefined);
      return reading;
    },
  };
}

// Texts per embedding call: each has its own 8,192-token window.
const BATCH = 100;

/**
 * One int8 vector per chunk, in order: the header and text together, as search will match them. None without
 * Workers AI: the chunks install without vectors, and search over them is keyword only.
 */
async function embed(
  ai: Models | undefined,
  chunks: ReadonlyArray<Pick<ChunkInput, "header" | "text">>,
): Promise<Array<Uint8Array>> {
  const vectors: Array<Uint8Array> = [];
  if (!ai) return vectors;
  for (let i = 0; i < chunks.length; i += BATCH) {
    const input = chunks
      .slice(i, i + BATCH)
      .map((chunk) => embedText("document", `${chunk.header}\n${chunk.text}`));
    const { data } = await ai.run(EMBED_MODEL, { input });
    if (data?.length !== input.length) throw new Error(`${EMBED_MODEL} returned ${data?.length} vectors`);
    vectors.push(...data.map(({ embedding }) => quantize(embedding)));
  }
  return vectors;
}
