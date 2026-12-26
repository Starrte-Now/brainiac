import * as S from "effect/Schema";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright";

import type { Agent, ToolAnswer } from "./agent.ts";
import type { Scenario } from "./scenario.ts";

const ROLE = "01M6AGSCW0VCVQ4638KZVD05RK";
const ROLE_RAW = readFileSync(
  join(import.meta.dirname, "../../fixtures/nadia/facts/roles/acme-intern-2025.md"),
  "utf8",
);
const FILENAME = "Nadia_Karim_IELTS.txt";
const CERTIFICATE = "Northvale Language Centre\nIELTS Academic, overall band 7.5\nTest date 2026-03-14\n";

const READING_MS = 60_000;

let noteId: string | undefined;

async function fileFor(agent: Agent, id: string) {
  const answer: ToolAnswer = await agent.call("get", { ids: [id] });
  if (!answer.ok || !answer.value || typeof answer.value !== "object")
    throw new Error(`get answered ${JSON.stringify(answer)}`);
  const { value } = answer;
  if ("missing" in value && Array.isArray(value.missing) && value.missing.includes(id)) return "missing";
  const notes = "notes" in value ? value.notes : undefined;
  if (!S.is(S.Array(S.JsonObject))(notes)) throw new Error("Expected notes from get");
  return notes[0]?.["file"];
}

const yourClaude = (page: Page) => page.getByRole("region", { name: "Your Claude" });

async function expectOriginal(page: Page, expected: Locator) {
  const dialog = page.getByRole("dialog");
  const unavailable = dialog.getByRole("alert").filter({ hasText: "This stage has no usercontent domain" });
  if (new URL(page.url()).hostname.endsWith(".workers.dev")) {
    await expected.or(unavailable).waitFor();
    if (await unavailable.isVisible()) {
      if (await dialog.getByText(/overall band/).count()) throw new Error("file shown without a file origin");
      return;
    }
  }
  await expected.waitFor();
}

export default {
  next: "/",
  steps: [
    {
      name: "her agent can't find the file she just uploaded",
      run: async (page, { agent }) => {
        const described = await agent.call("describe", {});
        if (!described.ok) throw new Error(described.error);
        await page
          .locator('input[type="file"]')
          .first()
          .setInputFiles({
            name: FILENAME,
            mimeType: "text/plain",
            buffer: Buffer.from(CERTIFICATE),
          });
        await page.waitForURL(/\/n\/[0-9A-HJKMNP-TV-Z]{26}$/);
        noteId = page.url().split("/").pop();
        if (!noteId) throw new Error("the upload opened no note");
        if ((await fileFor(agent, noteId)) !== "missing")
          throw new Error("a connection without the sensitive scope found the upload");
      },
    },
    {
      name: "the file's page says what keeps her Claude from it",
      run: async (page) => {
        const rail = yourClaude(page);
        await rail.getByText("Can't see sensitive notes").waitFor();
        await rail.getByText("Confirm what this file is").waitFor();
        if (await rail.getByRole("button", { name: "Copy prompt" }).isVisible())
          throw new Error("the page offered a prompt before the agent could read the file");
      },
    },
    {
      name: "a citation cannot reveal an unconfirmed original without a passkey",
      run: async (page) => {
        if (!noteId) throw new Error("no uploaded note");
        const url = new URL(`/api/notes/${ROLE}`, page.url());
        const raw = ROLE_RAW.replace(
          "title_short: SWE intern",
          `title_short: Software intern\nsources: ["${noteId}", "${ROLE}#title_short@1"]`,
        );
        const saved = await page.request.post(url.href, {
          headers: { origin: url.origin },
          data: { raw, baseRev: 1 },
        });
        if (!saved.ok()) throw new Error(`saving sources answered ${saved.status()}`);
        await page.goto(new URL(`/n/${ROLE}`, url).href);
        await page.getByRole("button", { name: FILENAME }).click();
        const dialog = page.getByRole("dialog");
        await expectOriginal(page, dialog.getByRole("button", { name: "Check with your passkey" }));
        if (await dialog.getByText(/overall band/).count())
          throw new Error("protected text shown before passkey");
        await page.keyboard.press("Escape");
        await page.goto(new URL(`/n/${noteId}`, url).href);
      },
    },
    {
      name: "her passkey lets the connection see sensitive notes, and confirming the kind hands over its text",
      run: async (page, { agent }) => {
        const rail = yourClaude(page);
        await rail.getByRole("button", { name: "Let it see sensitive notes" }).click();
        await rail.getByText("such as your grades, test scores and IDs").last().waitFor();
        await rail.getByRole("button", { name: "Approve with your passkey" }).click();
        await rail.getByText("Can reach this file").waitFor();
        await page.getByRole("button", { name: "Test report", exact: true }).click();
        await rail
          .getByRole("button", { name: "Copy prompt" })
          .waitFor({ timeout: READING_MS })
          .catch(async (error: unknown) => {
            const said = noteId === undefined ? undefined : await fileFor(agent, noteId);
            const record =
              said !== undefined && JSON.stringify(said).includes("overall band 7.5")
                ? "has read the file"
                : "is still reading";
            const shown = (await rail.textContent())?.replaceAll(/\s+/g, " ").slice(0, 400);
            throw new Error(
              `no prompt after ${READING_MS / 1000} s; the record ${record}: ${JSON.stringify(said)}; the page says: ${shown}`,
              {
                cause: error,
              },
            );
          });
        const prompt = await rail.getByText(/^In Kipi, /).textContent();
        if (!noteId || !prompt?.includes(noteId) || prompt.includes("Nadia"))
          throw new Error(`the prompt should name the note and not her file: ${prompt}`);
        const saved = await page.request.post(new URL("/api/secrets", page.url()).href, {
          headers: { origin: new URL(page.url()).origin },
          data: { name: "portal.northvale", value: "fictional-portal-password" },
        });
        if (!saved.ok()) throw new Error("could not save the fixture password");
        const denied = await agent.call("get", { secrets: ["portal.northvale"] });
        if (denied.ok || !denied.error.includes("separate passkey approval"))
          throw new Error("expected direct reads to stay off after file approval");
        const file = await fileFor(agent, noteId);
        if (!JSON.stringify(file).includes("overall band 7.5") || JSON.stringify(file).includes(FILENAME))
          throw new Error(`the agent got ${JSON.stringify(file)}`);
      },
    },
    {
      name: "the citation respects file availability and compares a retained revision",
      run: async (page) => {
        if (!noteId) throw new Error("no uploaded note");
        await page.goto(new URL(`/n/${ROLE}`, page.url()).href);
        await page.getByRole("button", { name: "Test report" }).click();
        const dialog = page.getByRole("dialog");
        await expectOriginal(page, dialog.getByText(/overall band 7.5/));
        await dialog.getByRole("button", { name: "Back" }).click();
        await page
          .getByRole("button", { name: "Software Engineering Intern, Acme Robotics: Title short" })
          .click();
        await dialog.getByText("SWE intern", { exact: true }).waitFor();
        await dialog.getByText("Software intern", { exact: true }).waitFor();
        await dialog.getByText(/Value changed/).waitFor();
        await page.goto(new URL(`/n/${noteId}`, page.url()).href);
      },
    },
    {
      name: "stopping it holds on the agent's next call",
      run: async (page, { agent }) => {
        await yourClaude(page).getByRole("button", { name: "Stop it seeing sensitive notes" }).click();
        await yourClaude(page).getByText("Can't see sensitive notes").waitFor();
        if (!noteId || (await fileFor(agent, noteId)) !== "missing")
          throw new Error("the agent still reached the note after she stopped it");
      },
    },
  ],
} satisfies Scenario;
