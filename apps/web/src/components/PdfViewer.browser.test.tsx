import { PdfViewer } from "@kipi/render/pdf";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render.tsx";

/** A PDF with these lines on its pages. */
function pdf(...pages: ReadonlyArray<ReadonlyArray<string>>): Uint8Array {
  const ids = pages.map((_, i) => 4 + i * 2);
  const body = pages.flatMap((lines, i) => {
    const text = lines
      .map((line) => `(${line.replaceAll(/[()\\]/g, String.raw`\$&`)}) Tj 0 -30 Td`)
      .join(" ");
    const content = `BT /F1 14 Tf 40 440 Td ${text} ET`;
    const id = 4 + i * 2;
    return [
      `${id} 0 obj << /Type /Page /Parent 2 0 R /Contents ${id + 1} 0 R /Resources << /Font << /F1 3 0 R >> >> >> endobj`,
      `${id + 1} 0 obj << /Length ${content.length} >> stream\n${content}\nendstream endobj`,
    ];
  });
  return new TextEncoder().encode(
    [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      `2 0 obj << /Type /Pages /Kids [${ids.map((id) => `${id} 0 R`).join(" ")}] /Count ${ids.length} /MediaBox [0 0 300 500] >> endobj`,
      "3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
      ...body,
      "trailer << /Root 1 0 R >>",
      "%%EOF",
    ].join("\n"),
  );
}

const lit = (name: string) => [...(CSS.highlights.get(name) ?? [])].map(String);
const Scrolled = (props: Parameters<typeof PdfViewer>[0]) => (
  <div style={{ width: 300, height: 400, overflow: "auto" }} data-testid="pages">
    <PdfViewer {...props} />
  </div>
);
/** One page that says "Unlocked", opened by "open sesame". */
const LOCKED =
  "JVBERi0xLjQKMSAwIG9iaiA8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4gZW5kb2JqCjIgMCBvYmogPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFs0IDAgUl0gL0NvdW50IDEgL01lZGlhQm94IFswIDAgMzAwIDUwMF0gPj4gZW5kb2JqCjMgMCBvYmogPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+IGVuZG9iago0IDAgb2JqIDw8IC9UeXBlIC9QYWdlIC9QYXJlbnQgMiAwIFIgL0NvbnRlbnRzIDUgMCBSIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDMgMCBSID4+ID4+ID4+IGVuZG9iago1IDAgb2JqIDw8IC9MZW5ndGggMzkgPj4gc3RyZWFtCiO4shroawOkSbckZXNyQdUcHABDXvXN1Z3r95eNjFvuhDojMUJQwgplbmRzdHJlYW0gZW5kb2JqCjYgMCBvYmogPDwgL0ZpbHRlciAvU3RhbmRhcmQgL1YgMSAvUiAyIC9QIC00IC9PIDwyOTU4MTUwOTYyOTBkODlmODgxYWQ4NTAwODQwYmNhNzdmYWI5ZTkwMjc2MjFkMWIwYWY0YTZkNjIyYTZmOWFmPiAvVSA8NDcyNzU4Mzg2ZWM2YzkxM2Q5NTE5ZDQ5ZjdkOGJmNmUzMDRiY2Y1MjAzMmQwNGZiMGNkOTAxYjViMjIyMTJmOT4gPj4gZW5kb2JqCnRyYWlsZXIgPDwgL1Jvb3QgMSAwIFIgL0VuY3J5cHQgNiAwIFIgL0lEIFs8NmI2OTcwNjkyZDczNjE2ZDcwNmM2NTJkNjY2OTZjNjU+IDw2YjY5NzA2OTJkNzM2MTZkNzA2YzY1MmQ2NjY5NmM2NT5dID4+CiUlRU9GCg==";
const LONG = Array.from({ length: 40 }, (_, i) => [
  i === 30 ? "Cumulative GPA 3.90 / 4.00" : `Page ${i + 1}`,
]);

it("selects the cited PDF page and reports a missing page without substituting another", async () => {
  const bytes = pdf([], []);
  await using screen = await render(<PdfViewer bytes={bytes} page={2} />);
  await expect.element(screen.getByLabelText("Page 2")).toBeInTheDocument();
  await expect.poll(() => screen.container.querySelectorAll("canvas")).toHaveLength(1);
  await screen.rerender(<PdfViewer bytes={bytes} page={3} />);
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Page 3 is missing. This PDF has 2 pages.");
  expect(screen.container.querySelector("canvas")).toBeNull();
});

it("draws only the pages near what shows, and keeps a place for the rest", async () => {
  await using screen = await render(<Scrolled bytes={pdf(...LONG)} />);
  await expect.poll(() => screen.container.querySelectorAll("canvas").length).toBeGreaterThan(0);
  expect(screen.container.querySelectorAll("[data-page]")).toHaveLength(40);
  expect(screen.container.querySelectorAll("canvas").length).toBeLessThan(6);
  screen.getByTestId("pages").element().scrollTo({ top: 1_000_000 });
  await expect.element(screen.getByLabelText("Page 40").getByText("Page 40")).toBeInTheDocument();
  await expect
    .poll(() => screen.getByLabelText("Page 1", { exact: true }).element().querySelector("canvas"))
    .toBeNull();
});

it("finds words on a page that isn't drawn yet, and goes there", async () => {
  const onFound = vi.fn();
  const bytes = pdf(...LONG);
  await using screen = await render(
    <Scrolled bytes={bytes} find={{ query: "cumulative gpa", at: 0, onFound }} />,
  );
  await expect.poll(() => lit("kipi-found")).toEqual(["Cumulative GPA"]);
  expect(onFound).toHaveBeenLastCalledWith(1, 0);
  await screen.rerender(<Scrolled bytes={bytes} find={{ query: "page", at: 1, onFound }} />);
  await expect.poll(() => onFound.mock.lastCall).toEqual([39, 0]);
  await expect.poll(() => lit("kipi-found")).toEqual(["Page"]);
  await expect.element(screen.getByLabelText("Page 2", { exact: true })).toBeInViewport();
});

it("begins at the page someone comes from a search for", async () => {
  const onFound = vi.fn();
  await using screen = await render(
    <Scrolled bytes={pdf(...LONG)} find={{ query: "page", at: 0, page: 20, onFound }} />,
  );
  await expect.poll(() => onFound.mock.lastCall).toEqual([39, 19]);
  await expect.element(screen.getByLabelText("Page 1", { exact: true })).toBeInTheDocument();
});

it("lights a value only where the file prints it once, in whatever way it's printed", async () => {
  const bytes = pdf(
    ["Listening 8.5", "Reading 8.0", "Overall 8.0"],
    ["Cumulative GPA 3.90 / 4.00", "Total 13.90"],
  );
  await using screen = await render(<Scrolled bytes={bytes} mark={["3.9", "3.90"]} />);
  await expect.poll(() => lit("kipi-mark")).toEqual(["3.90"]);
  await screen.rerender(<Scrolled bytes={bytes} mark={["8", "8.0"]} />);
  await expect.poll(() => lit("kipi-mark")).toEqual([]);
  await screen.rerender(<Scrolled bytes={bytes} page={1} mark={["8.5"]} />);
  await expect.poll(() => lit("kipi-mark")).toEqual(["8.5"]);
});

it("asks for a locked PDF's password, and says when it's the wrong one", async () => {
  const bytes = Uint8Array.from(atob(LOCKED), (c) => c.charCodeAt(0));
  await using screen = await render(<Scrolled bytes={bytes} />);
  const password = screen.getByLabelText("This PDF needs its password.");
  await password.fill("wrong");
  await userEvent.keyboard("{Enter}");
  await screen.getByLabelText("That password didn't open it. Try again.").fill("open sesame");
  await screen.getByRole("button", { name: "Open" }).click();
  await expect.element(screen.getByLabelText("Page 1", { exact: true })).toBeInTheDocument();
});
