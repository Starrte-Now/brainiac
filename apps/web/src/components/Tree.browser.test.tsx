import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../styles.css";
import "../look.css";
import type { NoteView } from "../record.ts";
import { render } from "../../test/render.tsx";
import { Tree } from "./Tree.tsx";

const note = (n: number, folder: string, title: string): NoteView => ({
  id: `01M6AF${String(n).padStart(20, "0")}`,
  path: `${folder}/${n}.md`,
  raw: "",
  class: "normal",
  data: { type: "Decision", title },
});
const NOTES = [
  ...Array.from({ length: 30 }, (_, n) => note(n, "decisions", `Decision ${n + 1}`)),
  note(40, "facts/tests", "IELTS Academic"),
];
const tree = <Tree files={[]} notes={NOTES} />;
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });

it("opens as it was left, folders and all", async () => {
  {
    await using screen = await render(tree);
    await expect.element(row("Decision 2")).toBeVisible();
    await expect.element(row("IELTS Academic")).not.toBeInTheDocument();
    await screen.getByText("Tests", { exact: true }).click();
    await expect.element(row("IELTS Academic")).toBeVisible();
    await screen.getByText("Decisions", { exact: true }).click();
    await expect.element(row("Decision 2")).not.toBeInTheDocument();
  }
  await using screen = await render(tree);
  await expect.element(screen.getByRole("tree")).toBeVisible();
  await expect.element(row("IELTS Academic")).toBeVisible();
  await expect.element(row("Decision 2")).not.toBeInTheDocument();
});

it("finds a note in a closed folder, and opening it goes there", async () => {
  await using screen = await render(tree);
  await userEvent.fill(page.getByRole("searchbox", { name: "Search folders" }), "decision 17");
  await expect.element(row("Decision 17")).toBeVisible();
  await expect.element(row("Decision 2")).not.toBeInTheDocument();
  await page
    .getByRole("link", { name: "Decision 17" })
    .or(row("Decision 17").getByText("Decision 17"))
    .first()
    .click();
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe(`/n/${NOTES[16]?.id}`));
});
