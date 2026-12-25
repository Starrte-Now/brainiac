import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import { IELTS_2025, tab } from "../../test/tab.ts";
import { useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { FileView } from "./FilePane.tsx";

vi.mock(import("../record.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRecord: vi.fn(),
}));

const NOTES: FileItem = {
  sha256: "b".repeat(64),
  mime: "text/plain",
  bytes: 100,
  path: "facts/tests/files/notes.txt",
  name: "notes.txt",
  class: "normal",
  kind: "other",
  confirmed: true,
  checks: "clean",
  findings: [],
  shared: false,
};

const lit = (name: string) => [...(CSS.highlights.get(name) ?? [])].map(String);

function holding(text: string) {
  vi.mocked(useRecord).mockReturnValue({
    status: "live",
    client: tab(IELTS_2025).client,
    manifest: null,
    files: [NOTES],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });
  const url = URL.createObjectURL(new Blob([text]));
  onTestFinished(() => URL.revokeObjectURL(url));
  const fetched = vi.spyOn(globalThis, "fetch");
  onTestFinished(() => fetched.mockRestore());
  fetched.mockResolvedValueOnce(Response.json({ url }));
}

it("finds a word in a file, goes from one place to the next and back round, and lets go of it", async () => {
  holding("Listening 8.5\nReading 8.0\nReading again\n");
  await using screen = await render(<FileView file={NOTES} />);
  const find = screen.getByLabelText("Find in this file");
  await find.fill("reading");
  await expect.element(screen.getByRole("status")).toHaveTextContent("1 of 2");
  expect(lit("kipi-find")).toHaveLength(2);
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("status")).toHaveTextContent("2 of 2");
  await screen.getByRole("button", { name: "Next place" }).click();
  await expect.element(screen.getByRole("status")).toHaveTextContent("1 of 2");
  await find.fill("speaking");
  await expect.element(screen.getByRole("status")).toHaveTextContent("Not in it");
  await userEvent.keyboard("{Escape}");
  await expect.element(find).toHaveValue("");
  await expect.poll(() => lit("kipi-find")).toEqual([]);
});

it("lights the value someone is on, until they look for something else", async () => {
  holding("Listening 8.5\nTaken on 14 March 2026\n");
  await using screen = await render(<FileView file={NOTES} mark="2026-03-14" />);
  await expect.poll(() => lit("kipi-mark")).toEqual(["14 March 2026"]);
  await screen.getByLabelText("Find in this file").fill("listening");
  await expect.poll(() => lit("kipi-mark")).toEqual([]);
  await expect.poll(() => lit("kipi-found")).toEqual(["Listening"]);
});
