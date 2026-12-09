// A laptop's own embedding model, so offline search finds notes by meaning too (docs/internals/retrieval.md):
// EmbeddingGemma 300M (open weights, Gemma licence), 4-bit, run by ONNX Runtime's WebAssembly build. WebAssembly
// runs inside the compiled binary, where a native addon can't load the library it links to. The CPU and Bun
// must support WebAssembly SIMD. It is downloaded once, into the CLI's data folder, on first use, from one pinned
// commit, and every file is checked against its SHA-256 before it is used: one that doesn't match is deleted, and
// search stays keyword-only until a download gets it right. Plain Node APIs, so the retrieval eval runs it too.
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

import { embedText } from "@brainiac/base";

/** What a laptop's vectors are stored as: never the cloud's `EMBED_MODEL`, so the two are never compared. */
export const LOCAL_MODEL = "embeddinggemma-300m-q4@5090578";

const COMMIT = "5090578d9565bb06545b4552f76e6bc2c93e4a66";
const HF = `https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/resolve/${COMMIT}`;

export interface ModelFile {
  readonly name: string;
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
}

/** The graph, its weights and the tokenizer, as published at `COMMIT`. */
export const MODEL_FILES: ReadonlyArray<ModelFile> = [
  {
    name: "model_q4.onnx",
    url: `${HF}/onnx/model_q4.onnx`,
    sha256: "ad1dfee81a70f7944b9b9d1cc6e48075b832881cf33fab2f2b248be78f3f0043",
    size: 519_322,
  },
  {
    name: "model_q4.onnx_data",
    url: `${HF}/onnx/model_q4.onnx_data`,
    sha256: "599962c3143b040de2dd05e5975be3e9091dd067cacc6a8f7186e3203bab9e02",
    size: 196_725_760,
  },
  {
    name: "tokenizer.json",
    url: `${HF}/tokenizer.json`,
    sha256: "4dda02faaf32bc91031dc8c88457ac272b00c1016cc679757d1c441b248b9c47",
    size: 20_323_312,
  },
];

/** The model's folder in the CLI's data folder (`configDir`). */
export const modelDir = (config: string) => join(config, "models", "embeddinggemma-300m-q4");

/** Every file is there at its pinned size; its hash is checked when it is opened. */
export const downloaded = (dir: string, files: ReadonlyArray<ModelFile> = MODEL_FILES) =>
  files.every((file) => statSync(join(dir, file.name), { throwIfNoEntry: false })?.size === file.size);

/** A download that brings no bytes for this long is given up, so the next try can start over. */
const STALLED_MS = 60_000;

/** A `.part` file no download has written to for this long is one a process left behind when it stopped. */
const STALE_MS = 60 * 60_000;

/**
 * Downloads each file that isn't there yet into a `.part` file of this process's own, renamed into place only once
 * its size and SHA-256 match the pin. A download cut short, stalled, or bringing other bytes is deleted and rejects,
 * so nothing half written is ever opened, and two downloads at once (two vaults' daemons, or the eval beside one)
 * never write into one file.
 */
export async function download(
  dir: string,
  {
    files = MODEL_FILES,
    fetch = (url, init) => globalThis.fetch(url, init),
  }: {
    files?: ReadonlyArray<ModelFile>;
    fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  } = {},
): Promise<void> {
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    const at = join(dir, name);
    if (name.endsWith(".part") && Date.now() - statSync(at).mtimeMs > STALE_MS) rmSync(at, { force: true });
  }
  for (const file of files) {
    const at = join(dir, file.name);
    if (existsSync(at) && statSync(at).size === file.size) continue;
    const part = `${at}.${process.pid}-${randomUUID()}.part`;
    const stalled = new AbortController();
    let timer = setTimeout(() => stalled.abort(new Error(`${file.url}: no bytes for a minute`)), STALLED_MS);
    let fd: number | undefined = openSync(part, "w");
    try {
      const response = await fetch(file.url, { signal: stalled.signal });
      if (!response.ok || !response.body) throw new Error(`${file.url}: HTTP ${response.status}`);
      const hash = createHash("sha256");
      let size = 0;
      for await (const chunk of response.body) {
        clearTimeout(timer);
        timer = setTimeout(() => stalled.abort(new Error(`${file.url}: no bytes for a minute`)), STALLED_MS);
        size += chunk.byteLength;
        if (size > file.size) throw new Error(`${file.name}: download exceeds the pinned size`);
        hash.update(chunk);
        writeSync(fd, chunk);
      }
      const sha256 = hash.digest("hex");
      if (size !== file.size || sha256 !== file.sha256)
        throw new Error(
          `${file.name}: got ${size} bytes with SHA-256 ${sha256}, not the pinned ${file.sha256}`,
        );
      closeSync(fd);
      fd = undefined;
      renameSync(part, at);
    } catch (error) {
      if (fd !== undefined) closeSync(fd);
      rmSync(part, { force: true });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Embeds texts as `embedText` made them, one vector each, in order. */
export interface Embedder {
  embed(texts: ReadonlyArray<string>): Promise<Array<Array<number>>>;
}

/** A model file is missing, or was deleted because it didn't match its pin: search stays keyword-only. */
export class ModelMissing extends Error {}

/** This runtime can't run the model. Only restarting on a supported runtime can change that. */
export class ModelUnsupported extends Error {}

/** The most tokens EmbeddingGemma reads: longer input is cut, keeping its closing token. */
const MAX_TOKENS = 2_048;

/**
 * The model in `dir`, checked file by file against its pin first: a file that doesn't match is deleted, and so is
 * the attempt (`ModelMissing`). `wasm` is ONNX Runtime's WebAssembly binary (`ort-wasm-simd-threaded.wasm`), run
 * on one thread: its threads can't start inside a compiled binary, and the caller decides which thread blocks.
 */
export async function openModel(
  dir: string,
  wasm: Uint8Array,
  files: ReadonlyArray<ModelFile> = MODEL_FILES,
): Promise<Embedder> {
  const bytes = new Map<string, Uint8Array>();
  for (const file of files) {
    const at = join(dir, file.name);
    if (!existsSync(at)) throw new ModelMissing(`${file.name} isn't downloaded`);
    const data = readFileSync(at);
    if (createHash("sha256").update(data).digest("hex") !== file.sha256) {
      rmSync(at, { force: true });
      throw new ModelMissing(`${file.name} didn't match its pinned SHA-256, so it was deleted`);
    }
    bytes.set(file.name, data);
  }
  const [ort, { Tokenizer }] = await Promise.all([
    import("onnxruntime-web/wasm"),
    import("@huggingface/tokenizers"),
  ]);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = wasm;
  const session = await ort.InferenceSession.create(bytes.get("model_q4.onnx")!, {
    externalData: [{ path: "model_q4.onnx_data", data: bytes.get("model_q4.onnx_data")! }],
  });
  const tokenizer = new Tokenizer(JSON.parse(new TextDecoder().decode(bytes.get("tokenizer.json"))), {});
  bytes.clear();
  return {
    async embed(texts) {
      const vectors: Array<Array<number>> = [];
      for (const text of texts) {
        const ids = tokenizer.encode(text).ids;
        const cut = ids.length <= MAX_TOKENS ? ids : [...ids.slice(0, MAX_TOKENS - 1), ids.at(-1)!];
        const shape = [1, cut.length];
        const out = await session.run({
          input_ids: new ort.Tensor("int64", BigInt64Array.from(cut, BigInt), shape),
          attention_mask: new ort.Tensor("int64", new BigInt64Array(cut.length).fill(1n), shape),
        });
        const embedding = out["sentence_embedding"]?.data;
        if (!(embedding instanceof Float32Array)) throw new Error("the model returned no sentence_embedding");
        vectors.push(Array.from(embedding));
      }
      return vectors;
    },
  };
}

/** What a chunk is embedded as: its header and text, as the cloud's jobs embed it, as a document. */
export const documentOf = (chunk: { readonly header: string; readonly text: string }) =>
  embedText("document", `${chunk.header}\n${chunk.text}`);

/** The name a chunk's vector is kept under: what it was embedded from, so a copy finds it by its text. */
export const keyOf = (document: string) => createHash("sha256").update(document).digest("hex");
