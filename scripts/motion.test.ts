import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

// Motion answers something the person did, then stops (DESIGN.md, Motion). A loop at rest repaints every frame
// and pegs the GPU on high-refresh displays, so the site's and the extension's source never start one.
const ROOT = join(import.meta.dirname, "..");
const LOOPS = [
  { name: "a CSS animation that never ends", pattern: /\binfinite\b/ },
  {
    name: "a Motion animation that repeats forever",
    pattern: /repeat:\s*(Infinity|Number\.POSITIVE_INFINITY)/,
  },
  { name: "Tailwind's looping animation classes", pattern: /\banimate-(spin|pulse|ping|bounce)\b/ },
];
const sources = execFileSync("git", ["ls-files", "-z", "apps/web/src", "apps/extension/src"], {
  cwd: ROOT,
  encoding: "utf8",
})
  .split("\0")
  .filter((path) => /\.(css|tsx?)$/.test(path) && !/\.test\.tsx?$/.test(path));

describe("motion", () => {
  it.each(LOOPS)("no $name", ({ pattern }) => {
    const found = sources.filter((path) => pattern.test(readFileSync(join(ROOT, path), "utf8")));
    expect(found).toEqual([]);
  });

  it("keeps the loading skeletons still", () => {
    const styles = readFileSync(join(ROOT, "apps/web/src/styles.css"), "utf8");
    expect(styles).toMatch(/--skullet-animation:\s*none;/);
  });
});
