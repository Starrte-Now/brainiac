// NotePrivacy shows why a sensitive note is sensitive, warns about sensitive notes quoting it, runs the passkey
// approval flow to make it normal, drops a stale plan when the note moves on, and makes normal notes sensitive
// without fetching privacy details.
import type { PlanItem } from "@brainiac/core";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import { approvePlan } from "../approve.ts";
import { api, useRecord } from "../record.ts";
import { NotePrivacy } from "./NotePrivacy.tsx";
import type { NotePrivacyView } from "./NotePrivacy.tsx";
import "../styles.css";

vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  api: vi.fn(),
  useRecord: vi.fn(),
}));
vi.mock(import("../approve.ts"), async (original) => ({
  ...(await original()),
  approvePlan: vi.fn(),
}));

const NOTE = "01M6AGSCW0VCVQ4638KZVD05RK";
const DRAFT = "01M6AM78G0STS7TB29G7A10CV2";

const PLAN: Array<PlanItem> = [
  {
    noteId: NOTE,
    baseRev: 2,
    path: "facts/roles/acme-intern-2025.md",
    class: "normal",
    patch: { fields: {}, class: { before: "sensitive", after: "normal" } },
  },
];

const live = {
  status: "live",
  client: undefined,
  manifest: null,
  files: [],
  filesLoaded: true,
  schemaLoaded: true,
  proposals: [],
} satisfies ReturnType<typeof useRecord>;

beforeEach(() => {
  vi.mocked(useRecord).mockReturnValue(live);
  vi.mocked(api).mockReset();
  vi.mocked(approvePlan).mockReset();
});

it("shows why a note is sensitive, warns about quoting notes, and loosens it after passkey approval", async () => {
  const view: NotePrivacyView = {
    class: "sensitive",
    folder: null,
    type: null,
    gradeFields: ["grade"],
    quotes: [],
    quotedBy: [{ id: DRAFT, path: "applications/tum/cv-v2.md", title: "CV v2" }],
  };
  vi.mocked(api)
    .mockResolvedValueOnce(Response.json(view))
    .mockResolvedValueOnce(
      Response.json({ needsApproval: true, planHash: "hash-1", items: PLAN }, { status: 409 }),
    )
    .mockResolvedValueOnce(Response.json({ rev: 3 }));
  vi.mocked(approvePlan).mockResolvedValueOnce({ approvalId: "apr-1" });

  await using screen = await render(
    <NotePrivacy noteId={NOTE} noteClass="sensitive" rev={2} hasFile={false} online />,
  );

  await expect.element(screen.getByText(/Holds grade field/)).toBeVisible();
  await expect.element(screen.getByText("grade")).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "CV v2" })).toBeVisible();
  await expect.element(screen.getByText(/stays sensitive until you loosen it too/)).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Make normal" }));
  await expect.element(screen.getByRole("button", { name: "Approve with your passkey" })).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Approve with your passkey" }));
  await vi.waitFor(() => {
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      `/api/notes/${NOTE}/classify`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ class: "normal", baseRev: 2, approvalId: "apr-1" }),
      }),
    );
  });
  await expect
    .element(screen.getByRole("button", { name: "Approve with your passkey" }))
    .not.toBeInTheDocument();
});

it("drops a waiting approval plan if the note moves to a newer revision, keeping its reasons while they reload", async () => {
  const view: NotePrivacyView = {
    class: "sensitive",
    folder: "facts/tests",
    type: null,
    gradeFields: [],
    quotes: [],
    quotedBy: [],
  };
  vi.mocked(api)
    .mockResolvedValueOnce(Response.json(view))
    .mockResolvedValueOnce(
      Response.json({ needsApproval: true, planHash: "hash-1", items: PLAN }, { status: 409 }),
    )
    // The next revision's reasons are still on their way.
    .mockReturnValueOnce(new Promise(() => {}));

  await using screen = await render(
    <NotePrivacy noteId={NOTE} noteClass="sensitive" rev={2} hasFile={false} online />,
  );
  await expect.element(screen.getByText(/facts\/tests\//)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Make normal" }));
  await expect.element(screen.getByRole("button", { name: "Approve with your passkey" })).toBeVisible();

  await screen.rerender(<NotePrivacy noteId={NOTE} noteClass="sensitive" rev={3} hasFile={false} online />);
  await expect
    .element(screen.getByRole("button", { name: "Approve with your passkey" }))
    .not.toBeInTheDocument();
  await vi.waitFor(() => expect(vi.mocked(api)).toHaveBeenCalledTimes(3));
  await expect.element(screen.getByText(/facts\/tests\//)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Make normal" })).toBeEnabled();
});

it("renders Make sensitive on a normal note without fetching privacy details", async () => {
  vi.mocked(api).mockResolvedValueOnce(Response.json({ rev: 4 }));
  await using screen = await render(
    <NotePrivacy noteId={NOTE} noteClass="normal" rev={3} hasFile={false} online />,
  );
  await expect.element(screen.getByRole("button", { name: "Make sensitive" })).toBeVisible();
  expect(vi.mocked(api)).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Make sensitive" }));
  await vi.waitFor(() => {
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      `/api/notes/${NOTE}/classify`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ class: "sensitive", baseRev: 3 }),
      }),
    );
  });
});

it("disables Make normal until privacy details load, and lets the person retry a failed load", async () => {
  const view: NotePrivacyView = {
    class: "sensitive",
    folder: null,
    type: "Education",
    gradeFields: ["cgpa"],
    quotes: [],
    quotedBy: [],
  };
  vi.mocked(api)
    .mockResolvedValueOnce(new Response("boom", { status: 500 }))
    .mockResolvedValueOnce(Response.json(view));

  await using screen = await render(
    <NotePrivacy noteId={NOTE} noteClass="sensitive" rev={2} hasFile={false} online />,
  );
  await expect.element(screen.getByText("Privacy details couldn't load.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Make normal" })).toBeDisabled();

  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  await expect.element(screen.getByText("Education notes are sensitive.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Make normal" })).toBeEnabled();
});

it("shows the approval plan when Make sensitive needs passkey approval", async () => {
  const tightenPlan: Array<PlanItem> = [
    {
      noteId: NOTE,
      baseRev: 3,
      path: "facts/roles/acme-intern-2025.md",
      class: "sensitive",
      patch: { fields: {}, class: { before: "normal", after: "sensitive" } },
    },
  ];
  vi.mocked(api)
    .mockResolvedValueOnce(
      Response.json({ needsApproval: true, planHash: "hash-bulk", items: tightenPlan }, { status: 409 }),
    )
    .mockResolvedValueOnce(Response.json({ rev: 4 }));
  vi.mocked(approvePlan).mockResolvedValueOnce({ approvalId: "apr-bulk" });

  await using screen = await render(
    <NotePrivacy noteId={NOTE} noteClass="normal" rev={3} hasFile={false} online />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Make sensitive" }));
  await expect.element(screen.getByRole("button", { name: "Approve with your passkey" })).toBeVisible();

  vi.mocked(useRecord).mockReturnValue({ ...live, status: "offline" });
  await screen.rerender(
    <NotePrivacy noteId={NOTE} noteClass="normal" rev={3} hasFile={false} online={false} />,
  );
  await expect.element(screen.getByRole("button", { name: "Approve with your passkey" })).toBeDisabled();
  vi.mocked(useRecord).mockReturnValue(live);
  await screen.rerender(<NotePrivacy noteId={NOTE} noteClass="normal" rev={3} hasFile={false} online />);
  await userEvent.click(screen.getByRole("button", { name: "Approve with your passkey" }));
  await vi.waitFor(() => {
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      `/api/notes/${NOTE}/classify`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ class: "sensitive", baseRev: 3, approvalId: "apr-bulk" }),
      }),
    );
  });
});
