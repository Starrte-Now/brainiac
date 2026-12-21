import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { EXTENSION_ORIGIN } from "@kipi/core";
import { expect, it } from "vite-plus/test";

it("the manifest's key gives the extension the origin the site trusts", () => {
  const manifest: { key: string } = JSON.parse(
    readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8"),
  );
  // Chrome's id: the key's SHA-256, first 16 bytes, each hex digit written as a letter from a to p.
  const hex = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32);
  const id = [...hex].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");
  expect(`chrome-extension://${id}`).toBe(EXTENSION_ORIGIN);
});

const tokens = (path: string) => {
  const css = readFileSync(new URL(path, import.meta.url), "utf8");
  const root = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? "";
  return new Map([...root.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]));
};

it("shares the site's token names and spacing across the two palettes", () => {
  const extension = tokens("./extension.css");
  const site = tokens("../../web/src/styles.css");
  expect([...site.keys()]).toEqual(expect.arrayContaining([...extension.keys()]));
  expect(extension.get("--gap")).toBeDefined();
  expect(extension.get("--gap")).toBe(site.get("--gap"));
});
