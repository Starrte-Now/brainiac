import { beforeEach, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { loadPlans } from "../approve.ts";
import { ask } from "../ask.ts";
import { useRecord } from "../record.ts";
import type { ProposalItem } from "../record.ts";
import { Today } from "./Today.tsx";

vi.mock(import("../ask.ts"), async (original) => ({ ...(await original()), ask: vi.fn() }));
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
  from: "connection:claude",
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
  proposals: ReadonlyArray<ProposalItem> | null | undefined = [],
) {
  vi.mocked(useRecord).mockReturnValue({
    client: tab(...notes).client,
    status: "live",
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals,
  });
}

const answers = (approvals: ReadonlyArray<object>, companies: ReadonlyArray<object> = []) =>
  vi.mocked(ask).mockImplementation(async (path, _init, decode) => {
    const value = decode?.(path === "/api/approvals" ? { approvals } : { companies, invites: [] });
    return value === undefined ? { kind: "offline" } : { kind: "ok", value };
  });

beforeEach(() => {
  localStorage.clear();
  answers([]);
});

it("has what waits for an answer first, and what nobody checked folded under it", async () => {
  withRecord([PIANO], [CHANGE]);
  await using screen = await render(<Today />);
  await expect.element(screen.getByRole("heading", { name: "Needs you" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Waiting for your answer 1" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Accept Grade 8 violin" })).toBeVisible();
  await expect.element(screen.getByText("Passed the piano exam with distinction.")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /^Check the rest when you like 1/ }).click();
  await expect.element(screen.getByText("Passed the piano exam with distinction.")).toBeVisible();
});

it("says it's still opening, not that nothing waits, until it has heard", async () => {
  withRecord([PIANO], undefined);
  vi.mocked(useRecord).mockReturnValue({ ...vi.mocked(useRecord)(), proposals: undefined });
  await using screen = await render(<Today />);
  await expect.element(screen.getByText("Opening your record")).toBeInTheDocument();
  withRecord([PIANO], [CHANGE]);
  await screen.rerender(<Today />);
  await expect.element(screen.getByRole("button", { name: "Accept Grade 8 violin" })).toBeVisible();
});

it("puts what arrives under what is there, so nothing moves from under a finger", async () => {
  withRecord([], [CHANGE]);
  await using screen = await render(<Today />);
  const accept = screen.getByRole("button", { name: "Accept Grade 8 violin" });
  await expect.element(accept).toBeVisible();
  answers([
    { approvalId: "p", planHash: "h", items: CHANGE.items, from: "Claude", by: "agent", at: 1, stale: false },
  ]);
  await loadPlans();
  const approve = screen.getByRole("button", { name: "Approve with your passkey" });
  await expect.element(approve).toBeVisible();
  expect(accept.element().compareDocumentPosition(approve.element())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it("never says nothing waits when it couldn't find out", async () => {
  withRecord([], null);
  await using screen = await render(<Today />);
  await expect.element(screen.getByText(/^Some of what waits didn't load/)).toBeVisible();
  await expect.element(screen.getByText("Nothing needs you.")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});

it("leads to what is decided on another page", async () => {
  withRecord([], []);
  answers([], [{ id: "acme", name: "Acme Robotics", role: "owner", waiting: 1 }]);
  await using screen = await render(<Today />);
  await expect.element(screen.getByText("1 at Acme Robotics")).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "See it" })).toHaveAttribute("href", "/c/acme");
});
