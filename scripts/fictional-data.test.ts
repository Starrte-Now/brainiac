import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

// Everyone in this repo is made up: the fixture student Nadia Karim and the people around her. An address on a
// domain someone can own, or a path in someone's home folder, is how a real person's data gets in.
const ROOT = join(import.meta.dirname, "..");
const files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
  .split("\0")
  .filter((path) => /\.(astro|css|csv|html|json|jsonc|md|ndjson|sql|svg|tsx?|txt|ya?ml)$/.test(path))
  .filter((path) => !/^pnpm-lock\.yaml$/.test(path));

/** What looks like an address and isn't: a patched package, a git remote's token. */
const NOT_ONE = /@\d+\.\d+\.\d+\.patch$|^b@github\.com$/;
const RESERVED = /(^|\.)(example(\.(com|edu|net|org))?|test|invalid|localhost)$/;
/** Not a person's: git's own user, and Gmail addresses that test how Gmail reads dots. */
const ALLOWED = new Set(["git@github.com", "n.karim@gmail.com", "nk.arim+x@googlemail.com"]);
const HOMES = /(?:\/Users|\/home)\/(?!nadia\b|sam\b|me\b|you\b|runner\b|node\b|vscode\b)[a-z][\w.-]+/g;

const found = (pattern: RegExp, real: (match: string) => boolean) =>
  files.flatMap((path) =>
    [...readFileSync(join(ROOT, path), "utf8").matchAll(pattern)]
      .map(([match]) => match)
      .filter(real)
      .map((match) => `${path}: ${match}`),
  );

it("holds no address a real person could have", () => {
  const real = found(/[\w.%+-]+@[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}\b/gi, (address) => {
    const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
    return (
      !RESERVED.test(domain) && domain !== "keepkipi.com" && !ALLOWED.has(address) && !NOT_ONE.test(address)
    );
  });
  expect(real, "use Nadia's (nadia.karim@example.edu) or a .example domain").toEqual([]);
});

it("names nobody's home folder", () => {
  expect(found(HOMES, () => true)).toEqual([]);
});
