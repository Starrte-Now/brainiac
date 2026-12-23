import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import { addFiles } from "../src/add.ts";
import { Refused } from "../src/file-cloud.ts";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kipi-add-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (name: string, text = "hello") => {
  writeFileSync(join(dir, name), text);
  return join(dir, name);
};
const server = "https://kipi.example";

function cloud(answer: (name: string) => { readonly opens?: boolean } = () => ({})) {
  const sent: Array<string> = [];
  return {
    sent,
    save: async ({ name }: { readonly name: string }) => {
      const more = answer(name);
      sent.push(name);
      return { id: "0".repeat(64), ...more };
    },
  };
}

it("sends each file by its name and says where they wait", async () => {
  const record = cloud();
  const { lines, ok } = await addFiles([write("offer.txt"), write("letter.txt")], record, {
    vault: undefined,
    server,
  });
  expect(ok).toBe(true);
  expect(record.sent).toEqual(["offer.txt", "letter.txt"]);
  expect(lines.at(-1)).toContain("until the person says what each one is");
});

it("says agents can read them when the person lets this laptop's files open", async () => {
  const { lines } = await addFiles(
    [write("offer.txt")],
    cloud(() => ({ opens: true })),
    {
      vault: undefined,
      server,
    },
  );
  expect(lines.at(-1)).toContain('titled "Uploaded document"');
});

it("sends no folder, link, empty file or file the Kipi folder already syncs", async () => {
  const vault = join(dir, "kipi");
  mkdirSync(vault);
  writeFileSync(join(vault, "in.txt"), "already there");
  symlinkSync(write("secret.txt"), join(dir, "link.txt"));
  const record = cloud();
  const { lines, ok } = await addFiles(
    [dir, join(dir, "link.txt"), write("empty.txt", ""), join(vault, "in.txt"), join(dir, "none.txt")],
    record,
    { vault, server },
  );
  expect(ok).toBe(false);
  expect(record.sent).toEqual([]);
  expect(lines).toHaveLength(5);
});

it("goes on past a file the record refuses, and stops when it can't be reached", async () => {
  const record = cloud((name) => {
    if (name === "a.txt") throw new Refused("No.");
    if (name === "b.txt") throw new Error("Kipi answered 503.");
    return {};
  });
  const { lines } = await addFiles([write("a.txt"), write("b.txt"), write("c.txt")], record, {
    vault: undefined,
    server,
  });
  expect(record.sent).toEqual([]);
  expect(lines).toContain("Stopped there: nothing after it was sent.");
});
