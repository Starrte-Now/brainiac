import { afterEach, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import type { CompanyView } from "../companies.ts";
import { CompanyReminders } from "./CompanyReminders.tsx";
import "../styles.css";
import "../look.css";

const owner = (name: string) => ({ id: name, name, role: "owner" as const, joinedAt: 0 });
const view = (...owners: ReadonlyArray<string>): CompanyView => ({
  id: "acme",
  name: "Acme Robotics",
  role: "owner",
  members: [
    { ...owner("Priya Nair"), you: true },
    ...owners.map(owner),
    { ...owner("Tomas Berg"), role: "editor" },
  ],
  invites: [],
});

afterEach(() => vi.unstubAllGlobals());

it("says who gets the email, and changes only once the company has saved it", async () => {
  let on = true;
  let fails = true;
  vi.stubGlobal("fetch", async (_: unknown, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json({ on });
    if (fails)
      return Response.json({ error: "Your place in this company changed just now." }, { status: 403 });
    on = !on;
    return Response.json({ on });
  });
  await using screen = await render(<CompanyReminders view={view("Nadia Karim")} />);
  const said = screen.getByRole("switch", { name: /Goes to you and Nadia Karim\./ });
  await expect.element(said).toBeChecked();
  const thumb = said.element().firstElementChild?.getBoundingClientRect();
  expect(thumb?.width).toBe(thumb?.height);

  await said.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Your place in this company changed just now.");
  await expect.element(said).toBeChecked();

  fails = false;
  await said.click();
  await expect.element(said).not.toBeChecked();
  expect(screen.getByRole("alert").elements()).toEqual([]);
});

it("shows what another owner chose once the page loads the company again", async () => {
  let on = true;
  vi.stubGlobal("fetch", async () => Response.json({ on }));
  await using screen = await render(<CompanyReminders view={view("Nadia Karim")} />);
  await expect.element(screen.getByRole("switch")).toBeChecked();
  on = false;
  await screen.rerender(<CompanyReminders view={view("Nadia Karim")} />);
  await expect.element(screen.getByRole("switch")).not.toBeChecked();
});

it("keeps what was saved when the page asks again before the save is answered", async () => {
  const saving = Promise.withResolvers<Response>();
  const asking = Promise.withResolvers<Response>();
  let asks = 0;
  vi.stubGlobal("fetch", async (_: unknown, init?: RequestInit) => {
    if (init?.method === "POST") return saving.promise;
    return asks++ === 0 ? Response.json({ on: true }) : asking.promise;
  });
  await using screen = await render(<CompanyReminders view={view("Nadia Karim")} />);
  await screen.getByRole("switch").click();
  await screen.rerender(<CompanyReminders view={view("Nadia Karim")} />);
  saving.resolve(Response.json({ on: false }));
  await expect.element(screen.getByRole("switch")).not.toBeChecked();
  asking.resolve(Response.json({ on: true }));
  await expect.element(screen.getByRole("switch")).toBeEnabled();
  await expect.element(screen.getByRole("switch")).not.toBeChecked();
});

it("counts the owners once there are many", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ on: false }));
  await using screen = await render(
    <CompanyReminders view={view("Nadia Karim", "Lena Ortiz", "Sam Okafor")} />,
  );
  await expect.element(screen.getByRole("switch", { name: /Goes to all 4 owners\./ })).not.toBeChecked();
});
