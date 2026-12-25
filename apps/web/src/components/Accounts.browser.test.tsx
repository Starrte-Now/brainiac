import { afterEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import type { Auth, SignedIn } from "../kipi-auth.d.ts";
import { letGo } from "../record.ts";
import { Accounts } from "./Accounts.tsx";

vi.mock(import("../record.ts"), async (original) => ({ ...(await original()), letGo: vi.fn() }));

const NADIA: SignedIn = {
  session: "s1",
  user: "u1",
  name: "Nadia Karim",
  email: "nadia.karim@example.edu",
  current: true,
};
const FAMILY = { ...NADIA, session: "s2", user: "u2", name: "", email: "karim@example.org", current: false };

function signedIn(list: ReadonlyArray<SignedIn>, canAdd = true) {
  // Neither answers, as a real one leaves the page.
  const use = vi.fn<Auth["use"]>(() => new Promise(() => {}));
  const leave = vi.fn<Auth["leave"]>(() => new Promise(() => {}));
  globalThis.kipiAuth = {
    fresh: async () => {},
    passkey: async () => false,
    accounts: async () => ({ list, canAdd }),
    use,
    leave,
  };
  return { use, leave };
}
afterEach(() => {
  globalThis.kipiAuth = undefined;
  vi.clearAllMocks();
});

it("shows one account's initial alone, and its name once there are two", async () => {
  signedIn([NADIA]);
  await using screen = await render(<Accounts phone={false} />);
  const corner = screen.getByRole("button", { name: "Nadia Karim, account" });
  await expect.element(corner).toHaveTextContent("N");
  await expect.element(screen.getByText("Nadia Karim")).not.toBeInTheDocument();
  signedIn([NADIA, FAMILY]);
  await using again = await render(<Accounts phone={false} />);
  await expect.element(again.getByText("Nadia Karim")).toBeVisible();
});

it("lets go of the open record before it opens another", async () => {
  const { use } = signedIn([NADIA, FAMILY]);
  await using screen = await render(<Accounts phone={false} />);
  await screen.getByRole("button", { name: "Nadia Karim, account" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Add another account" })).toBeVisible();
  await page.getByRole("menuitem", { name: "karim@example.org" }).click();
  await vi.waitFor(() => expect(use).toHaveBeenCalledWith("s2"));
  expect(vi.mocked(letGo).mock.invocationCallOrder[0]).toBeLessThan(use.mock.invocationCallOrder[0] ?? 0);
});

it("signs out of the open account by name, and offers no other where only one can be kept", async () => {
  const { leave } = signedIn([NADIA], false);
  await using screen = await render(<Accounts phone={false} />);
  await screen.getByRole("button", { name: "Nadia Karim, account" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Account settings" })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Add another account" })).not.toBeInTheDocument();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await vi.waitFor(() => expect(leave).toHaveBeenCalled());
});

it("leads to the account page where nobody can be listed", async () => {
  await using screen = await render(<Accounts phone={false} />);
  await expect.element(screen.getByRole("link", { name: "Account" })).toHaveAttribute("href", "/account");
});

it("still leads to the account page beside a sign-in script that can't list accounts", async () => {
  signedIn([NADIA]);
  Reflect.deleteProperty(globalThis.kipiAuth ?? {}, "accounts");
  await using screen = await render(<Accounts phone={false} />);
  await expect.element(screen.getByRole("link", { name: "Account" })).toBeVisible();
});
