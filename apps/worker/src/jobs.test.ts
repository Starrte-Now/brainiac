import { jobRecord } from "../test/job-record.ts";
import type { ChunkInput, Extracted, NoteRow } from "@kipi/base";
import { expect, it } from "vite-plus/test";

import type { JobWork } from "./base.ts";
import { consume } from "./jobs.ts";

const NOTE: NoteRow = {
  id: "01M7AAAAAAAAAAAAAAAAAAAAAA",
  path: "facts/awards/deans-list.md",
  raw: "---\ntype: Award\ntitle: Dean's list\n---\nAwarded for the 2024 spring term.\n",
  fm: "{}",
  rev: 1,
  hash: "h",
  seq: 1,
  class: "normal",
  deletedAt: null,
  deletedFile: null,
  type: "Award",
  title: "Dean's list",
  kind: null,
  status: null,
  date: null,
  deadline: null,
  expires: null,
};
const PDF = {
  kind: "file",
  sha256: "ab".repeat(32),
  mime: "application/pdf",
  fileKind: null,
  bytes: new TextEncoder().encode("%PDF-1.7\n"),
  embed: true,
  consent: true,
} as const satisfies JobWork;
const file = (bytes: Uint8Array, consent = true): JobWork => ({ ...PDF, bytes, consent });
const WORK: Record<string, JobWork> = { note: { kind: "index", note: NOTE }, pdf: PDF };

it("without Workers AI, installs a note's chunks without vectors and leaves a PDF unread", async () => {
  const installed: Array<unknown> = [];
  const record = {
    ...jobRecord,
    jobInput: async (jobId: string) => WORK[jobId] ?? null,
    installIndex: async (jobId: string, chunks: ReadonlyArray<ChunkInput>) => {
      installed.push([jobId, chunks.length > 0, chunks.some((chunk) => chunk.vector)]);
      return "installed" as const;
    },
    installFile: async (jobId: string, extracted: Extracted, vectors: ReadonlyArray<Uint8Array>) => {
      installed.push([jobId, extracted, vectors]);
      return "installed" as const;
    },
  };
  const acked: Array<string> = [];
  const batch = {
    messages: Object.keys(WORK).map((jobId) => ({
      body: { base: "ada", jobId },
      ack: () => void acked.push(jobId),
      retry: () => void acked.push(`retry ${jobId}`),
    })),
  };
  const env = {
    BASE: { idFromString: (id: string) => id, get: () => record },
    OCR: { read: async () => undefined },
    STAGE: "standalone",
  };
  await expect(consume(batch, { ...env, STAGE: "pr-1" })).rejects.toThrow(/Workers AI/);
  expect(acked).toEqual([]);
  await consume(batch, env);
  expect(acked.toSorted()).toEqual(["note", "pdf"]);
  expect(installed).toContainEqual(["note", true, false]);
  expect(installed).toContainEqual(["pdf", { text: undefined, pages: undefined, pageImages: false }, []]);
});

const pdfOf = (content: string, picture: boolean) =>
  new TextEncoder().encode(
    [
      "%PDF-1.7",
      "1 0 obj\n<< /Type /Page /Contents 2 0 R /Resources << /Font << /F1 3 0 R >> >> >>\nendobj",
      `2 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj`,
      "3 0 obj\n<< /Type /Font /Subtype /Type1 >>\nendobj",
      ...(picture
        ? [
            "4 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /Filter /DCTDecode /Length 2 >>\nstream\nAB\nendstream\nendobj",
          ]
        : []),
      "%%EOF\n",
    ].join("\n"),
  );

it("gives a CV's printed text its pages beside its headshot, and invisible text none, and embeds each page as a document", async () => {
  const flateScan = new TextEncoder().encode(
    [
      "%PDF-1.7",
      "1 0 obj\n<< /Type /Page /Contents 2 0 R >>\nendobj",
      "2 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj",
      "3 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /Filter /FlateDecode /Length 2 >>\nstream\nAB\nendstream\nendobj",
      "%%EOF\n",
    ].join("\n"),
  );
  const files: Record<string, JobWork> = {
    cv: file(pdfOf("BT /F1 12 Tf (Hobbies: chess) Tj ET", true)),
    hidden: file(pdfOf("BT 3 Tr /F1 12 Tf (Hobbies: chess) Tj ET", false)),
    waiting: file(pdfOf("BT /F1 12 Tf (Hobbies: chess) Tj ET", true), false),
    flate: file(flateScan),
    corrupt: file(new TextEncoder().encode("%PDF-1.7\ncorrupt\n")),
  };
  const installed = new Map<string, Extracted>();
  const embedded: Array<string> = [];
  const record = {
    ...jobRecord,
    jobInput: async (jobId: string) => files[jobId] ?? null,
    installFile: async (jobId: string, extracted: Extracted) => {
      installed.set(jobId, extracted);
      return "installed" as const;
    },
  };
  const batch = {
    messages: Object.keys(files).map((jobId) => ({
      body: { base: "ada", jobId },
      ack: () => {},
      retry: () => {},
    })),
  };
  const AI = {
    toMarkdown: async (doc: MarkdownDocument) => {
      const text = await doc.blob.text();
      const metadata = { id: "1", name: doc.name, mimeType: "application/pdf" };
      if (text.includes("corrupt")) return { ...metadata, format: "error" as const, error: "corrupt" };
      return {
        ...metadata,
        tokens: 1,
        format: "markdown" as const,
        data: text.includes("/Font")
          ? "# f.pdf\n## Contents\n### Page 1\nHobbies: chess\n"
          : "# f.pdf\n## Contents\n### Page 1\n\n",
      };
    },
    run: async (_model: string, inputs: { input: Array<string> }) => {
      embedded.push(...inputs.input);
      return { data: inputs.input.map(() => ({ embedding: [1, 0, 0] })) };
    },
  };
  const env = {
    BASE: { idFromString: (id: string) => id, get: () => record },
    OCR: { read: async () => undefined },
    AI,
  };
  await consume(batch, env);
  expect(installed.get("cv")).toMatchObject({ more: true, pageImages: true, pages: ["Hobbies: chess\n"] });
  expect(installed.get("hidden")).toMatchObject({ pageImages: false });
  expect(installed.get("hidden")?.pages).toBeUndefined();
  expect(installed.get("waiting")).toMatchObject({
    more: true,
    pageImages: true,
    pages: ["Hobbies: chess\n"],
  });
  expect(installed.get("flate")).toMatchObject({ more: true, pageImages: false, pages: ["\n"] });
  expect(installed.get("corrupt")).toEqual({ text: undefined, pages: undefined, pageImages: false });
  expect(embedded).toEqual(["title: none | text: [document · page 1]\nHobbies: chess"]);
});

it("runs a batch's jobs two at a time, so no more than two files' bytes are held at once", async () => {
  let running = 0;
  let most = 0;
  const record = {
    ...jobRecord,
    jobInput: async () => {
      most = Math.max(most, ++running);
      for (let turn = 0; turn < 3; turn++) await Promise.resolve();
      running--;
      return null;
    },
  };
  const batch = {
    messages: Array.from({ length: 10 }, (_, i) => ({
      body: { base: "ada", jobId: `j${i}` },
      ack: () => {},
      retry: () => {},
    })),
  };
  const env = {
    BASE: { idFromString: (id: string) => id, get: () => record },
    OCR: { read: async () => undefined },
    STAGE: "standalone",
  };
  await consume(batch, env);
  expect(most).toBe(2);
});

it("runs a batch's quick jobs before its files, and still runs one sent without a kind", async () => {
  const ran: Array<string> = [];
  const record = {
    ...jobRecord,
    jobInput: async (jobId: string) => {
      ran.push(jobId);
      return null;
    },
  };
  const messages = (
    [
      ["scan 1", "file"],
      ["scan 2", "file"],
      ["scan 3", "file"],
      ["note", "index"],
      ["older", undefined],
    ] as const
  ).map(([jobId, kind]) => ({
    body: { base: "ada", jobId, ...(kind && { kind }) },
    ack: () => {},
    retry: () => {},
  }));
  await consume(
    { messages },
    {
      BASE: { idFromString: (id: string) => id, get: () => record },
      OCR: { read: async () => undefined },
      STAGE: "standalone",
    },
  );
  expect(ran).toEqual(["note", "older", "scan 1", "scan 2", "scan 3"]);
});
