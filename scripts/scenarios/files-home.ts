import { readFileSync } from "node:fs";
import { join } from "node:path";

import * as S from "effect/Schema";

import type { Page } from "playwright";

import type { Agent } from "./agent.ts";
import type { Scenario } from "./scenario.ts";

const PEOPLE = join(import.meta.dirname, "../../fixtures/people");
const REFERENCE = "Reference letter.txt";
const UNNAMED = "Scan 7.txt";
const PASSPORT = "passport-columbia-2025.jpg";

/** The words of each paper, so the agent can file it by what it says and not by its name. */
const PAPERS: Readonly<Record<string, string>> = {
  [REFERENCE]: "To the admissions committee,\nI taught Nadia Karim for two years.\nDr A. Rahman\n",
  [UNNAMED]: "Northvale Language Centre\nLease for room 14, from 1 September 2026\n",
};

const Rows = S.Struct({ rows: S.Array(S.Struct({ id: S.String, rev: S.Number, path: S.String })) });
const Files = S.Struct({ files: S.Array(S.Struct({ mime: S.String, path: S.String })) });
const Got = S.Struct({ notes: S.Array(S.Struct({ file: S.optionalKey(S.Unknown) })) });

async function did(agent: Agent, tool: string, args: S.JsonObject) {
  const answer = await agent.call(tool, args);
  if (!answer.ok) throw new Error(`${tool} answered ${answer.error}`);
  return answer.value;
}

const READING_MS = 60_000;

/** Kipi reads a file again once its kind is said. Its own page offers a prompt when an agent can have the text. */
async function untilRead(page: Page, agent: Agent) {
  const { rows } = S.decodeUnknownSync(Rows)(
    await did(agent, "query", { type: "Document", where: { title: { eq: "Uploaded document" } } }),
  );
  const { files } = S.decodeUnknownSync(Files)(
    await (await page.request.get(new URL("/api/files", page.url()).href)).json(),
  );
  const texts = new Set(
    files.flatMap(({ mime, path }) =>
      mime === "text/plain" ? [path.replace("/files/", "/").replace(/\.\w+$/, ".md")] : [],
    ),
  );
  const beside = await page.context().newPage();
  for (const { id } of rows.filter(({ path }) => texts.has(path))) {
    await beside.goto(new URL(`/n/${id}`, page.url()).href);
    await beside.getByRole("button", { name: "Copy prompt" }).waitFor({ timeout: READING_MS });
  }
  await beside.close();
}

/** What Kipi's prompt asks for: find each upload, read it, name it and put it away. */
async function putAway(agent: Agent) {
  const { rows } = S.decodeUnknownSync(Rows)(
    await did(agent, "query", { type: "Document", where: { title: { eq: "Uploaded document" } } }),
  );
  const read: Array<string> = [];
  for (const { id, rev } of rows) {
    const { notes } = S.decodeUnknownSync(Got)(await did(agent, "get", { ids: [id] }));
    const text = JSON.stringify(notes[0]?.file ?? "");
    const lease = text.includes("Lease");
    if (!lease && !text.includes("admissions committee")) continue;
    read.push(id);
    await did(agent, "update", {
      id,
      rev,
      set: lease
        ? { title: "Lease, room 14", kind: "lease" }
        : { title: "Reference from Dr Rahman", kind: "letter" },
    });
    await did(agent, "update", {
      id,
      rev: rev + 1,
      move: lease ? "documents/lease-room-14.md" : "letters/reference-rahman.md",
    });
  }
  return read.length;
}

export default {
  empty: true,
  agent: { level: "write", sensitive: true, hold: "0" },
  steps: [
    {
      name: "she lands on her files, and what she adds waits there with Kipi's guess",
      run: async (page, { agent }) => {
        await did(agent, "describe", {});
        await page.getByRole("heading", { name: "Start with your files." }).waitFor();
        await page
          .locator('input[type="file"]')
          .first()
          .setInputFiles([
            ...Object.entries(PAPERS).map(([name, text]) => ({
              name,
              mimeType: "text/plain",
              buffer: Buffer.from(text),
            })),
            {
              name: PASSPORT,
              mimeType: "image/jpeg",
              buffer: readFileSync(join(PEOPLE, "leila/identity", PASSPORT)),
            },
          ]);
        await page.getByText("3 files added").waitFor();
        await page.getByRole("button", { name: `${REFERENCE} is: Letter` }).waitFor();
        await page.getByRole("button", { name: `${PASSPORT} is: Passport` }).waitFor();
      },
    },
    {
      name: "handing over says what her agent will read, and that the passport stays",
      run: async (page) => {
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.getByRole("button", { name: "Give them to Claude" }).click();
        await page.getByText("Your agent reads 2 of these").waitFor();
        await page.getByText("The other one stays with you.").waitFor();
        await page.getByRole("button", { name: "Just copy" }).click();
        await page.getByText("Copied. Paste it to your agent.").first().waitFor();
        await page.getByText("Your agent has 2 of these").waitFor();
      },
    },
    {
      name: "each page leaves for its pile as her agent puts it away, and the passport is still hers",
      run: async (page, { agent }) => {
        await untilRead(page, agent);
        const count = await putAway(agent);
        if (count !== 2) throw new Error(`the agent could read ${count} of the 2 files she handed it`);
        await page.getByText("2 files put away.").waitFor();
        const piles = page.getByRole("region", { name: "Your piles" });
        await piles.getByRole("button", { name: /^Letters\b/ }).waitFor();
        await piles.getByRole("button", { name: /^Lease\b/ }).waitFor();
        await page.getByRole("button", { name: `${PASSPORT} is: Passport` }).waitFor();
      },
    },
    {
      name: "a pile spreads out where it lies, and the page in it opens",
      run: async (page) => {
        await page.getByRole("button", { name: /^Lease\b/ }).click();
        await page.getByRole("heading", { name: "Lease" }).waitFor();
        await page.getByRole("link", { name: "Lease, room 14" }).click();
        await page.waitForURL(/\/files\/[0-9a-f]{64}$/);
        await page.getByRole("heading", { level: 1, name: "Lease, room 14" }).waitFor();
      },
    },
  ],
} satisfies Scenario;
