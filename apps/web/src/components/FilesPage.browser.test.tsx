import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { ask } from "../ask.ts";
import { updateFile } from "../files.ts";
import { forgetHanded } from "../handed.ts";
import { useRecord } from "../record.ts";
import type { FileItem, ProposalItem } from "../record.ts";
import { FilesPage } from "./FilesPage.tsx";

vi.mock(import("../files.ts"), () => ({ updateFile: vi.fn() }));
vi.mock(import("../ask.ts"), async (original) => ({ ...(await original()), ask: vi.fn() }));
vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  refresh: vi.fn(async () => {}),
  useRecord: vi.fn(),
}));

const upload = (n: number, name: string, more: Partial<FileItem> = {}) => {
  const id = `01M6AF11E0000000000000000${n}`;
  const file: FileItem = {
    sha256: String(n).repeat(64),
    class: "unclassified",
    kind: null,
    mime: "text/plain",
    bytes: 1200,
    checks: "clean",
    findings: [],
    confirmed: false,
    path: `unorganized/files/${n}.txt`,
    name,
    shared: false,
    ...more,
  };
  const note = {
    id,
    path: `unorganized/${n}.md`,
    raw: `---\nid: ${id}\ntype: Document\ntitle: Uploaded document\nfile: files/${n}.txt\n---\n`,
  };
  return { file, note };
};
type Upload = ReturnType<typeof upload>;

const CHANGE: ProposalItem = {
  id: "proposal-1",
  kind: "change",
  by: "Claude",
  from: "connection:claude",
  autoApplyAt: null,
  items: [
    {
      noteId: "01M6AF11E00000000000000009",
      path: "facts/a.md",
      baseRev: 0,
      class: "normal",
      patch: { fields: {} },
    },
  ],
};

function withRecord(uploads: ReadonlyArray<Upload>, proposals: ReadonlyArray<ProposalItem> = []) {
  vi.mocked(useRecord).mockReturnValue({
    client: tab(...uploads.map(({ note }) => note)).client,
    status: "live",
    manifest: null,
    files: uploads.map(({ file }) => file),
    filesLoaded: true,
    schemaLoaded: true,
    proposals,
  });
}

/** The record as the site asks for it: one connected agent, no approval waiting, and every kind saved. */
const answers = (sees: boolean) =>
  vi.mocked(ask).mockImplementation(async (path, _init, decode) => {
    if (path.endsWith("/kind")) return { kind: "ok", value: undefined };
    const body = path.endsWith("/handoff")
      ? {
          reach: { via: "text", confirmed: false, reading: "done", pages: 0, whole: true },
          connections: [
            { id: "c1", name: "claude.ai", connectedAt: 1, lastUsed: null, sensitive: sees, sees },
          ],
        }
      : { approvals: [] };
    const value = decode?.(body);
    return value === undefined ? { kind: "offline" } : { kind: "ok", value };
  });

const LETTER = upload(1, "Reference letter.txt");
const SCAN = upload(2, "Scan 7.txt");
const PASSPORT = upload(3, "passport.jpg", { mime: "image/jpeg", checks: "unreadable" });

beforeEach(() => {
  localStorage.clear();
  answers(true);
});
afterEach(() => forgetHanded());

it("starts an empty record with its files", async () => {
  withRecord([]);
  await using screen = await render(<FilesPage />);
  await expect.element(screen.getByRole("heading", { name: "Start with your files." })).toBeVisible();
  await expect.element(screen.getByText("Add files")).toBeVisible();
});

it("puts a page on its pile with one press, and brings it back when that didn't save", async () => {
  let refuse: (() => void) | undefined;
  vi.mocked(updateFile).mockReturnValueOnce(
    new Promise((resolve) => {
      refuse = () => resolve({ kind: "offline" });
    }),
  );
  withRecord([LETTER, SCAN]);
  await using screen = await render(<FilesPage />);
  const guess = screen.getByRole("button", { name: "Reference letter.txt is: Letter" });
  await guess.click();
  await expect.element(screen.getByRole("button", { name: /^Letters/ })).toBeVisible();
  await expect.element(guess).not.toBeInTheDocument();
  refuse?.();
  await expect.element(guess).toBeVisible();
});

it("hands over only what an agent may read, and never the passport", async () => {
  vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  withRecord([LETTER, SCAN, PASSPORT]);
  await using screen = await render(<FilesPage />);
  await screen.getByRole("button", { name: "Give them to Claude" }).click();
  await expect
    .element(screen.getByText(/Your agent reads 2 of these.*The other one stays with you/))
    .toBeVisible();
  await screen.getByRole("button", { name: "Just copy" }).click();
  await expect.element(screen.getByText(/Your agent has 2 of these/)).toBeVisible();
  const said = vi.mocked(ask).mock.calls.flatMap(([path]) => (path.endsWith("/kind") ? [path] : []));
  expect(said.toSorted()).toEqual([LETTER, SCAN].map(({ file }) => `/api/files/${file.sha256}/kind`));
  await expect.element(screen.getByRole("button", { name: "passport.jpg is: Passport" })).toBeVisible();
});

it("leaves out a file she takes back before handing over", async () => {
  vi.mocked(ask).mockClear();
  vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  withRecord([LETTER, SCAN]);
  await using screen = await render(<FilesPage />);
  await screen.getByRole("button", { name: "Give them to Claude" }).click();
  await screen.getByRole("button", { name: "Scan 7.txt", exact: true }).click();
  await expect
    .element(screen.getByText(/Your agent reads this one.*The other one stays with you/))
    .toBeVisible();
  await screen.getByRole("button", { name: "Just copy" }).click();
  await expect.element(screen.getByText(/Your agent has one of these/)).toBeVisible();
  const said = vi.mocked(ask).mock.calls.flatMap(([path]) => (path.endsWith("/kind") ? [path] : []));
  expect(said).toEqual([`/api/files/${LETTER.file.sha256}/kind`]);
});

it("says what's in the way when no agent can read them, and hands nothing over", async () => {
  answers(false);
  withRecord([LETTER]);
  await using screen = await render(<FilesPage />);
  await screen.getByRole("button", { name: "Give it to Claude" }).click();
  await expect.element(screen.getByRole("link", { name: "Let it see them" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Just copy" })).not.toBeInTheDocument();
});

it("asks one thing at a time: a suggestion takes the dot from what just arrived", async () => {
  withRecord([LETTER], [CHANGE]);
  await using screen = await render(<FilesPage />);
  await expect.element(screen.getByText("Claude suggests")).toBeVisible();
  await expect
    .element(screen.getByRole("heading", { name: "Just arrived" }))
    .not.toHaveAttribute("data-needed");
});

it("shows what an agent suggested before there is a single file or note", async () => {
  withRecord([], [CHANGE]);
  answers(false);
  await using screen = await render(<FilesPage />);
  await expect.element(screen.getByRole("heading", { name: "Start with your files." })).toBeVisible();
  await expect.element(screen.getByText("Claude suggests")).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "See it" })).toHaveAttribute("href", "/today");
});
