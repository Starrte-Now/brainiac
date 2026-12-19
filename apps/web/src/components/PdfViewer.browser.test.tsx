import { PdfViewer } from "@brainiac/render/pdf";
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
