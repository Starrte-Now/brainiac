import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";

import { bunSql } from "@kipi/base/bun";
import { chunkNote, fileOwner, getNote, laptopChunks, migrate, putNote, quantize } from "@kipi/base";
import type { ChunkInput, LaptopPage, ReadFile, Sql } from "@kipi/base";
import { must, NoteParseError } from "@kipi/core";
import type { Remote } from "@kipi/sync";

import type { Index } from "./index-db.ts";
import { documentOf, keyOf, ModelUnsupported } from "./model.ts";
import type { Embedder } from "./model.ts";

const RETRY_MS = { first: 60_000, most: 60 * 60_000 } as const;
const MODEL_CHECK_MS = 60_000;
const FILE = fileOwner("");
/** Pages embedded at once: a page takes seconds, and a stop or a changed note waits for no more than these. */
const PAGES_AT_ONCE = 4;

function afterDelay(run: () => void, delay: number): () => void {
  const timer = setTimeout(run, delay);
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- older timers lack unref
  timer.unref?.();
  return () => clearTimeout(timer);
}

export interface BackgroundEmbedder extends Embedder {
  prepare?(): Promise<boolean>;
}

export function chunksOf(sql: Sql, id: string, note: Remote): Array<ChunkInput> | undefined {
  const hash = createHash("sha256").update(note.raw).digest("hex");
  try {
    putNote(sql, { id, path: note.path, raw: note.raw, rev: note.rev, seq: 0, hash, class: note.class });
  } catch (error) {
    if (error instanceof NoteParseError) return undefined;
    throw error;
  }
  return chunkNote(must(getNote(sql, id), id));
}

export interface Embedding {
  touch(noteIds: Iterable<string>): void;
  idle(): Promise<void>;
  stop(): void;
}

export function embedInBackground(options: {
  readonly index: () => Index;
  readonly note: (id: string) => Remote | undefined;
  /** A file in the copy, by its id, and its pages. */
  readonly file?: (id: string) => ReadFile | undefined;
  readonly pages?: (id: string) => ReadonlyArray<LaptopPage>;
  readonly embedder: BackgroundEmbedder;
  readonly model: string;
  readonly schedule?: typeof afterDelay;
}): Embedding {
  const { embedder, model, schedule = afterDelay } = options;
  const scratch = new Database(":memory:", { strict: true });
  const sql = bunSql(scratch);
  migrate(sql);
  const waiting = new Set<string>();
  let initialized = false;
  let running = false;
  let stopped = false;
  const isStopped = () => stopped;
  let retry: (() => void) | undefined;
  let check: (() => void) | undefined;
  let unsupported = false;
  let failures = 0;
  let idle: Array<() => void> = [];

  const fileAt = (owner: string) =>
    owner.startsWith(FILE) ? options.file?.(owner.slice(FILE.length)) : undefined;
  /** What an owner's text is from now: it changes when the text may have, and there is none once the owner is gone. */
  const sourceOf = (owner: string): Remote | string | undefined => {
    const file = fileAt(owner);
    return file ? `${file.text.reading} ${file.text.kind ?? ""}` : options.note(owner);
  };
  function chunksAt(owner: string): ReadonlyArray<ChunkInput> {
    const file = fileAt(owner);
    if (file) return laptopChunks(file, options.pages?.(file.id) ?? []);
    const note = options.note(owner);
    const chunks = note && chunksOf(sql, owner, note);
    sql.all("DELETE FROM notes WHERE id = ?", owner);
    return chunks ?? [];
  }

  /** Notes before documents, whose pages can wait: search has their words meanwhile. */
  const next = () => [...waiting].find((id) => !id.startsWith(FILE)) ?? [...waiting][0];

  /** Embeds what an owner lacks, or some pages of a document. Answers whether that leaves more. */
  async function one(id: string): Promise<boolean> {
    const source = sourceOf(id);
    if (source === undefined) {
      options.index().dropVectors(id);
      return false;
    }
    const chunks = chunksAt(id);
    const documents = chunks.map(documentOf);
    const keys = documents.map(keyOf);
    const have = options.index().embedded(id, model);
    const lacking = [...new Set(documents)].filter((document) => !have.has(keyOf(document)));
    const missing = id.startsWith(FILE) ? lacking.slice(0, PAGES_AT_ONCE) : lacking;
    const vectors = missing.length > 0 ? await embedder.embed(missing) : [];
    if (vectors.length !== missing.length)
      throw new Error(`the model made ${vectors.length} of ${missing.length} vectors`);
    if (stopped || sourceOf(id) !== source) return false;
    options
      .index()
      .embed(
        id,
        model,
        keys,
        new Map(
          missing.map((document, i) => [keyOf(document), quantize(must(vectors[i], "embedding vector"))]),
        ),
      );
    return missing.length < lacking.length;
  }

  function saveFailure(failure?: "unsupported" | "error"): void {
    try {
      options.index().embeddingFailure(failure);
    } catch (error) {
      console.error("kipi: couldn't save the offline model status:", error);
    }
  }

  function failed(error: unknown): void {
    if (stopped) return;
    check?.();
    unsupported ||= error instanceof ModelUnsupported;
    saveFailure(unsupported ? "unsupported" : "error");
    console.error("kipi: offline search can't embed notes yet:", error);
    if (error instanceof ModelUnsupported || retry !== undefined) return;
    retry = schedule(
      () => {
        retry = undefined;
        try {
          purgeWithdrawn();
        } catch (purgeError) {
          failed(purgeError);
          return;
        }
        void run();
      },
      Math.min(RETRY_MS.first * 2 ** failures++, RETRY_MS.most),
    );
  }

  function purgeWithdrawn(): void {
    for (const id of waiting) {
      if (sourceOf(id) !== undefined) continue;
      options.index().dropVectors(id);
      waiting.delete(id);
    }
  }

  async function run(): Promise<void> {
    if (running || stopped) return;
    running = true;
    check?.();
    try {
      if (!initialized) {
        const index = options.index();
        index.forgetVectors(model);
        for (const id of index.vectorNotes()) if (sourceOf(id) === undefined) waiting.add(id);
        initialized = true;
      }
      purgeWithdrawn();
      if (unsupported) {
        saveFailure("unsupported");
        return;
      }
      const checkFiles = embedder.prepare !== undefined && (waiting.size > 0 || check !== undefined);
      if (checkFiles && (!(await embedder.prepare?.()) || isStopped())) return;
      for (let id = next(); id !== undefined; id = next()) {
        if (isStopped()) return;
        waiting.delete(id);
        try {
          if (await one(id)) waiting.add(id);
        } catch (error) {
          waiting.add(id);
          throw error;
        }
        await new Promise((resolve) => void setImmediate(resolve));
      }
      if (!isStopped() && retry === undefined) {
        saveFailure();
        failures = 0;
        if (checkFiles) {
          check = schedule(() => void run(), MODEL_CHECK_MS);
        }
      }
    } catch (error) {
      failed(error);
    } finally {
      running = false;
      if (waiting.size === 0 || unsupported) {
        for (const resolve of idle) resolve();
        idle = [];
      }
    }
  }

  return {
    touch(noteIds) {
      for (const id of noteIds) {
        if (sourceOf(id) !== undefined) waiting.add(id);
        else {
          try {
            options.index().dropVectors(id);
            waiting.delete(id);
          } catch (error) {
            waiting.add(id);
            failed(error);
          }
        }
      }
      if ((!initialized || waiting.size > 0) && retry === undefined) void run();
    },
    idle: () =>
      unsupported || (waiting.size === 0 && !running)
        ? Promise.resolve()
        : new Promise<void>((resolve) => void idle.push(resolve)),
    stop() {
      stopped = true;
      retry?.();
      check?.();
      scratch.close();
      for (const resolve of idle) resolve();
      idle = [];
    },
  };
}
