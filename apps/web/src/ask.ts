import { decodeResponse } from "./decode.ts";
import type { Asked } from "./decode.ts";
import { api } from "./record.ts";

export { errorOf } from "./decode.ts";

export const jsonPost = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export function ask(path: string, init?: RequestInit): Promise<Asked<void>>;
export function ask<T>(
  path: string,
  init: RequestInit | undefined,
  parse: (body: unknown) => T | undefined,
): Promise<Asked<T>>;
export async function ask<T>(
  path: string,
  init?: RequestInit,
  parse?: (body: unknown) => T | undefined,
): Promise<Asked<T | void>> {
  const res = await api(path, init).catch(() => undefined);
  if (!res) return { kind: "offline" };
  return parse ? decodeResponse(res, parse) : decodeResponse(res);
}
