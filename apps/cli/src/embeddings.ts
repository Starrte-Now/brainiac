// The daemon's background embedding: index.db keeps a vector, made by the laptop's own model (model.ts), for every
// chunk of the record's version of each note this laptop holds, which is what offline answers search (offline.ts).
// A note that changes, by sync or by a save the record took, is embedded again; one that leaves the device takes
// its vectors with it. Which notes the device holds is the daemon's to say (`note`): a sensitive note on a device
// that doesn't keep them is none of them (contract §5), though the sync client has it in memory. The work runs one
// note at a time and off the daemon's thread (the model sits in a worker), so sync never waits on it, and search
// never does either: until the notes a search covers have their vectors, it is keyword-only and says so.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";

import { bunSql } from "@brainiac/base/bun";
import { chunkNote, getNote, migrate, putNote, quantize } from "@brainiac/base";
import type { ChunkInput, Sql } from "@brainiac/base";
import { NoteParseError } from "@brainiac/core";
import type { Remote } from "@brainiac/sync";

import type { Index } from "./index-db.ts";
import { documentOf, keyOf, ModelUnsupported } from "./model.ts";
import type { Embedder } from "./model.ts";

/** After the model fails (no network on a first start, say), the next try waits a minute, then twice as long each time up to an hour. */
const RETRY_MS = { first: 60_000, most: 60 * 60_000 } as const;
const MODEL_CHECK_MS = 60_000;

function afterDelay(run: () => void, delay: number): () => void {
  const timer = setTimeout(run, delay);
  timer.unref?.();
  return () => clearTimeout(timer);
}

export interface BackgroundEmbedder extends Embedder {
  /** Ensures the files are present even when all the notes already have vectors. False when disabled. */
  prepare?(): Promise<boolean>;
}

/**
 * The note's chunks as the record cuts them, read through `sql` in the record's schema (its type and title come
 * from there); undefined when its front-matter doesn't parse, as the record would have none either.
 */
export function chunksOf(sql: Sql, id: string, note: Remote): Array<ChunkInput> | undefined {
  const hash = createHash("sha256").update(note.raw).digest("hex");
  try {
    putNote(sql, { id, path: note.path, raw: note.raw, rev: note.rev, seq: 0, hash, class: note.class });
  } catch (error) {
    if (error instanceof NoteParseError) return undefined;
    throw error;
  }
  return chunkNote(getNote(sql, id)!);
}

export interface Embedding {
  /** Embeds these notes (all of them at the start), and any that change after; returns at once. */
  touch(noteIds: Iterable<string>): void;
  /** Resolves once nothing is waiting to be embedded (for tests and the bench). */
  idle(): Promise<void>;
  stop(): void;
}

/**
 * Keeps `index`'s vectors of `model` in step with `note` (the record's version of a note this device holds, or
 * undefined for one it doesn't) through `embedder`. Vectors of any other model are forgotten first, so a new model
 * re-embeds everything.
 */
export function embedInBackground(options: {
  readonly index: () => Index;
  readonly note: (id: string) => Remote | undefined;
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
  let retry: (() => void) | undefined;
  let check: (() => void) | undefined;
  let unsupported = false;
  let failures = 0;
  let idle: Array<() => void> = [];

  /** Embeds one note's chunks that have no vector yet, and forgets the ones it no longer has. */
  async function one(id: string): Promise<void> {
    const note = options.note(id);
    if (!note) return options.index().dropVectors(id);
    const chunks = chunksOf(sql, id, note);
    sql.all("DELETE FROM notes WHERE id = ?", id);
    const documents = (chunks ?? []).map(documentOf);
    const keys = documents.map(keyOf);
    const have = options.index().embedded(id, model);
    const missing = [...new Set(documents)].filter((document) => !have.has(keyOf(document)));
    const vectors = missing.length > 0 ? await embedder.embed(missing) : [];
    if (vectors.length !== missing.length)
      throw new Error(`the model made ${vectors.length} of ${missing.length} vectors`);
    // The note changed while its vectors were made, or left the device: its next turn is already queued, and a
    // vector for a version that's gone (or a note that left) is never written.
    if (stopped || options.note(id) !== note) return;
    options
      .index()
      .embed(
        id,
        model,
        keys,
        new Map(missing.map((document, i) => [keyOf(document), quantize(vectors[i]!)])),
      );
  }

  function saveFailure(failure?: "unsupported" | "error"): void {
    try {
      options.index().embeddingFailure(failure);
    } catch {} // A broken index can fail to record its own error. The daemon log still has it.
  }

  function failed(error: unknown): void {
    if (stopped) return;
    check?.();
    unsupported ||= error instanceof ModelUnsupported;
    saveFailure(unsupported ? "unsupported" : "error");
    console.error("brainiac: offline search can't embed notes yet:", error);
    if (error instanceof ModelUnsupported || retry !== undefined) return;
    retry = schedule(
      () => {
        retry = undefined;
        // A purge must run even while another note is waiting on model I/O.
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
      if (options.note(id)) continue;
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
        // A note can leave while the daemon is stopped. Sweep its vectors before opening the model.
        for (const id of index.vectorNotes()) if (!options.note(id)) waiting.add(id);
        initialized = true;
      }
      purgeWithdrawn();
      if (unsupported) {
        saveFailure("unsupported");
        return;
      }
      const checkFiles = embedder.prepare !== undefined && (waiting.size > 0 || check !== undefined);
      if (checkFiles && (!(await embedder.prepare?.()) || stopped)) return;
      // A note touched while another is embedded joins the set, and this loop reaches it.
      for (const id of waiting) {
        if (stopped) return;
        waiting.delete(id);
        try {
          await one(id);
        } catch (error) {
          waiting.add(id);
          throw error;
        }
        // A note whose vectors are all there costs no model call; the loop still lets sync in between notes.
        await new Promise((resolve) => void setImmediate(resolve));
      }
      if (!stopped && retry === undefined) {
        saveFailure();
        failures = 0;
        // Keep checking after the last note so a query worker's bad-file deletion is repaired.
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
        if (options.note(id)) waiting.add(id);
        else {
          // A synced delete or loss of access cannot wait behind a download or another note's embedding.
          try {
            options.index().dropVectors(id);
            waiting.delete(id);
          } catch (error) {
            waiting.add(id);
            failed(error);
          }
        }
      }
      // After a failure the next try waits its turn: every sync change mustn't start another download.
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
