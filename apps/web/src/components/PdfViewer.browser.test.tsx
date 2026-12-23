import { markValue, PdfViewer } from "@kipi/render/pdf";
import { expect, it } from "vite-plus/test";
import { render } from "../../test/render.tsx";

it("selects the cited PDF page and reports a missing page without substituting another", async () => {
  const bytes = new TextEncoder().encode(`%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 300 500] >> endobj
3 0 obj << /Type /Page /Parent 2 0 R >> endobj
4 0 obj << /Type /Page /Parent 2 0 R >> endobj
trailer << /Root 1 0 R /Size 5 >>
%%EOF`);
  await using screen = await render(<PdfViewer bytes={bytes} page={2} />);
  await expect.element(screen.getByLabelText("Page 2")).toBeInTheDocument();
  expect(screen.container.querySelectorAll("canvas")).toHaveLength(1);
  await screen.rerender(<PdfViewer bytes={bytes} page={3} />);
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Page 3 is missing. This PDF has 2 pages.");
  expect(screen.container.querySelector("canvas")).toBeNull();
});

it("highlights a value only where the page prints it once, as a whole number", () => {
  const page = document.createElement("div");
  const lines = ["Listening 8.5", "Reading 8.0", "Overall 8.0", "Cumulative GPA 3.82 / 4.00", "Total 13.825"];
  page.append(...lines.map((line) => Object.assign(document.createElement("span"), { textContent: line })));
  const marked = () => [...page.querySelectorAll(".marked")].map((span) => span.textContent);
  expect(markValue(page, "8.0")).toBe(false);
  expect(marked()).toEqual([]);
  expect(markValue(page, "3.82")).toBe(true);
  expect(marked()).toEqual(["Cumulative GPA 3.82 / 4.00"]);
});
