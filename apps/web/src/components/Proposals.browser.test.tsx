import { Toaster } from "@yusufceng1z/ding-react";
import { beforeEach, expect, it, vi } from "vite-plus/test";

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
    <Toaster />
  </>
);

beforeEach(() => vi.clearAllMocks());

const LAPTOP = [suggested("a", "MacBook", "Dean's List"), suggested("b", "MacBook", "Best Thesis")];
const CLAUDE = suggested("c", "Claude", "Grade 8 piano");

it("accepts everything from one place in one go, and nothing another suggested", async () => {
  showing([...LAPTOP, CLAUDE]);
  vi.mocked(api).mockResolvedValue(Response.json({ accepted: 2, left: [] }));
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

it("opens what stayed and says why, and shows each change on a line of its own until it's pressed", async () => {
  showing(LAPTOP);
  const why = "This changes a value you verified, so accept it on its own with your passkey.";
  vi.mocked(api).mockResolvedValue(Response.json({ accepted: 0, left: [{ id: "b", why }] }));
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
  await expect.element(screen.getByText("You're offline, so the rest still wait.")).toBeVisible();
});

it("can't be pressed offline", async () => {
  showing(LAPTOP, "offline");
  await using screen = await render(page);
  await expect.element(screen.getByRole("button", { name: "Accept all 2" })).toBeDisabled();
});
