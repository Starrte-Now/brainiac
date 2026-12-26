import { beforeEach, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { loadPlans } from "../approve.ts";
import { ask } from "../ask.ts";
import { useRecord } from "../record.ts";
import type { ProposalItem } from "../record.ts";
import { Today } from "./Today.tsx";
import { NeedsPlace } from "./Waits.tsx";

vi.mock(import("../ask.ts"), async (original) => ({ ...(await original()), ask: vi.fn() }));
vi.mock(import("../record.ts"), async (original) => ({ ...(await original()), useRecord: vi.fn() }));

const PIANO = {
  id: "01M6AFACT0PIAN0GRADE8NNNNN",
  path: "facts/piano-grade-8.md",
  raw: "---\nid: 01M6AFACT0PIAN0GRADE8NNNNN\ntype: Fact\ntitle: Grade 8 piano, distinction\n---\nPassed.\n",
};
const items: ProposalItem["items"] = [
  { noteId: PIANO.id, path: PIANO.path, baseRev: 3, class: "normal", patch: { fields: {} } },
];
const change = (id: string): ProposalItem => ({
  id,
  kind: "change",
  by: "Claude",
  from: "connection:claude",
  autoApplyAt: null,
  items,
});
const PLAN = { approvalId: "plan-1", planHash: "h", items, from: "Claude", by: "agent", at: 1, stale: false };
const COMPANIES = {
  companies: [
    { id: "acme", name: "Acme Robotics", role: "owner", waiting: 2 },
    { id: "globex", name: "Globex", role: "viewer", waiting: 0 },
  ],
  invites: [{ id: "inv-1", company: "Initech", role: "editor", expiresAt: 1 }],
};

function withRecord(notes: ReadonlyArray<typeof PIANO>, proposals: ReadonlyArray<ProposalItem>) {
  const { client } = tab(...notes);
  vi.mocked(useRecord).mockReturnValue({
    client,
    status: "live",
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals,
  });
  return client;
}
const answers = (approvals: ReadonlyArray<typeof PLAN>, companies: object) =>
  vi.mocked(ask).mockImplementation(async (path, _init, decode) => {
    const value = decode?.(path === "/api/approvals" ? { approvals } : companies);
    return value === undefined ? { kind: "offline" } : { kind: "ok", value };
  });

beforeEach(() => answers([], { companies: [], invites: [] }));

const both = (
  <>
    <NeedsPlace here={false} />
    <Today />
  </>
);

it("counts what waits for an answer wherever it is decided, and has all of it on one page", async () => {
  withRecord([PIANO], [change("a"), change("b")]);
  answers([PLAN], COMPANIES);
  await using screen = await render(both);
  // One approval, two proposals, one invite and two at a company. Checking a value can wait, so it isn't counted.
  await expect
    .element(screen.getByRole("link", { name: "Needs you: 6 waiting" }))
    .toHaveAttribute("href", "/today");
  await expect.element(screen.getByRole("heading", { name: "Waiting for your answer 6" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Approve with your passkey" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Accept both" })).toBeVisible();
  for (const [name, href] of [
    ["Invite to Initech", "/join?invite=inv-1"],
    ["2 at Acme Robotics", "/c/acme"],
  ] as const) {
    const line = screen.getByText(name).element().parentElement;
    expect(line?.querySelector("a")?.getAttribute("href")).toBe(href);
  }
  await expect.element(screen.getByRole("button", { name: /^Check the rest when you like 1/ })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: /Globex/ })).not.toBeInTheDocument();
});

it("stops counting an approval as soon as the record says it's settled", async () => {
  withRecord([], []);
  answers([PLAN], { companies: [], invites: [] });
  await using screen = await render(both);
  await expect.element(screen.getByRole("link", { name: "Needs you: 1 waiting" })).toBeVisible();
  answers([], { companies: [], invites: [] });
  await loadPlans();
  await expect.element(screen.getByRole("link", { name: "Needs you", exact: true })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Nothing needs you." })).toBeVisible();
});

it("leads to an edit the record turned down, which only its own note used to say", async () => {
  const client = withRecord([PIANO], []);
  client.state.blocked.set(PIANO.id, [
    { change: { kind: "delete", base: 3 }, reason: "This note is too long" },
  ]);
  await using screen = await render(both);
  await expect.element(screen.getByText("1 edit not saved")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "See it" }))
    .toHaveAttribute("href", `/n/${PIANO.id}`);
});
