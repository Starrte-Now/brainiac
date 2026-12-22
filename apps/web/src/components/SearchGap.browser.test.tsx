import { afterEach, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { MissingFromSearch, SearchGap } from "./SearchGap.tsx";
import "../styles.css";

const GRANT = {
  id: "01M6AFACT0GRANT0DEC1S10NNN",
  path: "facts/grant.md",
  title: "Grant decision",
  found: "nothing",
};

/** A record whose answer about search changes as the test says, and which counts the retries it was asked for. */
function record(first: { failed: ReadonlyArray<object>; pending: number }) {
  const state = { answer: first, retries: 0 };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (pathname === "/api/unindexed") return Response.json(state.answer);
    if (pathname !== `/api/notes/${GRANT.id}/reindex`) return new Response(null, { status: 404 });
    state.retries++;
    state.answer = { failed: [], pending: 1 };
    return Response.json({ retried: true });
  });
  return state;
}

afterEach(() => void vi.unstubAllGlobals());

it("names the notes search can't find on the overview, and nothing when it holds them all", async () => {
  record({ failed: [GRANT], pending: 2 });
  await using screen = await render(<MissingFromSearch online />);
  await expect.element(screen.getByText("Missing from search:", { exact: false })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Grant decision" })).toBeVisible();

  record({ failed: [], pending: 2 });
  await using fine = await render(<MissingFromSearch online />);
  await vi.waitFor(() => expect(fine.container.textContent).toBe(""));
});

it("retries once from the note, says it is running, and goes once search has the note", async () => {
  const state = record({ failed: [GRANT], pending: 0 });
  await using screen = await render(<SearchGap noteId={GRANT.id} online />);
  await expect.element(screen.getByText("Search can't find this note.")).toBeVisible();
  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.element(screen.getByText("Indexing this note again.", { exact: false })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  expect(state.retries).toBe(1);
  state.answer = { failed: [], pending: 0 };
  await expect.element(screen.getByRole("status"), { timeout: 5_000 }).not.toBeInTheDocument();
});

it("says when search still finds an older version, and asks nothing while offline", async () => {
  record({ failed: [{ ...GRANT, found: "older version" }], pending: 0 });
  await using screen = await render(<SearchGap noteId={GRANT.id} online />);
  await expect.element(screen.getByText("Search finds an older version of this note.")).toBeVisible();
  const asked = vi.fn();
  vi.stubGlobal("fetch", asked);
  await using offline = await render(<SearchGap noteId={GRANT.id} online={false} />);
  expect(offline.container.textContent).toBe("");
  expect(asked).not.toHaveBeenCalled();
});
