import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { FileFacts } from "./FilePane.tsx";
import { NotePane } from "./NotePane.tsx";

const reached = vi.hoisted(() => ({
  reach: { via: "photo", confirmed: true, scan: true, shared: true },
  connections: [],
}));
vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  api: async (path: string) =>
    Response.json(path.endsWith("/handoff") ? reached : { connected: false, allowed: false }),
  useRecord: vi.fn(),
}));

const SCAN: FileItem = {
  sha256: "c".repeat(64),
  mime: "application/pdf",
  bytes: 84_000,
  path: "unorganized/files/scan.pdf",
  name: "scan.pdf",
  class: "unclassified",
  kind: "transcript",
  confirmed: true,
  checks: "unreadable",
  findings: [],
  shared: true,
};
const NOTE = {
  id: "01M6AFACT0P1AN0GRADE8NNNN7",
  path: "unorganized/scan.md",
  raw: "---\nid: 01M6AFACT0P1AN0GRADE8NNNN7\ntype: Document\ntitle: Transcript\nfile: files/scan.pdf\n---\n",
};

it("keeps the way to stop an AI seeing a scan while none is connected, since letting it holds", async () => {
  vi.mocked(useRecord).mockReturnValue({
    client: tab(NOTE).client,
    status: "live",
    manifest: null,
    files: [SCAN],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });
  await using screen = await render(<NotePane noteId={NOTE.id} />);
  await expect.element(screen.getByRole("button", { name: "Stop your AI seeing it" })).toBeVisible();
});

it("never says a file is only for the person's eyes unless told it is theirs alone", async () => {
  const shared: FileItem = { ...SCAN, shared: false, class: "normal" };
  await using screen = await render(<FileFacts file={shared} />);
  await expect.element(screen.getByText(/an AI you share it with/)).toBeVisible();
  await screen.rerender(<FileFacts file={shared} alone />);
  await expect.element(screen.getByText(/Only you can see this/)).toBeVisible();
});
