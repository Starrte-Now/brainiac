import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import type { FileItem } from "../record.ts";
import { FileText } from "./FileText.tsx";

const FILE: FileItem = {
  sha256: "c".repeat(64),
  mime: "application/pdf",
  bytes: 100,
  path: "facts/files/transcript.pdf",
  name: "transcript.pdf",
  class: "sensitive",
  kind: "transcript",
  confirmed: true,
  checks: "clean",
  findings: [],
  shared: false,
};
const LOOK = { find: undefined, mark: undefined, zoom: 1 };

function answering(...answers: ReadonlyArray<{ body: object; status?: number }>) {
  const fetched = vi.spyOn(globalThis, "fetch");
  onTestFinished(() => fetched.mockRestore());
  for (const { body, status = 200 } of answers)
    fetched.mockResolvedValueOnce(Response.json(body, { status }));
  return fetched;
}
const read = (text: string, whole = true) => ({
  body: {
    pages: [{ page: 1, text }],
    reach: { via: "text", confirmed: true, reading: "done", pages: 1, whole },
  },
});
const TRANSCRIPT = "Transcript\nPhonology      A\nSyntax      A-";

it("shows a PDF's rows as a table, and copies all of it as markdown", async () => {
  answering(read(TRANSCRIPT));
  await using screen = await render(<FileText file={FILE} look={LOOK} />);
  await expect.element(screen.getByRole("cell", { name: "Phonology" })).toBeVisible();
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  onTestFinished(() => copied.mockRestore());
  await screen.getByRole("button", { name: "Copy as markdown" }).click();
  expect(copied).toHaveBeenCalledWith(
    "Transcript\n\n|  |  |\n| --- | --- |\n| Phonology | A |\n| Syntax | A- |",
  );
});

it("says when agents only search it, and shows a Word file's own markdown", async () => {
  answering(read("## Work\n\nTwo evenings", false));
  const word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  await using screen = await render(<FileText file={{ ...FILE, mime: word }} look={LOOK} />);
  await expect.element(screen.getByRole("heading", { name: "Work" })).toBeVisible();
  await expect.element(screen.getByText(/It never gets the whole file/)).toBeVisible();
});

it("asks for nothing it knows it can't have, and says why there is no text", async () => {
  const fetched = answering();
  const waiting = { ...FILE, class: "unclassified", confirmed: false } as const;
  await using screen = await render(<FileText file={waiting} look={LOOK} />);
  await expect.element(screen.getByText(/^Say what this file is/)).toBeVisible();
  await screen.rerender(<FileText file={{ ...FILE, class: "vault" }} look={LOOK} />);
  await expect.element(screen.getByText(/^It's in your vault/)).toBeVisible();
  expect(fetched).not.toHaveBeenCalled();
  answering({ body: { pages: [], reach: { via: "photo", scan: true, shared: false } } });
  await screen.rerender(<FileText file={FILE} look={LOOK} />);
  await expect.element(screen.getByText(/^Kipi reads no text from a scan/)).toBeVisible();
});

it("asks for a passkey where the file does", async () => {
  answering({ body: { needsPasskey: true, error: "Confirm with your passkey." }, status: 403 });
  await using screen = await render(<FileText file={FILE} look={LOOK} />);
  await expect.element(screen.getByRole("button", { name: "Check with your passkey" })).toBeVisible();
});
