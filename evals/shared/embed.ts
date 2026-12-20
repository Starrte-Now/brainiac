import * as Schema from "effect/Schema";

import {
  chunkNote,
  EMBED_MODEL,
  embedText,
  listNotes,
  putChunks,
  quantize,
} from "../../packages/base/src/index.ts";
import type { ChunkInput, Sql } from "../../packages/base/src/index.ts";

export type Embed = (as: "document" | "query", texts: ReadonlyArray<string>) => Promise<Array<Array<number>>>;

const BATCH = 100;
const decodeEmbeddings = Schema.decodeUnknownSync(
  Schema.Struct({
    result: Schema.Struct({
      data: Schema.Array(Schema.Struct({ embedding: Schema.mutable(Schema.Array(Schema.Finite)) })),
    }),
  }),
);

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
    const { result } = decodeEmbeddings(await response.json());
    vectors.push(...result.data.map(({ embedding }) => embedding));
  }
  if (vectors.length !== texts.length) throw new Error(`${EMBED_MODEL} returned ${vectors.length} vectors`);
  return vectors;
};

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
