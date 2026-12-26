import type { Page } from "playwright";

import type { Another, Scenario } from "./scenario.ts";

const COMPANY = "Acme Robotics";

const group = (page: Page, title: string) =>
  page.locator("section.group").filter({ has: page.getByRole("heading", { name: title }) });

const add = async (page: Page, to: string, name: string, fields: Readonly<Record<string, string>>) => {
  await page.getByRole("button", { name: `Add to ${to}` }).click();
  const form = group(page, to).locator("form");
  await form.getByLabel("name *", { exact: true }).fill(name);
  const { status, ...typed } = fields;
  if (status) {
    await form.getByRole("combobox", { name: "status" }).click();
    await form.getByRole("option", { name: status, exact: true }).click();
  }
  for (const [label, value] of Object.entries(typed))
    await form.getByLabel(label, { exact: true }).fill(value);
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await form.waitFor({ state: "detached" });
};

/** Until the record has it: the toast from an earlier save can still be on screen, saying the same. */
const save = async (page: Page) => {
  const saved = page.waitForResponse(
    (res) => res.request().method() === "POST" && /\/record\/notes\/\w+$/.test(new URL(res.url()).pathname),
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  if (!(await saved).ok()) throw new Error(`The save answered ${(await saved).status()}.`);
};

let link = "";
let nadia: Another | undefined;
const second = () => {
  if (!nadia) throw new Error("Nobody was invited yet.");
  return nadia;
};

export default {
  empty: true,
  next: "/",
  steps: [
    {
      name: "she starts a company from her corner, and it opens as a record of its own",
      run: async (page) => {
        await page.getByRole("button", { name: "Account" }).click();
        await page.getByRole("menuitem", { name: "Start a company" }).click();
        await page.getByLabel("company name *").fill(COMPANY);
        await page.getByLabel("your name *").fill("Priya Nair");
        await page.getByLabel("work email, for forms about you").fill("priya@acme.example");
        await page.getByRole("button", { name: "Start it" }).click();
        await page.getByRole("heading", { level: 1, name: COMPANY }).waitFor();
        await page.getByRole("button", { name: "Account" }).click();
        await page.getByRole("menuitem", { name: COMPANY }).waitFor();
        await page.keyboard.press("Escape");
      },
    },
    {
      name: "she says which address is for applications",
      run: async (page) => {
        await add(page, "Emails for forms", "Applications", {
          "email *": "apply@acme.example",
          "use for": "applications, general",
        });
        await group(page, "Emails for forms").getByText("apply@acme.example").waitFor();
        await add(page, "Funding", "Seed round", { status: "raising", amount: "EUR 250,000" });
        await group(page, "Funding").getByText("owners only").waitFor();
      },
    },
    {
      name: "she invites an editor with her passkey, and gets a link to send",
      run: async (page) => {
        await page.getByRole("link", { name: /^People/ }).click();
        await page.getByLabel("their email").fill("nadia@acme.example");
        await page.getByRole("button", { name: "Invite with your passkey" }).click();
        link = (await page.locator(".company-ask code").textContent()) ?? "";
        if (!/\/join#[\w-]{43}$/.test(link)) throw new Error("The invite gave no link.");
        await group(page, "Invited").getByText("nadia@acme.example").waitFor();
      },
    },
    {
      name: "the editor opens the link signed out, signs in, and joins with her work email",
      run: async (_page, { another }) => {
        nadia = await another();
        const { page } = nadia;
        await page.goto(link);
        await page.waitForURL((url) => url.pathname === "/sign-in");
        if (new URL(page.url()).searchParams.get("next") !== "/join" || page.url().includes("#"))
          throw new Error("The invite's secret stayed in the address.");
        await nadia.signIn("/join");
        await page.getByRole("heading", { name: `Join ${COMPANY}` }).waitFor();
        await page.getByLabel("your name *").fill("Nadia Karim");
        await page.getByRole("button", { name: `Join ${COMPANY}` }).click();
        await page.getByRole("heading", { level: 1, name: COMPANY }).waitFor();
        await page.getByText("You're Nadia Karim, nadia@acme.example").waitFor();
        if (await page.getByText("Seed round").count()) throw new Error("An editor sees the funding.");
      },
    },
    {
      name: "her project saves at once, and her goal waits for the owner",
      run: async () => {
        const { page } = second();
        await add(page, "Projects", "Gripper v2", { status: "active", summary: "Pick soft fruit" });
        await group(page, "Projects").getByRole("link", { name: "Gripper v2" }).waitFor();
        await add(page, "Goals", "Three pilot farms", { status: "active" });
        await group(page, "Waiting for an owner").getByText("Three pilot farms").first().waitFor();
      },
    },
    {
      name: "the owner accepts the goal, by the editor's name",
      run: async (page) => {
        await page.getByRole("link", { name: "Overview" }).last().click();
        const waiting = group(page, "Waiting for you");
        await waiting.getByText("Nadia Karim").waitFor();
        await waiting.getByRole("button", { name: "Accept" }).click();
        await group(page, "Goals").getByRole("link", { name: "Three pilot farms" }).waitFor();
        await waiting.waitFor({ state: "detached" });
      },
    },
    {
      name: "the owner turns the expiry emails off for every owner, and the editor has no switch",
      run: async (page) => {
        const said = page.getByRole("switch", { name: /Email owners before one expires/ });
        await said.and(page.getByRole("switch", { checked: true })).click();
        await said.and(page.getByRole("switch", { checked: false })).waitFor();
        await page.reload();
        await said.and(page.getByRole("switch", { checked: false })).waitFor();
        const hers = group(second().page, "Documents");
        await hers.getByText("Add a file").waitFor();
        if (await hers.getByRole("switch").count()) throw new Error("An editor sees the owners' switch.");
      },
    },
    {
      name: "the editor corrects the project on its own page",
      run: async () => {
        const { page } = second();
        await group(page, "Projects").getByRole("link", { name: "Gripper v2" }).click();
        await page.getByLabel("summary", { exact: true }).fill("Pick tomatoes");
        await page.getByLabel("Notes", { exact: true }).fill("The sensor moves into the fingertip.");
        await save(page);
        await page.reload();
        if ((await page.getByLabel("summary", { exact: true }).inputValue()) !== "Pick tomatoes")
          throw new Error("The edit didn't stay.");
      },
    },
    {
      name: "what she is typing outlives a change a teammate saves meanwhile",
      run: async (page) => {
        const { page: hers } = second();
        await hers.getByLabel("Notes", { exact: true }).fill("Half a thought");
        await group(page, "Projects").getByRole("link", { name: "Gripper v2" }).click();
        await page.getByLabel("due", { exact: true }).fill("2027-03-31");
        await save(page);
        await hers.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
        await hers.getByText("Someone changed this note while you were typing.").waitFor();
        if ((await hers.getByLabel("Notes", { exact: true }).inputValue()) !== "Half a thought")
          throw new Error("What she typed is gone.");
        await hers.getByRole("button", { name: "Load their version" }).click();
        await hers.getByText("Someone changed this note").waitFor({ state: "detached" });
        if ((await hers.getByLabel("due", { exact: true }).inputValue()) !== "2027-03-31")
          throw new Error("Their version didn't load.");
      },
    },
    {
      name: "she keeps the project in her own record, and it is there once she accepts it",
      run: async () => {
        const { page } = second();
        await page.getByRole("button", { name: "Add to my record" }).click();
        await page.getByLabel("your part", { exact: true }).fill("Sensor design");
        await page.getByLabel("from", { exact: true }).fill("2026-03");
        await page.getByRole("button", { name: "Add to my record" }).click();
        await page.getByRole("link", { name: "It waits for you to accept it." }).click();
        const proposal = page.locator(".asked-by").filter({ hasText: COMPANY });
        for (const part of ["Gripper v2", "Pick tomatoes", "Sensor design", "March 2026"])
          await proposal.getByText(part, { exact: true }).waitFor();
        await proposal.getByRole("button", { name: /^Accept/ }).click();
        await page.getByRole("heading", { level: 1, name: "Nothing needs you." }).waitFor();
      },
    },
    {
      name: "the owner renames the project, and the new name waits for her too",
      run: async (page) => {
        await page.getByLabel("name *", { exact: true }).fill("Gripper Pro");
        await save(page);
        const { page: hers } = second();
        const proposal = hers.locator(".asked-by").filter({ hasText: COMPANY });
        await proposal.getByText("Gripper Pro", { exact: true }).waitFor();
        await proposal.getByRole("link", { name: "Gripper v2" }).waitFor();
        await proposal.getByRole("button", { name: /^Accept/ }).click();
        await hers.getByRole("heading", { level: 1, name: "Nothing needs you." }).waitFor();
        await hers.goBack();
        await hers.getByRole("link", { name: "It's in your own record." }).waitFor();
      },
    },
    {
      name: "her agent fills the company's form with the right addresses once she lets it in",
      run: async () => {
        const { agent } = second();
        const refused = await agent({}).call("company", {});
        if (refused.ok) throw new Error("An agent she never let in reached her companies.");
        const form = await agent({ companies: true }).call("company", {
          company: COMPANY,
          tool: "draft",
          args: { kind: "form", page: "Company email\n\nYour email" },
        });
        const said = JSON.stringify(form);
        for (const part of ['"email":"nadia@acme.example"', '"email":"apply@acme.example"', "Pick tomatoes"])
          if (!said.includes(part)) throw new Error(`The form's answer has no ${part}.`);
        if (said.includes("Seed round")) throw new Error("An editor's agent sees the funding.");
      },
    },
    {
      name: "the owner removes her, and the company is gone from her corner",
      run: async (page) => {
        await page.getByRole("link", { name: /^People/ }).click();
        const row = page.locator(".member").filter({ hasText: "Nadia Karim" });
        await row.getByRole("button", { name: "Remove" }).click();
        await row.getByRole("button", { name: "Remove", exact: true }).click();
        await row.waitFor({ state: "detached" });
        const { page: hers } = second();
        await hers.reload();
        await hers.getByText("No such company, or you aren't in it any more.").waitFor();
        await hers.getByRole("button", { name: "Account" }).click();
        await hers.getByRole("menuitem", { name: "Start a company" }).waitFor();
        if (await hers.getByRole("menuitem", { name: COMPANY }).count())
          throw new Error("The company is still in her corner.");
      },
    },
    {
      name: "what she accepted stays in her own record",
      run: async () => {
        const { page } = second();
        await page.goto(new URL("/#Project", page.url()).href);
        await page.getByRole("link", { name: /Gripper Pro/ }).click();
        await page.waitForFunction(
          "[...document.querySelectorAll('input, textarea')].some((field) => field.value === 'Sensor design')",
        );
      },
    },
  ],
} satisfies Scenario;
