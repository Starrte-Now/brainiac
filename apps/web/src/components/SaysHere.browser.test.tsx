import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { manifest, tab } from "../../test/tab.ts";
import { api, arrival, useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { SaysHere } from "./SaysHere.tsx";

vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  api: vi.fn(),
  arrival: vi.fn(),
  useRecord: vi.fn(),
}));

const NOTE = "01M6AFACT0P1AN0GRADE8NNNN7";
const FILE: FileItem = {
  sha256: "e".repeat(64),
  mime: "application/pdf",
  bytes: 1,
  path: "unorganized/files/t.pdf",
  name: "t.pdf",
  class: "sensitive",
  kind: "transcript",
  confirmed: true,
  checks: "clean",
  findings: [],
  shared: false,
};
const PAGE =
  "Northvale University\nProgramme: BSc Computer Science\nCompleted: June 2023\nCGPA: 3.82 / 4.00\n";

it("asks if it read the page right, and keeps the grade with the page it's on", async () => {
  const { client } = tab();
  vi.mocked(useRecord).mockReturnValue({
    client,
    status: "live",
    manifest,
    files: [FILE],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });
  vi.mocked(arrival).mockResolvedValue();
  const sent: Array<unknown> = [];
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path !== "/api/notes")
      return Response.json({
        pages: [{ page: 1, text: PAGE }],
        reach: { via: "text", confirmed: true, reading: "done", pages: 1, whole: true },
      });
    if (typeof init?.body === "string") sent.push(JSON.parse(init.body));
    return Response.json({ noteId: "n" });
  });
  await using screen = await render(<SaysHere client={client} noteId={NOTE} file={FILE} />);
  await expect.element(screen.getByRole("heading", { name: "Did Kipi read this right?" })).toBeVisible();
  await expect.element(screen.getByText(/^3\.82/)).toBeVisible();
  await screen.getByRole("button", { name: "Yes, keep it" }).click();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({
    type: "Education",
    fields: {
      institution: "Northvale University",
      cgpa: 3.82,
      scale: 4,
      end: "2023-06",
      sources: [{ resource: NOTE, page: 1 }],
    },
  });
});
