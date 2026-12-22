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
function record(first: { failed: ReadonlyArray<object>; pending: ReadonlyArray<string> }) {
  const state = { answer: first, retries: 0 };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (pathname === "/api/unindexed") return Response.json(state.answer);
    if (pathname !== `/api/notes/${GRANT.id}/reindex`) return new Response(null, { status: 404 });
    state.retries++;
    state.answer = { failed: [], pending: [GRANT.id, "another"] };
    return Response.json({ retried: true });
  });
  return state;
}

afterEach(() => void vi.unstubAllGlobals());

it("names the notes search can't find on the overview, and nothing when it holds them all", async () => {
  record({ failed: [GRANT], pending: ["another"] });
  await using screen = await render(<MissingFromSearch online />);
  await expect.element(screen.getByText("Missing from search:", { exact: false })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Grant decision" })).toBeVisible();

  record({ failed: [{ ...GRANT, found: "words" }], pending: ["another"] });
  const asked = vi.spyOn(globalThis, "fetch");
  await using fine = await render(<MissingFromSearch online />);
  await vi.waitFor(() => expect(asked).toHaveResolved());
  expect(fine.container.textContent).toBe("");
});

it("retries once from the note, says it is running, and goes once search has the note", async () => {
  const state = record({ failed: [GRANT], pending: [] });
  await using screen = await render(<SearchGap noteId={GRANT.id} online />);
  await expect.element(screen.getByText("Search can't find this note.")).toBeVisible();
  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.element(screen.getByText("Indexing this note again.", { exact: false })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  expect(state.retries).toBe(1);
  // Another note still being indexed keeps nothing on this one.
  state.answer = { failed: [], pending: ["another"] };
  await expect.element(screen.getByRole("status"), { timeout: 5_000 }).not.toBeInTheDocument();
});

it("keeps following a retry when the record doesn't answer right after it", async () => {
  const state = record({ failed: [GRANT], pending: [] });
  await using screen = await render(<SearchGap noteId={GRANT.id} online />);
  const answering = globalThis.fetch;
  let down = 1;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
    (input instanceof Request ? input.url : String(input)).includes("/api/unindexed") && down-- > 0
      ? new Response(null, { status: 503 })
      : answering(input),
  );
  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.element(screen.getByText("Indexing this note again.", { exact: false })).toBeVisible();
  state.answer = { failed: [], pending: [] };
  await expect.element(screen.getByRole("status"), { timeout: 5_000 }).not.toBeInTheDocument();
});

it("waits for a slow answer instead of asking over it", async () => {
  const state = record({ failed: [GRANT], pending: [] });
  await using screen = await render(<SearchGap noteId={GRANT.id} online />);
  await expect.element(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  screen.container.querySelector("button")?.click();
  await vi.waitFor(() => expect(screen.container.textContent).toContain("Indexing this note again."));
  state.answer = { failed: [], pending: [] };
  const answering = globalThis.fetch;
  const slow = Promise.withResolvers<void>();
  const asked: Array<AbortSignal | null | undefined> = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(init?.signal);
    await slow.promise;
    return answering(input);
  });
  await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
  await vi.advanceTimersByTimeAsync(3_000);
  await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0));
  await vi.advanceTimersByTimeAsync(20_000);
  vi.useRealTimers();
  expect(asked.map((signal) => signal?.aborted)).toEqual([false]);
  slow.resolve();
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
});

it("says when search finds a note by its words alone, and asks nothing while offline", async () => {
  record({ failed: [{ ...GRANT, found: "words" }], pending: [] });
  await using screen = await render(<SearchGap noteId={GRANT.id} online />);
  await expect
    .element(screen.getByText("Search finds this note by its words, but may miss some of its meaning."))
    .toBeVisible();
  const asked = vi.fn();
  vi.stubGlobal("fetch", asked);
  await using offline = await render(<SearchGap noteId={GRANT.id} online={false} />);
  expect(offline.container.textContent).toBe("");
  expect(asked).not.toHaveBeenCalled();
});
