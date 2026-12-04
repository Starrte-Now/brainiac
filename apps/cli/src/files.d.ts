// Bun's `with { type: "file" }` import of a file gives its path, inside the compiled binary or on disk (wasm.ts).
declare module "onnxruntime-web/ort-wasm-simd-threaded.wasm" {
  const path: string;
  export default path;
}
