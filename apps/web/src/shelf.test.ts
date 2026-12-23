import { beforeEach, describe, expect, it } from "vite-plus/test";

import { tab } from "../test/tab.ts";
import type { FileItem } from "./record.ts";
import { beginWalk, shelfOf, walkFrom } from "./shelf.ts";

const file = (name: string, kind?: string): FileItem => ({
  sha256: name,
  class: kind ? "sensitive" : "unclassified",
  kind: kind ?? null,
  mime: "application/pdf",
  bytes: 1000,
  checks: "clean",
  findings: [],
  confirmed: kind !== undefined,
  path: `unorganized/files/${name}`,
  name,
  shared: false,
});
const note = (id: string, title: string, name: string) => ({
  id: `01M7SHELF00000000000000${id}`,
  path: `unorganized/${name}.md`,
  raw: `---\nid: 01M7SHELF00000000000000${id}\ntype: Document\ntitle: ${title}\nfile: files/${name}\n---\n`,
});

const names = (files: ReadonlyArray<{ readonly name: string }>) => files.map(({ name }) => name);

describe("the shelf of files", () => {
  it("puts what nobody has sorted first, then the rest by what they are", () => {
    const { client } = tab(
      note("001", "My BSc transcript", "b.pdf"),
      note("002", "Uploaded document", "a.pdf"),
    );
    const shelf = shelfOf(client, [
      file("a.pdf"),
      file("b.pdf", "transcript"),
      file("ielts.pdf"),
      file("c.pdf", "certificate"),
    ]);
    expect(names(shelf.unsorted)).toEqual(["a.pdf", "ielts.pdf"]);
    expect(shelf.unsorted[1]?.likely).toBe("test-report");
    expect(shelf.groups.map(({ label, files }) => [label, names(files)])).toEqual([
      ["Certificate", ["c.pdf"]],
      ["Transcript", ["My BSc transcript"]],
    ]);
  });
});

const all = (...files: ReadonlyArray<FileItem>) => shelfOf(undefined, files).all;

it("shows what was just added first, and counts pages the way people do", () => {
  const files = [file("page 10.jpg"), file("old.pdf"), file("page 2.jpg")];
  const { unsorted } = shelfOf(undefined, files, (sha) => sha.startsWith("page"));
  expect(names(unsorted)).toEqual(["page 2.jpg", "page 10.jpg", "old.pdf"]);
});

describe("going through them", () => {
  beforeEach(beginWalk);

  it("keeps its order when saying what a file is moves it on the page", () => {
    const before = walkFrom("b", all(file("a"), file("b"), file("c")));
    expect(before).toEqual(["a", "b", "c"]);
    expect(walkFrom("b", all(file("a"), file("b", "letter"), file("c")))).toEqual(before);
  });

  it("leaves out a file that was deleted, and takes in one added meanwhile at the end", () => {
    walkFrom("b", all(file("a"), file("b"), file("c")));
    expect(walkFrom("b", all(file("b"), file("c"), file("d")))).toEqual(["b", "c", "d"]);
  });
});
