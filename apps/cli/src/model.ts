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

import { embedText } from "@kipi/base";
import { must } from "@kipi/core";
import { type } from "arktype";

export const LOCAL_MODEL = "embeddinggemma-300m-q4@5090578";

const COMMIT = "5090578d9565bb06545b4552f76e6bc2c93e4a66";
const HF = `https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/resolve/${COMMIT}`;

export interface ModelFile {
  readonly name: string;
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
}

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

export const modelDir = (config: string) => join(config, "models", "embeddinggemma-300m-q4");

export const downloaded = (dir: string, files: ReadonlyArray<ModelFile> = MODEL_FILES) =>
  files.every((file) => statSync(join(dir, file.name), { throwIfNoEntry: false })?.size === file.size);

const STALLED_MS = 60_000;

const STALE_MS = 60 * 60_000;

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
        if (!(chunk instanceof Uint8Array)) throw new Error("expected binary data");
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

export interface Embedder {
  embed(texts: ReadonlyArray<string>): Promise<Array<Array<number>>>;
}

export class ModelMissing extends Error {}

export class ModelUnsupported extends Error {}

const MAX_TOKENS = 2_048;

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
  const session = await ort.InferenceSession.create(must(bytes.get("model_q4.onnx"), "model_q4.onnx"), {
    externalData: [
      { path: "model_q4.onnx_data", data: must(bytes.get("model_q4.onnx_data"), "model_q4.onnx_data") },
    ],
  });
  const tokenizer = new Tokenizer(
    type("object").assert(
      JSON.parse(new TextDecoder().decode(must(bytes.get("tokenizer.json"), "tokenizer.json"))),
    ),
    {},
  );
  bytes.clear();
  return {
    async embed(texts) {
      const vectors: Array<Array<number>> = [];
      for (const text of texts) {
        const ids = tokenizer.encode(text).ids;
        const cut = ids.length <= MAX_TOKENS ? ids : [...ids.slice(0, MAX_TOKENS - 1), ...ids.slice(-1)];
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

export const documentOf = (chunk: { readonly header: string; readonly text: string }) =>
  embedText("document", `${chunk.header}\n${chunk.text}`);

export const keyOf = (document: string) => createHash("sha256").update(document).digest("hex");
