import { toast, Toasts } from "../toast.tsx";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { api, loadProposals, useRecord } from "../record.ts";
import type { ProposalItem } from "../record.ts";
import { Today } from "./Today.tsx";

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
    <Today />
    <Toasts />
  </>
);

beforeEach(() => vi.clearAllMocks());

/** Answers one path as told, and says nothing else waits. */
const answering = (path: string, ...answers: ReadonlyArray<object | Error>) => {
  const left = [...answers];
  vi.mocked(api).mockImplementation(async (asked) => {
    if (asked !== path)
      return Response.json({ approvals: [], companies: [], invites: [], undone: 2, left: 0 });
    const next = left.shift();
    if (next instanceof Error) throw next;
    return Response.json(next);
  });
};
const sent = (path: string) => vi.mocked(api).mock.calls.filter(([asked]) => asked === path);
const ACCEPT = "/api/proposals/accept";

const LAPTOP = [suggested("a", "MacBook", "Dean's List"), suggested("b", "MacBook", "Best Thesis")];
const CLAUDE = suggested("c", "Claude", "Grade 8 piano");

// One stays while the pointer rests on it, as a test leaves it.
afterEach(() => toast.clear());

it("accepts everything from one place in one go, and nothing another suggested", async () => {
  showing([...LAPTOP, CLAUDE]);
  answering(ACCEPT, { accepted: 2, left: [], runs: [] });
  await using screen = await render(page);
  await expect.element(screen.getByRole("heading", { name: "From MacBook" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "From Claude" })).toBeVisible();
  await screen.getByRole("button", { name: "Accept both" }).click();
  await expect.element(screen.getByText("2 accepted")).toBeVisible();
  expect(sent(ACCEPT).map(([, init]) => init?.body)).toEqual([JSON.stringify({ ids: ["a", "b"] })]);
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
  answering(ACCEPT, { accepted: 2, left: [], runs: ["r1", "r2"] });
  await using screen = await render(page);
  await expect.element(screen.getByText("Just arrived \u2192 Education")).toBeVisible();
  await expect.element(screen.getByText("Just arrived \u2192 Tum msc")).toBeVisible();
  await screen.getByRole("button", { name: "Accept both" }).click();
  await screen.getByRole("button", { name: "Undo" }).click();
  await expect.element(screen.getByText("Undone. Everything is as it was.").first()).toBeVisible();
  expect(sent("/api/proposals/undo").map(([, init]) => init?.body)).toEqual([
    JSON.stringify({ runs: ["r1", "r2"] }),
  ]);
});

it("opens what stayed and says why, and each line says what it would do before it's pressed", async () => {
  showing(LAPTOP);
  const why = "This changes a value you verified, so accept it on its own with your passkey.";
  answering(ACCEPT, { accepted: 0, left: [{ id: "b", why }], runs: [] });
  await using screen = await render(page);
  const thesis = screen.getByRole("button", { name: /^Best Thesis Adds an award, 12 June 2025$/ });
  await expect.element(thesis).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByRole("button", { name: "Accept Best Thesis" })).toBeVisible();
  await screen.getByRole("button", { name: "Accept both" }).click();
  await expect.element(screen.getByText(why)).toBeVisible();
  await expect.element(thesis).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("0 accepted, 1 still need you")).toBeVisible();
});

it("says what an edit changes a value from and to, and shows a lone suggestion in full", async () => {
  const [created] = LAPTOP[0]?.items ?? [];
  if (!created) throw new Error("no item");
  const patch = { fields: { cgpa: { before: 3.6, after: 3.82 } } };
  showing([
    suggested("g", "Claude", "", { items: [{ ...created, path: "facts/bsc.md", baseRev: 2, patch }] }),
  ]);
  await using screen = await render(page);
  await expect
    .element(screen.getByRole("button", { name: /^bsc\.md CGPA: 3\.6 \u2192 3\.82$/ }))
    .toHaveAttribute("aria-expanded", "true");
});

it("keeps a conflict out of every group, and a lost connection says the rest still wait", async () => {
  showing([suggested("x", "MacBook", "Two versions", { kind: "conflict" }), ...LAPTOP]);
  answering(ACCEPT, new TypeError("offline"));
  await using screen = await render(page);
  await expect.element(screen.getByRole("button", { name: "Use the new one" })).toBeVisible();
  await screen.getByRole("button", { name: "Accept both" }).click();
  await expect.element(screen.getByText("You're offline, so these still wait.")).toBeVisible();
});

it("can't be pressed offline", async () => {
  showing(LAPTOP, "offline");
  await using screen = await render(page);
  await expect.element(screen.getByRole("button", { name: "Accept both" })).toBeDisabled();
});

it("never puts two senders in one group because they share a name, and says which is which", async () => {
  const other = { from: "connection:zz99" };
  showing([...LAPTOP, suggested("d", "MacBook", "One", other), suggested("e", "MacBook", "Two", other)]);
  await using screen = await render(page);
  await expect.element(screen.getByRole("heading", { name: "From MacBook (Book)" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "From MacBook (zz99)" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Accept both" }).elements()).toHaveLength(2);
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
