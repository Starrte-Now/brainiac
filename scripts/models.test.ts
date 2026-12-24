import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

// Kipi runs no generative model and needs no API key: every model task runs in the person's own agent, on their
// subscription. What ships may only turn documents into text and text into vectors.
const ROOT = join(import.meta.dirname, "..");
const tracked = (...patterns: Array<string>) =>
  execFileSync("git", ["ls-files", "-z", ...patterns], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
const text = (path: string) => readFileSync(join(ROOT, path), "utf8");

it("ships no model provider's SDK", () => {
  const SDK =
    /"(?:ai|openai|ollama|groq-sdk|cohere-ai|replicate|langchain|@(?:ai-sdk|anthropic-ai|google|langchain|mistralai|openrouter)\/[^"]+)":/g;
  const found = tracked("apps/*/package.json", "packages/*/package.json").flatMap((path) =>
    [...text(path).matchAll(SDK)].map(([name]) => `${path}: ${name}`),
  );
  expect(found, "the person's own agent does this, through a tool").toEqual([]);
});

it("names one cloud model, the one that embeds", () => {
  const named = tracked("apps/*/src/*.ts", "packages/*/src/*.ts")
    .filter((path) => !path.endsWith(".test.ts"))
    .flatMap((path) => [...text(path).matchAll(/["'`]@(?:cf|hf)\/[^"'`]+/g)].map(() => path));
  expect(named).toEqual(["packages/base/src/search.ts"]);
});
