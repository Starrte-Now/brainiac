import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { useRecord } from "../record.ts";
import { JoinCompany, useInviteHere } from "./CompanyJoin.tsx";
import "../styles.css";

vi.mock(import("../record.ts"), async (original) => ({ ...(await original()), useRecord: vi.fn() }));

const NAMES: Readonly<Record<string, string>> = { one: "Acme Robotics", two: "Globex" };
const TOKEN = "t".repeat(43);

beforeEach(() => {
  vi.mocked(useRecord).mockReturnValue({
    client: undefined,
    status: "live",
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });
  vi.stubGlobal("fetch", async (_: unknown, init?: RequestInit) => {
    const claim: unknown = JSON.parse(typeof init?.body === "string" ? init.body : "null");
    const id = claim && typeof claim === "object" && "invite" in claim ? String(claim.invite) : "one";
    return Response.json({
      company: NAMES[id],
      role: "editor",
      email: `${id}@acme.example`,
      expiresAt: Date.now() + 1_000,
    });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const Page = ({ invite }: { readonly invite?: string }) => <JoinCompany claim={useInviteHere(invite)} />;

it("shows the invite chosen now, with its own address, when another was open", async () => {
  await using screen = await render(<Page invite="one" />);
  await expect.element(screen.getByRole("heading", { name: "Join Acme Robotics" })).toBeVisible();
  await screen.rerender(<Page invite="two" />);
  await expect.element(screen.getByRole("heading", { name: "Join Globex" })).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "work email, for forms about you" }))
    .toHaveValue("two@acme.example");
});

it("takes the secret out of the address at once, and keeps it through signing in", async () => {
  history.replaceState(history.state, "", `#${TOKEN}`);
  {
    await using screen = await render(<Page />);
    await expect.element(screen.getByRole("heading", { name: "Join Acme Robotics" })).toBeVisible();
    expect(location.hash).toBe("");
  }
  await using again = await render(<Page />);
  await expect.element(again.getByRole("heading", { name: "Join Acme Robotics" })).toBeVisible();
});
