import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { IELTS_2025, IELTS_2026, tab } from "../../test/tab.ts";
import { useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { FileView } from "./FilePane.tsx";
import { NoteText } from "./NoteText.tsx";

vi.mock(import("../record.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRecord: vi.fn(),
}));

const TRANSCRIPT: FileItem = {
  sha256: "a".repeat(64),
  mime: "text/markdown",
  bytes: 100,
  path: "facts/tests/files/my results.md",
  name: "my results.md",
  class: "normal",
  kind: "other",
  confirmed: true,
  checks: "clean",
  findings: [],
  shared: false,
};

const show = (...notes: ReadonlyArray<typeof IELTS_2025>) =>
  vi.mocked(useRecord).mockReturnValue({
    status: "live",
    client: tab(...notes).client,
    manifest: null,
    files: [TRANSCRIPT],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });

it("opens the note or file a link names in place, and a site in a new tab", async () => {
  show(IELTS_2025, IELTS_2026);
  const text =
    "[November](ielts-2026-11.md#scores), [results](files/my%20results.md), [gone](gone.md), [site](https://example.org)";
  await using screen = await render(<NoteText text={text} from={IELTS_2025.path} />);
  await screen.getByRole("link", { name: "November" }).click();
  expect(screen.router.state.location.pathname).toBe(`/n/${IELTS_2026.id}`);
  await screen.getByRole("link", { name: "results" }).click();
  expect(screen.router.state.location.pathname).toBe(`/files/${TRANSCRIPT.sha256}`);
  await expect.element(screen.getByRole("link", { name: "site" })).toHaveAttribute("target", "_blank");
  await expect.element(screen.getByText("gone")).not.toHaveAttribute("href");
});

const LinkToNovember = () => <NoteText text="[November](ielts-2026-11.md)" from={IELTS_2025.path} />;

it("links to a note that arrives after the text is shown", async () => {
  show(IELTS_2025);
  await using screen = await render(<LinkToNovember />);
  await expect.element(screen.getByText("November")).not.toHaveAttribute("href");
  show(IELTS_2025, IELTS_2026);
  await screen.rerender(<LinkToNovember />);
  await expect
    .element(screen.getByRole("link", { name: "November" }))
    .toHaveAttribute("href", `/n/${IELTS_2026.id}`);
});

it("shows a markdown file formatted, with its front-matter above it and no pictures from other sites", async () => {
  show(IELTS_2025);
  const url = URL.createObjectURL(
    new Blob([
      "---\nsource: kaggle\n---\n## Related\n\n- [March](../ielts-2025-03.md): first\n\n![A chart](https://example.org/a.png)\n",
    ]),
  );
  onTestFinished(() => URL.revokeObjectURL(url));
  const fetched = vi.spyOn(globalThis, "fetch");
  onTestFinished(() => fetched.mockRestore());
  fetched.mockResolvedValueOnce(Response.json({ url }));
  await using screen = await render(<FileView file={TRANSCRIPT} />);
  await expect.element(screen.getByRole("heading", { name: "Related" })).toBeVisible();
  await expect.element(screen.getByText("source: kaggle")).toBeVisible();
  await expect.element(screen.getByText("A chart")).toBeVisible();
  expect(screen.container.querySelector("img")).toBeNull();
  await expect
    .element(screen.getByRole("link", { name: "March" }))
    .toHaveAttribute("href", `/n/${IELTS_2025.id}`);
});
