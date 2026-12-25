import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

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

const LinkToNovember = () => <NoteText text="In [November](ielts-2026-11.md)." from={IELTS_2025.path} />;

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

const DAAD = {
  id: "01M6AF00000000000000000101",
  path: "links/daad.md",
  raw: `---
id: 01M6AF00000000000000000101
type: Link
title: DAAD
url: https://www.daad.de/en/scholarships
synced: {url: "https://www.daad.de/en/scholarships", status: live, title: Scholarship Database, excerpt: Find funding., checked: "2026-11-22T10:00:00Z"}
---
`,
};
const GONE = {
  id: "01M6AF00000000000000000102",
  path: "links/tum.md",
  raw: `---
id: 01M6AF00000000000000000102
type: Link
title: Requirements
url: https://tum.example/2027
synced: {url: "https://tum.example/2027", status: dead, code: 404, title: Winter 2027, checked: "2026-11-22T10:00:00Z"}
---
`,
};

it("draws a link with a line to itself as a card of what it goes to, and asks no site for it", async () => {
  show(IELTS_2025, IELTS_2026, DAAD, GONE);
  const asked = vi.spyOn(globalThis, "fetch");
  onTestFinished(() => asked.mockRestore());
  const text = [
    "[my test](ielts-2026-11.md)",
    "[scholarships](https://www.daad.de/en/scholarships/)",
    "[rules](https://tum.example/2027)",
    "[elsewhere](https://example.org/page)",
    "In a sentence, [my test](ielts-2026-11.md) stays words.",
  ].join("\n\n");
  await using screen = await render(<NoteText text={text} from={IELTS_2025.path} />);
  const cards = () => [...screen.container.querySelectorAll(".link-card")].map((card) => card.textContent);
  await vi.waitFor(() => expect(cards()).toHaveLength(4));
  const [note, site, gone, elsewhere] = cards();
  expect(note).toMatch(/^IELTS Academic, November 2026.*You checked it8\.0$/);
  expect(site).toBe("Scholarship DatabaseFind funding.daad.de, saved 22 November 2026");
  expect(gone).toBe("Winter 2027Gone when checked 22 November 2026");
  expect(elsewhere).toBe("elsewhereexample.org");
  await expect
    .element(screen.getByText(/stays words/))
    .toHaveTextContent("In a sentence, my test stays words.");
  expect(asked).not.toHaveBeenCalled();
  await screen.getByRole("link", { name: /8\.0/ }).click();
  expect(screen.router.state.location.pathname).toBe(`/n/${IELTS_2026.id}`);
});

const peek = () => document.querySelector(".link-peek");

it("shows what a link in a sentence goes to while it's pointed at or focused", async () => {
  show(IELTS_2025, IELTS_2026);
  await using screen = await render(
    <NoteText
      text="See [November](ielts-2026-11.md) and [a site](https://example.org)."
      from={IELTS_2025.path}
    />,
  );
  await userEvent.hover(screen.getByRole("link", { name: "November" }));
  await vi.waitFor(() => expect(peek()?.textContent).toContain("8.0"));
  await userEvent.hover(screen.getByRole("link", { name: "a site" }));
  await vi.waitFor(() => expect(peek()?.textContent).toBe("Web pageexample.orgexample.org"));
  await userEvent.unhover(screen.getByRole("link", { name: "a site" }));
  await vi.waitFor(() => expect(peek()).toBeNull());
  await userEvent.keyboard("{Tab}");
  await vi.waitFor(() => expect(peek()?.textContent).toContain("8.0"));
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(peek()).toBeNull());
});

it("copies a block of code as it was written", async () => {
  show(IELTS_2025);
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  onTestFinished(() => copied.mockRestore());
  await using screen = await render(
    <NoteText text={"```yaml\ndeadline: 2027-05-31\n```"} from={IELTS_2025.path} />,
  );
  await screen.getByRole("button", { name: "Copy" }).click();
  expect(copied).toHaveBeenCalledWith("deadline: 2027-05-31\n");
  await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
});

it("puts a note's headings one level under the page's own title", async () => {
  show();
  await using screen = await render(<NoteText text={"# What I did\n\n## Later"} from={undefined} />);
  // By its attribute: the test's own role lookup goes by the tag, which browsers let this outrank.
  await expect
    .element(screen.getByRole("heading", { name: "What I did" }))
    .toHaveAttribute("aria-level", "2");
  await expect.element(screen.getByRole("heading", { name: "Later" })).toHaveAttribute("aria-level", "3");
});
