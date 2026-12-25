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
  await expect.element(screen.getByRole("link", { name: "Back to your data" })).toBeVisible();
  await screen.getByRole("button", { name: "Show what you put off" }).click();
  await expect.element(screen.getByRole("button", { name: "Accept" })).toBeVisible();
});

it("waits to hear whether someone needs an answer before it starts a review", async () => {
  withRecord([PIANO]);
  const loading = { ...vi.mocked(useRecord)(), proposals: undefined };
  vi.mocked(useRecord).mockReturnValue(loading);
  await using screen = await render(<Today />);
  await expect.element(screen.getByRole("heading", { name: "Opening your record" })).toBeVisible();
  withRecord([PIANO], [CHANGE]);
  await screen.rerender(<Today />);
  await expect.element(screen.getByRole("button", { name: "Accept" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /^Correct/ })).not.toBeInTheDocument();
});

it("shows no card while the record opens, since a more pressing one may come", async () => {
  withRecord([PIANO], [CHANGE]);
  vi.mocked(useRecord).mockReturnValue({ ...vi.mocked(useRecord)(), status: "loading" });
  await using screen = await render(<Today />);
  await expect.element(screen.getByText("Opening your record")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Accept" })).not.toBeInTheDocument();
});

it("keeps the card in hand when something more pressing arrives", async () => {
  withRecord([], [CHANGE]);
  await using screen = await render(<Today />);
  await expect.element(screen.getByRole("button", { name: "Accept" })).toBeVisible();
  answers([
    { approvalId: "p", planHash: "h", items: CHANGE.items, from: "Claude", by: "agent", at: 1, stale: false },
  ]);
  await loadPlans();
  await expect.element(screen.getByText("1 more after this")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Accept" })).toBeVisible();
});

it("never says nothing waits when it couldn't find out", async () => {
  withRecord([], null);
  await using screen = await render(<Today />);
  await expect
    .element(screen.getByRole("heading", { name: "Some of what waits didn't load." }))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});

it("says so when what's left is decided on another page", async () => {
  withRecord([], []);
  answers([], [{ id: "acme", name: "Acme Robotics", role: "owner", waiting: 1 }]);
  await using screen = await render(<Today />);
  await expect.element(screen.getByRole("heading", { name: "Nothing more to answer here." })).toBeVisible();
});
