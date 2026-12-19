import type { DeletedNote } from "@brainiac/core";
import { Toaster } from "@yusufceng1z/ding-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import { IELTS_2025, IELTS_2026, tab } from "../../test/tab.ts";
import { api, loadDeleted, useRecord } from "../record.ts";
import { DeleteNote } from "./DeleteNote.tsx";
import { FilePane } from "./FilePane.tsx";
import { RecentlyDeleted } from "./RecentlyDeleted.tsx";
import "../styles.css";

vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  api: vi.fn(),
  loadDeleted: vi.fn(),
  useRecord: vi.fn(),
}));

it("confirms the named note and attachment before queuing a sensitive delete by revision", async () => {
  const { client } = tab(IELTS_2026);
  client.state.remote.set(IELTS_2026.id, { ...IELTS_2026, rev: 3, class: "sensitive" });
  await using screen = await render(
    <DeleteNote
      client={client}
      noteId={IELTS_2026.id}
      title="IELTS"
      details={{ linkedFile: "report.pdf" }}
      online
    />,
  );
  const trigger = screen.getByRole("button", { name: "Delete" });
  await userEvent.click(trigger);
  const dialog = page.getByRole("alertdialog", { name: "Delete IELTS?" });
  await expect
    .element(dialog.getByRole("paragraph"))
    .toHaveTextContent(
      "report.pdf is deleted when its last linked note is deleted. You can restore it from Recently deleted for 30 days.",
    );
  await expect.element(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(client.state.pending).toHaveLength(0);

  await userEvent.click(trigger);
  await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
  expect(client.state.pending.map(({ change }) => change)).toEqual([{ kind: "delete", base: 3 }]);
});

/** A sidecar note at `path` for the one uploaded report. */
const sidecar = (id: string, path: string) => ({
  id,
  path,
  raw: `---\nid: ${id}\ntype: Document\nfile: files/report.pdf\n---\n`,
});

it("a shared upload lets the person choose which linked note to delete", async () => {
  const first = sidecar(IELTS_2025.id, "documents/a.md");
  const second = sidecar(IELTS_2026.id, "documents/b.md");
  const { client } = tab(first, second);
  const sha256 = "a".repeat(64);
  vi.mocked(api).mockImplementation(async () => Response.json({ needsPasskey: true }, { status: 403 }));
  const record = {
    client,
    status: "live",
    manifest: null,
    files: [
      {
        sha256,
        path: "documents/files/report.pdf",
        name: "report.pdf",
        mime: "application/pdf",
        bytes: 1024,
        class: "unclassified",
        kind: null,
        checks: "unreadable",
        findings: [],
        confirmed: false,
        shared: false,
      },
    ],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  } satisfies ReturnType<typeof useRecord>;
  vi.mocked(useRecord).mockReturnValue(record);
  await using screen = await render(<FilePane fileId={sha256} />);
  const unlock = screen.getByRole("button", { name: "Check with your passkey" });
  await expect.element(unlock).toBeEnabled();
  await userEvent.fill(screen.getByLabelText("What is this file?"), "certificate");
  const confirm = screen.getByRole("button", { name: "Confirm kind" });
  await expect.element(confirm).toBeEnabled();
  vi.mocked(useRecord).mockReturnValue({ ...record, status: "offline" });
  await screen.rerender(<FilePane fileId={sha256} />);
  await expect.element(unlock).toBeDisabled();
  await expect.element(confirm).toBeDisabled();
  vi.mocked(useRecord).mockReturnValue(record);
  await screen.rerender(<FilePane fileId={sha256} />);
  await expect.element(unlock).toBeEnabled();
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Linked note" }), second.id);
  await userEvent.click(screen.getByRole("button", { name: "Delete note" }));
  const dialog = page.getByRole("alertdialog", { name: "Delete documents/b.md?" });
  await expect
    .element(dialog.getByText("report.pdf is deleted when its last linked note is deleted."))
    .toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Delete note" }));
  expect(client.state.pending[0]).toMatchObject({ noteId: second.id, change: { kind: "delete", base: 3 } });
  expect(client.working(first.id)).toBe(first.raw);
});

const deletedView = () => (
  <>
    <RecentlyDeleted />
    <Toaster />
  </>
);

it("offers a new name after a path conflict and removes the row once the note is live", async () => {
  const { client, push } = tab();
  const note: DeletedNote = {
    id: IELTS_2026.id,
    path: IELTS_2026.path,
    rev: 3,
    class: "sensitive",
    type: "TestScore",
    title: "IELTS",
    file: null,
    deletedAt: Date.now(),
    expiresAt: Date.now() + 86_400_000,
  };
  vi.mocked(useRecord).mockReturnValue({
    client,
    status: "live",
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });
  vi.mocked(loadDeleted).mockResolvedValue([note]);
  await using screen = await render(deletedView());
  await userEvent.click(screen.getByRole("button", { name: "Restore", exact: true }));
  const first = client.state.pending[0]!;
  expect(first.change).toEqual({ kind: "restore", rev: 3 });
  const path = "facts/tests/ielts-2026-11-restored-1.md";
  client.receive({
    type: "result",
    clientId: client.state.clientId,
    clientSeq: first.clientSeq,
    changeId: first.changeId,
    ok: false,
    restoreFailure: { path, rename: 1 },
  });
  await screen.rerender(deletedView());
  await expect.element(screen.getByText(path, { exact: true })).toBeVisible();
  await expect.element(page.getByText("Restored IELTS", { exact: true }).first()).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Restore with new name" }));
  expect(client.state.pending[0]?.change).toEqual({ kind: "restore", rev: 3, rename: 1 });

  const retry = client.state.pending[0]!;
  client.receive({
    type: "result",
    clientId: client.state.clientId,
    clientSeq: retry.clientSeq,
    changeId: retry.changeId,
    ok: true,
    rev: 4,
  });
  push({ ...IELTS_2026, path }, IELTS_2026.raw);
  await screen.rerender(deletedView());
  await expect.element(page.getByText("Restored IELTS", { exact: true }).first()).toBeInTheDocument();
  await expect.element(screen.getByText("Nothing to restore.")).toBeVisible();
});
