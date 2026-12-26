import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import type { HandoffView } from "../handoff.ts";
import { api, useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { AgentAccess } from "./AgentAccess.tsx";
import "../styles.css";

vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  api: vi.fn(),
  useRecord: vi.fn(),
}));

const NOTE = "01M6AGSCW0VCVQ4638KZVD05RK";
const file: FileItem = {
  sha256: "a".repeat(64),
  class: "sensitive",
  kind: "test-report",
  mime: "text/plain",
  bytes: 120,
  checks: "clean",
  findings: [],
  confirmed: true,
  path: "unorganized/files/upload.txt",
  name: null,
  shared: false,
};
const connection = {
  id: "c1",
  name: "claude.ai",
  connectedAt: Date.UTC(2026, 11, 5),
  lastUsed: null,
  sensitive: true,
  sees: true,
};
const view = (reading: "pending" | "done"): HandoffView => ({
  reach: { via: "text", confirmed: true, reading, pages: reading === "done" ? 1 : 0, whole: true },
  prompt: `In Kipi, get note ${NOTE} and read its file's text: it's a file I uploaded.`,
  connections: [connection],
});

const holding = (files: ReadonlyArray<FileItem>) =>
  vi.mocked(useRecord).mockReturnValue({
    client: undefined,
    status: "live",
    manifest: null,
    files,
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });

it("shows the reading done when the notice's answer lands before the older one", async () => {
  const first = Promise.withResolvers<Response>();
  vi.mocked(api)
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(Response.json(view("done")));
  holding([file]);
  await using screen = await render(<AgentAccess noteId={NOTE} file={file} />);
  holding([{ ...file }]);
  await screen.rerender(<AgentAccess noteId={NOTE} file={file} />);
  await expect.element(screen.getByRole("button", { name: "Copy prompt" })).toBeVisible();
  first.resolve(Response.json(view("pending")));
  await first.promise;
  await expect.element(screen.getByRole("button", { name: "Copy prompt" })).toBeVisible();
  await expect.element(screen.getByText("Reading its text")).not.toBeInTheDocument();
});

it("asks again on every notice, so a reading that finishes after the page opened shows without a reload", async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(Response.json(view("pending")))
    .mockResolvedValueOnce(Response.json(view("done")));
  holding([file]);
  await using screen = await render(<AgentAccess noteId={NOTE} file={file} />);
  await expect.element(screen.getByText("Reading its text")).toBeVisible();
  holding([{ ...file }]);
  await screen.rerender(<AgentAccess noteId={NOTE} file={file} />);
  await expect.element(screen.getByRole("button", { name: "Copy prompt" })).toBeVisible();
});

it("withdraws access controls offline and reads current permissions on reconnect", async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(Response.json(view("done")))
    .mockResolvedValueOnce(Response.json({ ...view("done"), connections: [] }));
  holding([file]);
  const live = useRecord();
  await using screen = await render(<AgentAccess noteId={NOTE} file={file} />);
  const picker = screen.getByRole("combobox");
  await expect.element(picker).toBeVisible();
  vi.mocked(useRecord).mockReturnValue({ ...live, status: "offline" });
  await screen.rerender(<AgentAccess noteId={NOTE} file={file} />);
  await expect.element(picker).not.toBeInTheDocument();
  await expect.element(screen.getByText(/once you're online/)).toBeVisible();
  vi.mocked(useRecord).mockReturnValue(live);
  await screen.rerender(<AgentAccess noteId={NOTE} file={file} />);
  await expect.element(screen.getByRole("link", { name: "Connect Claude" })).toBeVisible();
});

it("says nothing of an AI to someone who has none, but that one could help", async () => {
  vi.mocked(api).mockResolvedValue(Response.json({ ...view("done"), connections: [] }));
  holding([file]);
  await using screen = await render(
    <AgentAccess noteId={NOTE} file={file}>
      <button type="button">Let your AI see it</button>
    </AgentAccess>,
  );
  await expect
    .element(screen.getByRole("link", { name: "Connect Claude" }))
    .toHaveAttribute("href", "/account#with-claude");
  await expect.element(screen.getByRole("button", { name: "Let your AI see it" })).not.toBeInTheDocument();
  await expect.element(screen.getByText("Text read")).not.toBeInTheDocument();
});
