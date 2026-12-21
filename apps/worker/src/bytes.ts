import buffer from "node:buffer";

const node: { readonly Buffer: BufferConstructor } = buffer;
export const Buffer = node.Buffer;
