import { toast, Toasts } from "../toast.tsx";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { api, loadProposals, useRecord } from "../record.ts";
import type { ProposalItem } from "../record.ts";
import { Proposals } from "./Proposals.tsx";

vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  api: vi.fn(),
  loadProposals: vi.fn(),
  useRecord: vi.fn(),
}));

const suggested = (
  id: string,
  by: string,
  title: string,
  more: Partial<ProposalItem> = {},
): ProposalItem => ({
  id,
  kind: "change",
  by,
  from: `connection:${by}`,
  autoApplyAt: null,
  items: [
    {
      noteId: id,
      path: `facts/${id}.md`,
      baseRev: 0,
      class: "normal",
      patch: { fields: { type: { after: "Award" }, title: { after: title }, date: { after: "2025-06-12" } } },
    },
  ],
  ...more,
});

const showing = (proposals: ReadonlyArray<ProposalItem>, status: "live" | "offline" = "live") =>
  vi.mocked(useRecord).mockReturnValue({
    client: tab().client,
    status,
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals,
  });
const page = (
  <>
    <Proposals />
    <Toasts />
  </>
);

beforeEach(() => vi.clearAllMocks());

const LAPTOP = [suggested("a", "MacBook", "Dean's List"), suggested("b", "MacBook", "Best Thesis")];
const CLAUDE = suggested("c", "Claude", "Grade 8 piano");

// One stays while the pointer rests on it, as a test leaves it.
afterEach(() => toast.clear());

it("accepts everything from one place in one go, and nothing another suggested", async () => {
  showing([...LAPTOP, CLAUDE]);
  vi.mocked(api).mockResolvedValue(Response.json({ accepted: 2, left: [], runs: [] }));
  await using screen = await render(page);
  await expect.element(screen.getByRole("heading", { name: "MacBook" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Claude" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Accept all 2" }).click();
  await expect.element(screen.getByText("2 accepted")).toBeVisible();
  expect(vi.mocked(api).mock.calls).toHaveLength(1);
  const [path, init] = vi.mocked(api).mock.calls[0] ?? [];
  expect([path, init?.body]).toEqual(["/api/proposals/accept", JSON.stringify({ ids: ["a", "b"] })]);
  expect(vi.mocked(loadProposals)).toHaveBeenCalled();
});

const filed = (id: string, title: string, after: string) =>
  suggested(id, "Claude", title, {
    items: [
      {
        noteId: id,
        path: `unorganized/${id}.md`,
        baseRev: 1,
        class: "normal",
        patch: { fields: {}, path: { before: `unorganized/${id}.md`, after } },
      },
    ],
  });

it("says where each file goes, and takes them all back with one press", async () => {
  showing([
    filed("a", "Transcript", "facts/education/transcript.md"),
    filed("b", "Statement", "applications/tum-msc/statement.md"),
  ]);
  vi.mocked(api)
    .mockResolvedValueOnce(Response.json({ accepted: 2, left: [], runs: ["r1", "r2"] }))
    .mockResolvedValueOnce(Response.json({ undone: 2, left: 0 }));
  await using screen = await render(page);
  await expect.element(screen.getByText("Wants to file 2 things")).toBeVisible();
  await expect.element(screen.getByText("Just arrived \u2192 Education")).toBeVisible();
  await expect.element(screen.getByText("Just arrived \u2192 Tum msc")).toBeVisible();
  await screen.getByRole("button", { name: "Accept all 2" }).click();
  await screen.getByRole("button", { name: "Undo" }).click();
  await expect.element(screen.getByText("Undone. Everything is as it was.").first()).toBeVisible();
  const [path, init] = vi.mocked(api).mock.calls[1] ?? [];
  expect([path, init?.body]).toEqual(["/api/proposals/undo", JSON.stringify({ runs: ["r1", "r2"] })]);
});

it("opens what stayed and says why, and shows each change on a line of its own until it's pressed", async () => {
  showing(LAPTOP);
  const why = "This changes a value you verified, so accept it on its own with your passkey.";
  vi.mocked(api).mockResolvedValue(Response.json({ accepted: 0, left: [{ id: "b", why }], runs: [] }));
  await using screen = await render(page);
  await expect.element(screen.getByRole("button", { name: "Accept", exact: true })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /Dean's List/ }).click();
  await expect.element(screen.getByRole("button", { name: "Accept", exact: true })).toBeVisible();
  await screen.getByRole("button", { name: /Dean's List/ }).click();
  await screen.getByRole("button", { name: "Accept all 2" }).click();
  await expect.element(screen.getByText(why)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Best Thesis/ }))
    .toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("0 accepted, 1 still need you")).toBeVisible();
});

it("keeps a conflict out of every group, and a lost connection says the rest still wait", async () => {
  showing([suggested("x", "MacBook", "Two versions", { kind: "conflict" }), ...LAPTOP]);
  vi.mocked(api).mockRejectedValue(new TypeError("offline"));
  await using screen = await render(page);
  await expect.element(screen.getByRole("button", { name: "Use this version" })).toBeVisible();
  await screen.getByRole("button", { name: "Accept all 2" }).click();
  await expect.element(screen.getByText("You're offline, so these still wait.")).toBeVisible();
});

it("can't be pressed offline", async () => {
  showing(LAPTOP, "offline");
  await using screen = await render(page);
  await expect.element(screen.getByRole("button", { name: "Accept all 2" })).toBeDisabled();
});

it("never puts two senders in one group because they share a name, and says which is which", async () => {
  const other = { from: "connection:zz99" };
  showing([...LAPTOP, suggested("d", "MacBook", "One", other), suggested("e", "MacBook", "Two", other)]);
  await using screen = await render(page);
  await expect.element(screen.getByRole("heading", { name: "MacBook (Book)" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "MacBook (zz99)" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Accept all 2" }).elements()).toHaveLength(2);
});

it("names a change to several notes by the most it does, not by its first note", async () => {
  const [created] = LAPTOP[0]?.items ?? [];
  if (!created) throw new Error("no item");
  const deleting = {
    ...created,
    noteId: "old",
    path: "facts/old.md",
    baseRev: 3,
    patch: { fields: {}, live: { before: true, after: false } },
  };
  showing([suggested("f", "MacBook", "Harmless", { items: [created, deleting] }), ...LAPTOP]);
  await using screen = await render(page);
  await expect.element(screen.getByRole("button", { name: /^Delete old\.md and 1 more/ })).toBeVisible();
});
