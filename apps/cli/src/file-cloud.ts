import type { LaptopFile, LaptopPage } from "@kipi/base";
import { type } from "arktype";

import { mustBeEncrypted } from "./link.ts";

export interface Listed {
  readonly files: ReadonlyArray<LaptopFile>;
  /** Why this connection can't add files, when it can't. */
  readonly refused?: string;
}

export interface FileCloud {
  list(signal: AbortSignal): Promise<Listed>;
  /** `undefined` once the record no longer gives this laptop the file. */
  open(id: string, signal: AbortSignal): Promise<{ bytes: Uint8Array; sha256: string } | undefined>;
  /** The text of a file, page by page. `undefined` when the record gives this laptop none. */
  text(
    id: string,
    signal: AbortSignal,
  ): Promise<{ readonly reading: string; readonly pages: ReadonlyArray<LaptopPage> } | undefined>;
  /** `opens` when the person lets agents read what this laptop adds. */
  save(
    file: { bytes: Uint8Array; name: string },
    signal: AbortSignal,
  ): Promise<{ readonly id: string; readonly opens?: boolean }>;
}

/** The record answered no, so asking again with the same bytes gets the same answer. */
export class Refused extends Error {}

const Id = type(/^[0-9a-f]{64}$/);
const Files = type({
  files: type({
    id: Id,
    path: "string",
    bytes: "number.integer >= 0",
    class: "'normal' | 'sensitive'",
    "text?": { reading: "string", mime: "string", kind: "string | null" },
  }).array(),
  "refused?": "string",
});
const Text = type({
  reading: "string",
  pages: type({ page: "1 <= number.integer <= 100000", text: "string" }).array(),
});
const Saved = type({ id: Id, "opens?": "boolean" });
const Refusal = type({ error: "string" });

const LIST_MS = 30_000;
const TRANSFER_MS = 5 * 60_000;

const failed = async (response: Response): Promise<Error> => {
  if (response.status === 401) return new Error("Kipi refused this device's token. Run kipi login again.");
  const why = Refusal(await response.json().catch(() => undefined));
  if (response.status < 500 && !(why instanceof type.errors)) return new Refused(why.error);
  return new Error(`Kipi answered ${response.status}.`);
};

export function fileCloud(server: string, token: string, keepsSensitive: boolean): FileCloud {
  const ask = async (path: string, ms: number, signal: AbortSignal, init: RequestInit = {}) => {
    const url = new URL(path, server);
    mustBeEncrypted(url);
    if (keepsSensitive) url.searchParams.set("sensitive", "1");
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    return fetch(url, {
      ...init,
      headers,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]),
    });
  };
  return {
    async list(signal) {
      const response = await ask("/cli/files", LIST_MS, signal);
      if (response.status === 404) throw new Error("This server doesn't sync files yet.");
      if (!response.ok) throw await failed(response);
      return Files.assert(await response.json());
    },
    async open(id, signal) {
      const response = await ask(`/cli/files/${id}`, TRANSFER_MS, signal);
      if (response.status === 404) return undefined;
      if (!response.ok) throw await failed(response);
      return {
        bytes: new Uint8Array(await response.arrayBuffer()),
        sha256: response.headers.get("x-file-sha256") ?? "",
      };
    },
    async text(id, signal) {
      const response = await ask(`/cli/files/${id}/text`, TRANSFER_MS, signal);
      if (response.status === 404) return undefined;
      if (!response.ok) throw await failed(response);
      return Text.assert(await response.json());
    },
    async save({ bytes, name }, signal) {
      const response = await ask("/cli/files", TRANSFER_MS, signal, {
        method: "POST",
        headers: {
          "content-type": Bun.file(name).type.split(";")[0] || "application/octet-stream",
          "x-file-name": encodeURIComponent(name.toWellFormed()),
        },
        body: bytes,
      });
      if (!response.ok) throw await failed(response);
      return Saved.assert(await response.json());
    },
  };
}
