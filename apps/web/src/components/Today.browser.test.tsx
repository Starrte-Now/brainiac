import { beforeEach, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { updateFile } from "../files.ts";
import { useRecord } from "../record.ts";
import type { FileItem, ProposalItem } from "../record.ts";
import { Today } from "./Today.tsx";

vi.mock(import("../files.ts"), () => ({ updateFile: vi.fn() }));
vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  useRecord: vi.fn(),
}));

const PIANO = {
  id: "01M6AFACT0PIAN0GRADE8NNNNN",
  path: "facts/piano-grade-8.md",
  raw: "---\nid: 01M6AFACT0PIAN0GRADE8NNNNN\ntype: Fact\ntitle: Grade 8 piano, distinction\n---\nPassed the piano exam with distinction.\n",
};
const CHANGE: ProposalItem = {
  id: "proposal-1",
  kind: "change",
  by: "Claude",
  autoApplyAt: null,
  items: [
    {
      noteId: PIANO.id,
      path: PIANO.path,
      baseRev: 0,
      class: "normal",
      patch: { fields: { title: { after: "Grade 8 violin" } } },
    },
  ],
};

function withRecord(
  notes: ReadonlyArray<typeof PIANO>,
  proposals: ReadonlyArray<ProposalItem> = [],
  files: ReadonlyArray<FileItem> = [],
) {
  vi.mocked(useRecord).mockReturnValue({
    client: tab(...notes).client,
    status: "live",
    manifest: null,
    files,
    filesLoaded: true,
    schemaLoaded: true,
    proposals,
  });
}

beforeEach(() => localStorage.clear());

it("asks one thing at a time, and brings back what was put off", async () => {
  withRecord([PIANO], [CHANGE]);
  await using screen = await render(<Today />);
  await expect.element(screen.getByRole("button", { name: "Accept" })).toBeVisible();
  await expect.element(screen.getByText("1 more after this")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /^Correct/ })).not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Later" }).click();
  await expect.element(screen.getByRole("heading", { name: "Grade 8 piano, distinction" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Accept" })).not.toBeInTheDocument();

  await screen.getByRole("button", { name: /^Skip/ }).click();
  await screen.getByRole("button", { name: "Done" }).click();
  await expect.element(screen.getByRole("heading", { name: "Nothing needs you." })).toBeVisible();
  await screen.getByRole("button", { name: "Show what you put off" }).click();
  await expect.element(screen.getByRole("button", { name: "Accept" })).toBeVisible();
});

it("starts an empty record with one document", async () => {
  withRecord([]);
  await using screen = await render(<Today />);
  await expect.element(screen.getByRole("heading", { name: "Start with one document." })).toBeVisible();
  await expect.element(screen.getByText("Add files")).toBeVisible();
});

const upload = (name: string, sha: string): FileItem => ({
  sha256: sha.repeat(64),
  class: "unclassified",
  kind: null,
  mime: "image/jpeg",
  bytes: 12_000,
  checks: "unreadable",
  findings: [],
  confirmed: false,
  path: `unorganized/files/${name}`,
  name,
  shared: false,
});

it("asks about the next file at once, and brings one back when its answer didn't save", async () => {
  let refuse: (() => void) | undefined;
  vi.mocked(updateFile).mockReturnValueOnce(
    new Promise((resolve) => {
      refuse = () => resolve({ kind: "offline" });
    }),
  );
  withRecord([PIANO], [], [upload("passport.jpg", "a"), upload("photo 35x45.jpg", "b")]);
  await using screen = await render(<Today />);
  await screen.getByRole("button", { name: "Passport" }).click();
  await expect.element(screen.getByText("photo 35x45.jpg")).toBeVisible();
  refuse?.();
  await expect.element(screen.getByText("passport.jpg", { exact: true })).toBeVisible();
});
