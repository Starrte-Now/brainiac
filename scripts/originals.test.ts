import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

const WORKER = join(import.meta.dirname, "../apps/worker/src");

/** Every method that opens a person's original file. */
const OPENERS = [
  "#withPhoto", // an agent, once the photo is theirs to see, checked again after the read
  "packet", // the files a person picked for an application
  "backup", // the person's own backup, once their passkey signs for that one download
  "openFile", // the site, with a token made after any passkey check
  "openLaptopFile", // a laptop, checked again after the read
  "jobInput", // the background jobs that read a file's text
];

// A locked original leaves only after the person's passkey, and a file can become locked while it loads. Whatever
// opens one has to ask again about each file it hands over, so a new one is added here on purpose.
it("opens an original only where its lock is decided", () => {
  const found = readdirSync(WORKER, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))
    .flatMap((path) => {
      let method = "";
      return readFileSync(join(WORKER, path), "utf8")
        .split("\n")
        .flatMap((line) => {
          method = /^ {2}(?:(?:private|protected|override|async) )*(#?\w+)[(<]/.exec(line)?.[1] ?? method;
          return /\bBLOBS\s*\.get\(/.test(line) ? [path === "base.ts" ? method : `${path}: ${method}`] : [];
        });
    });
  expect(found).toEqual(OPENERS);
});
