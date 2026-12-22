// Compiled into a binary by a case, as `kipi` is: starts the model's runtime on two threads, which waits for both to
// load, then hands it something that is no model. Only a runtime that started can say so.
import { readFileSync } from "node:fs";

import wasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm" with { type: "file" };

import { runtime } from "../src/runtime.ts";

const ort = await runtime(readFileSync(wasm), 2);
const said = await ort.InferenceSession.create(new Uint8Array(64)).then(() => "a session", String);
console.log(JSON.stringify({ threads: ort.env.wasm.numThreads, said }));
process.exit(0);
