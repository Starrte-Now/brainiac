import { beforeEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../styles.css";
import "../look.css";
import { render } from "../../test/render.tsx";
import { IELTS_2026, tab } from "../../test/tab.ts";
import { useRecord } from "../record.ts";
import { Overview } from "./Overview.tsx";

const agent = vi.hoisted(() => ({ connected: false }));

vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  api: async () => Response.json({ connected: agent.connected }),
  remembered: () => "nadia",
  useRecord: vi.fn(),
}));

const withNotes = (...notes: ReadonlyArray<typeof IELTS_2026>) =>
  void vi.mocked(useRecord).mockReturnValue({
    status: "live",
    client: tab(...notes).client,
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });
const offer = () => page.getByRole("region", { name: "Let Claude use it." });

beforeEach(() => {
  localStorage.clear();
  agent.connected = false;
});

it("says what Kipi is for to someone with nothing in it, and gives one thing to do", async () => {
  withNotes();
  await using screen = await render(<Overview />);
  await expect
    .element(screen.getByRole("heading", { level: 1 }))
    .toHaveTextContent("Keep what every form asks for.");
  await expect.element(screen.getByText("Add files")).toBeVisible();
  // Asking an empty record anything, or reading it with an AI, comes later.
  await expect.element(screen.getByRole("button", { name: /^What do you need/ })).not.toBeInTheDocument();
  await expect.element(offer()).not.toBeInTheDocument();
  await screen.getByRole("link", { name: "Type one in" }).click();
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe("/new"));
});

it("offers to connect Claude once something is kept, until an AI has read it", async () => {
  withNotes(IELTS_2026);
  await using screen = await render(<Overview />);
  await expect.element(offer()).toBeVisible();
  await expect
    .element(offer().getByRole("link", { name: "Connect Claude" }))
    .toHaveAttribute("href", "/account#with-claude");
  // They come back from connecting it, in another tab.
  agent.connected = true;
  dispatchEvent(new Event("focus"));
  await expect.element(offer()).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /^Study/ })).toBeVisible();
});

it("isn't offered again on this device once it's put off, even where nothing can be stored", async () => {
  withNotes(IELTS_2026);
  const store = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  {
    await using _screen = await render(<Overview />);
    await offer().getByRole("button", { name: "Later" }).click();
    await expect.element(offer()).not.toBeInTheDocument();
  }
  store.mockRestore();
  await using screen = await render(<Overview />);
  await expect.element(screen.getByRole("button", { name: /^Study/ })).toBeVisible();
  await expect.element(offer()).not.toBeInTheDocument();
});

it("leaves room for what forms ask, for as long as it isn't there", async () => {
  withNotes(IELTS_2026);
  await using screen = await render(<Overview />);
  const slots = screen.getByRole("region", { name: "Worth adding next" });
  await expect
    .element(slots.getByRole("link", { name: /^CGPA/ }))
    .toHaveAttribute("href", "/new?kind=Education");
  await expect
    .element(slots.getByRole("link", { name: /^Passport/ }))
    .toHaveAttribute("href", "/secrets?add=true");
  await expect.element(slots.getByRole("link", { name: /^Test score/ })).not.toBeInTheDocument();
});
