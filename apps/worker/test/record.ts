import type { Miniflare } from "../../../scripts/miniflare.ts";
import type { TestBase } from "./harness.ts";

export async function recordStub<T extends TestBase = TestBase>(mf: Miniflare, worker?: string) {
  const { BASE } = await mf.getBindings<{ BASE: DurableObjectNamespace<T> }>(worker);
  return (name: string) => BASE.get(BASE.idFromName(name));
}
