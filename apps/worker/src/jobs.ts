import {
  chunkFile,
  chunkNote,
  EMBED_MODEL,
  embedText,
  inRows,
  isImage,
  isPdf,
  needsReading,
  pdfHidesText,
  pdfJpegs,
  pdfTextUnseen,
  quantize,
  mediaType,
  readText,
  SLOW,
  splitPages,
  WORD,
} from "@kipi/base";
import type { ChunkInput, Extracted, OcrReading } from "@kipi/base";

import { scan } from "@kipi/core";

import type { Base, JobMessage, JobWork } from "./base.ts";
import { lookupDoi } from "./connectors/doi.ts";
import type { Web } from "./connectors/doi.ts";
import { readLink } from "./connectors/links.ts";
import { readProfile } from "./connectors/profiles.ts";
import type { Env } from "./env.ts";
import type { Tell } from "./companies.ts";
import type { Remind } from "./reminders.ts";

export interface Ocr {
  read(image: Uint8Array): Promise<OcrReading | undefined>;
}

/** Lays out a PDF's pages with each row on its own line. Undefined for a file it can't read. */
export interface Reader {
  pages(pdf: Uint8Array): Promise<ReadonlyArray<string> | undefined>;
}

export interface Models {
  toMarkdown(file: MarkdownDocument, options?: ConversionRequestOptions): Promise<ConversionResponse>;
  run(
    model: typeof EMBED_MODEL,
    inputs: { input: Array<string> },
  ): Promise<{ readonly data?: ReadonlyArray<{ readonly embedding: Array<number> }> }>;
}

type JobRecord = {
  [
    K in
      | "jobInput"
      | "installIndex"
      | "installFile"
      | "installProfile"
      | "installLookup"
      | "installLink"
      | "installReminders"
      | "returnReminders"
      | "projectTold"
  ]: (...args: Parameters<Base[K]>) => Promise<Awaited<ReturnType<Base[K]>>>;
};
type JobDelivery = Pick<Message<JobMessage>, "body" | "ack" | "retry">;

export async function consume<Id>(
  batch: { readonly messages: ReadonlyArray<JobDelivery> },
  env: Pick<Env, "TREG_TOKEN" | "BROWSER"> & {
    BASE: { idFromString(id: string): Id; get(id: Id): JobRecord };
  } & Partial<Pick<Env, "STAGE">> & { readonly AI?: Models; readonly OCR: Ocr; readonly READER?: Reader },
  web: Web = fetch,
  remind: Remind = async () => {},
  tell?: Tell,
): Promise<void> {
  if (!env.AI && env.STAGE !== "standalone") throw new Error("Workers AI isn't bound on this stage.");
  // Slow jobs run two at a time, so no more than two files' bytes (up to 25 MB each) and their PDF checks are held at
  // once: ten would pass the Worker's 128 MB. Their OCR calls go one at a time: each holds an image's bytes in the OCR
  // Worker's memory while it waits its turn. Quick ones run all at once. Each is mostly waiting, and the next batch
  // comes only when this one is done: two at a time, a hundred new notes kept the last out of search for half a minute.
  const ocr = oneAtATime(env.OCR);
  const { quick = [], slow = [] } = Object.groupBy(batch.messages, ({ body: { kind } }) =>
    kind && !SLOW[kind] ? "quick" : "slow",
  );
  const run = async (message: JobDelivery) => {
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
        try {
          await remind(message.body.base, work.reminder);
        } catch (error) {
          await base.returnReminders(work.reminder.covered);
          throw error;
        }
        await base.installReminders(message.body.jobId, work.reminder.covered);
      } else if (work?.kind === "project") {
        if (!tell) throw new Error("Nobody here tells a company's members of a project.");
        await tell(message.body.base, work.told);
        await base.projectTold(message.body.jobId);
      } else if (work?.kind === "file") {
        const extracted: Extracted = await extract(env.AI, ocr, env.READER, work);
        const unread = isPdf(work.mime) && extracted.pages?.some(needsReading);
        const found =
          (extracted.text !== undefined && scan(extracted.text).length > 0) ||
          (extracted.ocr ?? []).some((image) => scan(image.text, "ocr").length > 0);
        const readable = unread || found ? undefined : extracted.pages;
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
  await Promise.all([
    ...quick.map(run),
    ...Array.from({ length: SLOW_AT_ONCE }, async () => {
      for (let message = slow.shift(); message; message = slow.shift()) await run(message);
    }),
  ]);
}

const SLOW_AT_ONCE = 2;

type ImageOnly = Pick<Extracted, "ocr"> & { text: undefined; pages: undefined; pageImages?: never };
type UnreadablePdf = Pick<Extracted, "ocr"> & { text: undefined; pages: undefined; pageImages: boolean };
type TextLayer = Extracted & { text: string };
type Extraction = ImageOnly | UnreadablePdf | TextLayer;
type FileInput = Extract<JobWork, { kind: "file" }>;

async function readImage(ocr: Ocr, image: Uint8Array): Promise<ImageOnly> {
  const reading = await ocr.read(image);
  return { text: undefined, pages: undefined, ...(reading && { ocr: [reading] }) };
}

async function extract(
  ai: Models | undefined,
  ocr: Ocr,
  reader: Reader | undefined,
  file: FileInput,
): Promise<Extraction> {
  if (isImage(file.mime)) return readImage(ocr, file.bytes);
  if (isPdf(file.mime)) return readPdf(ai, ocr, reader, file);
  if (mediaType(file.mime) === WORD) return readDocument(ocr, file);
  const text = readText(file.bytes, file.mime);
  return text === undefined ? { text: undefined, pages: undefined } : { text, pages: [text] };
}

async function readDocument(ocr: Ocr, file: FileInput): Promise<ImageOnly | TextLayer> {
  const { readWord } = await import("@kipi/base/word");
  const word = readWord(file.bytes);
  if (!word) return { text: undefined, pages: undefined };
  const { pages, all, more } = word;
  const readings = await readAll(ocr, word.pictures);
  return {
    text: [...pages, all].join("\n"),
    pages,
    ...(more && { more }),
    ...(readings.length > 0 && { ocr: readings }),
  };
}

async function readAll(ocr: Ocr, images: ReadonlyArray<Uint8Array>): Promise<Array<OcrReading>> {
  const readings: Array<OcrReading> = [];
  for (const image of images) {
    const reading = await ocr.read(image);
    if (reading) readings.push(reading);
  }
  return readings;
}

async function readPdf(
  ai: Models | undefined,
  ocr: Ocr,
  reader: Reader | undefined,
  file: FileInput,
): Promise<UnreadablePdf | TextLayer> {
  const jpegs = pdfJpegs(file.bytes);
  if (!ai) return { text: undefined, pages: undefined, pageImages: jpegs.length > 0 };
  const result = await ai.toMarkdown(
    { name: `${file.sha256.slice(0, 16)}.pdf`, blob: new Blob([file.bytes], { type: "application/pdf" }) },
    // Metadata (title, keywords) comes before `## Contents`: the checks read it, search never holds it.
    { conversionOptions: { pdf: { metadata: true } } },
  );
  const readings = await readAll(ocr, jpegs);
  if (result.format === "error")
    return {
      text: undefined,
      pages: undefined,
      pageImages: jpegs.length > 0,
      ...(readings.length > 0 && { ocr: readings }),
    };
  const more = pdfHidesText(file.bytes);
  const pages = pdfTextUnseen(file.bytes) ? undefined : splitPages(result.data);
  // Without it the file still reads, only with its rows broken up, so it never holds a file back.
  const rows =
    pages &&
    (await reader?.pages(file.bytes).catch((error: unknown) => {
      console.error("pdf reader failed", file.sha256.slice(0, 16), error);
      return undefined;
    }));
  const laidOut = pages && inRows(pages, rows);
  return {
    // The checks read both: what an agent is shown, and all that was found.
    text: laidOut ? [result.data, ...laidOut].join("\n") : result.data,
    pages: laidOut ?? pages,
    pageImages: jpegs.length > 0,
    ...(more && { more }),
    ...(readings.length > 0 && { ocr: readings }),
  };
}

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
