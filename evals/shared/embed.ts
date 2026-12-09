// The cloud's ranking for evals: the record's own model on Workers AI, each text sent as a chunk or a question
// (`embedText`) as the jobs consumer and the record send them, and a record indexed with those vectors as the jobs
// consumer indexes it. Needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Doppler dev has both).
import {
  chunkNote,
  EMBED_MODEL,
  embedText,
  listNotes,
  putChunks,
  quantize,
} from "../../packages/base/src/index.ts";
import type { ChunkInput, Sql } from "../../packages/base/src/index.ts";

/** Embeds texts as chunks or as questions, one vector each, in order. */
export type Embed = (as: "document" | "query", texts: ReadonlyArray<string>) => Promise<Array<Array<number>>>;

// Texts per embedding call, as the jobs consumer sends them.
const BATCH = 100;

/** Workers AI over its REST API with the record's model (`EMBED_MODEL`), on the account's own token. */
export const cloud: Embed = async (as, texts) => {
  const account = process.env["CLOUDFLARE_ACCOUNT_ID"];
  const token = process.env["CLOUDFLARE_API_TOKEN"];
  if (!account || !token)
    throw new Error(
      "Hybrid ranking needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Doppler dev has both).",
    );
  const vectors: Array<Array<number>> = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${EMBED_MODEL}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ input: texts.slice(i, i + BATCH).map((text) => embedText(as, text)) }),
      },
    );
    if (!response.ok) throw new Error(`${EMBED_MODEL}: ${response.status} ${await response.text()}`);
    const { result } = (await response.json()) as { result: { data: Array<{ embedding: Array<number> }> } };
    vectors.push(...result.data.map(({ embedding }) => embedding));
  }
  if (vectors.length !== texts.length) throw new Error(`${EMBED_MODEL} returned ${vectors.length} vectors`);
  return vectors;
};

/**
 * Re-indexes every note and file page with its chunks' vectors, of the header and text together, as the jobs
 * consumer embeds.
 */
export async function embedRecord(sql: Sql, embed: Embed, model: string) {
  const notes = listNotes(sql).map((note) => ({ owner: note.id, rev: note.rev, chunks: chunkNote(note) }));
  const pages = Map.groupBy(
    sql.all<ChunkInput & { owner: string; rev: number }>(
      `SELECT noteId AS owner, rev, family, fileSha, page, header, text FROM chunks
       WHERE noteId LIKE 'file:%' ORDER BY id`,
    ),
    (chunk) => chunk.owner,
  );
  const owners = [
    ...notes,
    ...[...pages].map(([owner, chunks]) => ({ owner, rev: chunks[0]?.rev ?? 0, chunks })),
  ];
  const vectors = await embed(
    "document",
    owners.flatMap(({ chunks }) => chunks.map((c) => `${c.header}\n${c.text}`)),
  );
  let at = 0;
  for (const { owner, rev, chunks } of owners)
    putChunks(
      sql,
      owner,
      rev,
      chunks.map(({ family, fileSha, page, header, text }) => ({
        family,
        header,
        text,
        ...(fileSha && { fileSha, page }),
        vector: quantize(vectors[at++] ?? []),
      })),
      model,
    );
}
