import { deepStrictEqual as same, equal, ok } from "node:assert/strict";

import { ulid } from "@kipi/core";

import {
  allowScope,
  callTool,
  classifyFile,
  connect,
  connectionName,
  dataKey,
  dueJobs,
  FILE_TEXT_CHARS,
  fileOwner,
  fileWords,
  findInFiles,
  filesRev,
  getConnection,
  getFile,
  grantHash,
  handoff,
  installFile,
  jobInput,
  LEASE_MS,
  markDispatched,
  MAX_ATTEMPTS,
  migrate,
  mutate,
  photoFor,
  readText,
  restrict,
  search,
  principalOf,
  recordUpload,
  retryFile,
  SCHEMA_VERSION,
  sealFile,
  shareFile,
  shareHash,
  viewFile,
  WORD,
} from "../src/index.ts";
import type { Connection, Context, Signature, Sql, ToolContext } from "../src/index.ts";
import type { Case, Fixture } from "./cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const human: Context = { actor: "human", now: T0 };
const via = (connection: Connection): Context => ({
  actor: `connection:${connection.id}`,
  connection,
  now: T0,
});

const FILENAME = "Nadia_Karim_IELTS_2019331001.txt";
const CERTIFICATE = "Northvale Language Centre\nIELTS Academic, overall band 7.5\nTest date 2026-03-14\n";

const thesisPage = (n: number) =>
  `Page ${n} of the fixture thesis. ${"Transit apps and their riders. ".repeat(800)}`;

const reading = (state: "pending" | "failed") => ({
  via: "text",
  confirmed: false,
  reading: state,
  pages: 0,
  whole: true,
});

let signatures = 0;
const signed = (): Signature => ({ credentialId: "passkey-1", counter: ++signatures, assertion: "{}" });

function record(sql: Sql, fixtures: ReadonlyArray<Fixture>) {
  migrate(sql);
  const manifest = fixtures.find((f) => f.path === "okf-base.yaml");
  ok(manifest);
  sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", manifest.raw);
  return dataKey(sql, { current: "the stage's vault key", previous: undefined });
}

function upload(sql: Sql, key: Uint8Array, bytes: Uint8Array, mime: string, name?: string) {
  const { sha256 } = sealFile(key, bytes);
  const result = recordUpload(
    sql,
    key,
    {
      sha256,
      r2Key: `blobs/test/${sha256}`,
      mime,
      bytes: bytes.length,
      text: readText(bytes, mime),
      ...(name !== undefined && { name }),
    },
    human,
  );
  ok("sidecar" in result && result.sidecar, JSON.stringify(result));
  return { sha256, sidecar: result.sidecar };
}

function fileJob(sql: Sql, sha256: string) {
  const job = dueJobs(sql, T0).find((j) => j.noteId === fileOwner(sha256));
  ok(job, "no file job");
  ok(jobInput(sql, job.id));
  return job.id;
}

function getFileOf(sql: Sql, ctx: ToolContext, id: string, args: object = {}) {
  const answer = callTool(sql, "get", { ids: [id], ...args }, ctx);
  ok(answer.ok, JSON.stringify(answer));
  const value = answer.value;
  return value.missing.includes(id) ? "missing" : value.notes[0]?.file;
}

function fileMessage(file: ReturnType<typeof getFileOf>) {
  ok(file && file !== "missing" && "message" in file);
  return file.message;
}
function shown(sql: Sql, noteId: string) {
  const view = handoff(sql, noteId, human);
  ok("reach" in view, JSON.stringify(view));
  return view;
}

export const handoffCases: Record<string, Case> = {
  "the person finds words inside the files Kipi reads, and sees what it read; an agent and a locked file get neither":
    (sql, fixtures) => {
      const key = record(sql, fixtures);
      const connection = getConnection(sql, connect(sql, { kind: "cli" }, T0).id);
      ok(connection);
      const add = (name: string, pages: ReadonlyArray<string>, kind?: string) => {
        const { sha256 } = upload(sql, key, Buffer.from(`%PDF-1.7\n${name}`), "application/pdf");
        const read = { text: pages.join("\n"), pages };
        equal(installFile(sql, key, fileJob(sql, sha256), read, [], T0), "installed");
        if (kind === undefined) return sha256;
        ok("file" in classifyFile(sql, sha256, kind, human));
        // What is called a passport is locked, and nothing reads it again.
        if (kind !== "passport")
          equal(installFile(sql, key, fileJob(sql, sha256), read, [], T0), "installed");
        return sha256;
      };
      const transcript = add(
        "transcript",
        ["Universit\u00e9 de Montr\u00e9al", "Field Methods        A\nCumulative GPA        3.91 / 4.00"],
        "transcript",
      );
      const letter = add("letter", ["| Item | Value |\n| --- | --- |\n| Cumulative GPA | 3.91 |"], "letter");
      const unsorted = add("unsorted", ["Cumulative credits: 240"]);
      add("card", ["Cumulative visits to the consulate"], "passport");

      const find = (text: string, passkey = false) => findInFiles(sql, text, human, passkey);
      same(find("cumulative gpa"), [
        { sha256: letter, page: 1, line: { before: "", said: "Cumulative GPA", after: "  3.91" } },
        { sha256: transcript, page: 2, line: { before: "", said: "Cumulative GPA", after: "  3.91 / 4.00" } },
      ]);
      same(
        ["CUMUL", "montreal", "field   methods"].map((text) => {
          const found = find(text);
          return "status" in found ? found : found.map(({ sha256, page }) => [sha256, page]);
        }),
        [
          [
            [letter, 1],
            [transcript, 2],
          ],
          [[transcript, 1]],
          [[transcript, 2]],
        ],
      );
      for (const nothing of ["", "  ", "gpa cumulative", '"*\0', "240"]) same(find(nothing), [], nothing);
      const agent = via(connection);
      same(findInFiles(sql, "cumulative", agent, true), {
        status: "forbidden",
        reason: "Agents search with their own tools.",
      });

      // One with a picture stays closed. Its text is searched, but what it says takes a passkey.
      const cv = upload(sql, key, Buffer.from("%PDF-1.7\ncv"), "application/pdf").sha256;
      const read = { text: "Volunteering since 2023", pages: ["Volunteering since 2023"], more: true };
      equal(installFile(sql, key, fileJob(sql, cv), read, [], T0), "installed");
      ok("file" in classifyFile(sql, cv, "cv", human));
      equal(installFile(sql, key, fileJob(sql, cv), read, [], T0), "installed");
      same(find("volunteering"), [{ sha256: cv, page: 1 }]);
      same(find("volunteering", true), [
        { sha256: cv, page: 1, line: { before: "", said: "Volunteering", after: " since 2023" } },
      ]);

      const words = fileWords(sql, transcript, human, false);
      ok("pages" in words);
      same(
        words.pages.map(({ page }) => page),
        [1, 2],
      );
      same(words.reach, { via: "text", confirmed: true, reading: "done", pages: 2, whole: true });
      same(fileWords(sql, unsorted, human, false), { status: "needsPasskey" });
      same(fileWords(sql, unsorted, human, true), {
        pages: [],
        reach: { via: "text", confirmed: false, reading: "done", pages: 0, whole: true },
      });
      same(fileWords(sql, transcript, agent, true), { status: "forbidden", reason: "Only you see this." });
    },

  "a PDF stored before the pageImages column has no page image verdict": (sql) => {
    migrate(sql, { to: 31 });
    sql.all(
      "INSERT INTO files(sha256,r2Key,mime,bytes,encrypted) VALUES ('legacy','blobs/legacy','application/pdf',1,1)",
    );
    same(migrate(sql), { from: 31, to: SCHEMA_VERSION });
    equal(getFile(sql, "legacy")?.pageImages, null);
  },
  "selected documents gate attached text and later uploads even with sensitive access": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const add = (text: string) => {
      const file = upload(sql, key, Buffer.from(text), "text/plain");
      ok("file" in classifyFile(sql, file.sha256, "test-report", human));
      equal(installFile(sql, key, fileJob(sql, file.sha256), { text, pages: [text] }, [], T0), "installed");
      return file;
    };
    const first = add(CERTIFICATE);
    const agent = connect(sql, { kind: "cli" }, T0);
    const asked = allowScope(sql, agent.id, "sensitive", true);
    ok("challenge" in asked);
    ok(
      "connection" in
        allowScope(sql, agent.id, "sensitive", true, { challenge: asked.challenge, signature: signed() }),
    );
    const selected = restrict(sql, agent.id, {
      selection: { notes: [first.sidecar], folders: [], types: [] },
    });
    ok("connection" in selected);
    ok("error" in allowScope(sql, agent.id, "directReads", true));
    const ctx = via(selected.connection);
    const second = add("Northvale HiddenCanary");
    equal(getFileOf(sql, ctx, second.sidecar), "missing");
    ok(JSON.stringify(getFileOf(sql, ctx, first.sidecar)).includes("Northvale"));
    const hits = search(sql, principalOf(selected.connection), "Northvale").hits;
    ok(JSON.stringify(hits).includes(first.sha256));
    ok(!JSON.stringify(hits).includes(second.sha256));
  },
  "a default connection reaches an upload only once the person grants it with their passkey, then reads its text by the note's id":
    (sql, fixtures) => {
      const key = record(sql, fixtures);
      const { sha256, sidecar } = upload(sql, key, Buffer.from(CERTIFICATE), "text/plain", FILENAME);
      const agent = connect(sql, { kind: "oauth", oauthClientId: "https://claude.ai/oauth/mcp-client" }, T0);

      equal(getFileOf(sql, via(agent), sidecar), "missing");
      equal(getFileOf(sql, via(agent), "01JZZZZZZZZZZZZZZZZZZZZZZZ"), "missing");

      const before = shown(sql, sidecar);
      same(before.reach, { via: "text", confirmed: false, reading: "done", pages: 0, whole: true });
      equal(connectionName({ kind: "oauth", oauthClientId: "urn:example:client" }), "urn:example:client");
      same(before.connections, [
        {
          id: agent.id,
          name: "claude.ai",
          connectedAt: T0,
          lastUsed: T0,
          sensitive: false,
          sees: false,
        },
      ]);
      ok(before.prompt?.includes(sidecar), before.prompt);
      ok(!before.prompt?.includes("Nadia") && !before.prompt?.includes("7.5"), before.prompt);

      const asked = allowScope(sql, agent.id, "sensitive", true);
      ok("status" in asked && asked.status === "needsApproval", JSON.stringify(asked));
      equal(
        asked.challenge,
        grantHash({ connectionId: agent.id, rev: agent.rev, level: "propose", sensitive: true, holdDays: 3 }),
      );
      same(
        allowScope(sql, agent.id, "sensitive", true, { challenge: "another grant", signature: signed() }),
        {
          error: "This connection changed since you signed. Sign again.",
        },
      );
      same(handoff(sql, sidecar, via(agent)), { status: "forbidden", reason: "Only you see this." });
      const granted = allowScope(sql, agent.id, "sensitive", true, {
        challenge: asked.challenge,
        signature: signed(),
      });
      ok("connection" in granted && granted.connection.sensitive, JSON.stringify(granted));
      same([granted.connection.level, granted.connection.holdDays], ["propose", 3]);
      same(
        sql.all<{ assertion: string; used: number }>(
          "SELECT assertion, usedAt IS NOT NULL AS used FROM approvals WHERE planHash = ?",
          asked.challenge,
        ),
        [{ assertion: "{}", used: 1 }],
      );
      equal(shown(sql, sidecar).connections[0]?.sees, true);

      const agentCtx = via(granted.connection);
      const unconfirmed = getFileOf(sql, agentCtx, sidecar);
      ok(unconfirmed !== "missing" && unconfirmed, "no file entry");
      same(unconfirmed, {
        sha256,
        class: "unclassified",
        summary: "Unclassified document, waiting for you.",
        message:
          "Its text reaches you once the person confirms what the file is, on its page on the site. Ask them to.",
      });
      ok(!JSON.stringify(unconfirmed).includes(FILENAME));

      ok("file" in classifyFile(sql, sha256, "test-report", human));
      same(shown(sql, sidecar).reach, {
        via: "text",
        confirmed: true,
        reading: "pending",
        pages: 0,
        whole: true,
      });
      equal(
        fileMessage(getFileOf(sql, agentCtx, sidecar)),
        "Kipi is still reading this file. Try again in a minute.",
      );
      const pages = [CERTIFICATE];
      equal(installFile(sql, key, fileJob(sql, sha256), { text: CERTIFICATE, pages }, [], T0), "installed");
      const read = { via: "text", confirmed: true, reading: "done", pages: 1, whole: true };
      same(shown(sql, sidecar).reach, read);
      ok("file" in classifyFile(sql, sha256, "test-report", human));
      same(shown(sql, sidecar).reach, read);
      same(getFileOf(sql, agentCtx, sidecar), {
        sha256,
        class: "sensitive",
        kind: "test-report",
        mime: "text/plain",
        bytes: Buffer.byteLength(CERTIFICATE),
        pages: [{ page: 1, text: CERTIFICATE.trim() }],
        untrusted: true,
      });
      const [audit] = sql.all<{ noteIds: string }>(
        "SELECT noteIds FROM audit WHERE actor = ? ORDER BY id DESC LIMIT 1",
        `connection:${agent.id}`,
      );
      ok(audit?.noteIds.includes(`${fileOwner(sha256)}#p1`), audit?.noteIds);
      equal(getFileOf(sql, agentCtx, sidecar, { body: false }), undefined);

      const stopped = allowScope(sql, agent.id, "sensitive", false);
      ok("connection" in stopped && !stopped.connection.sensitive);
      equal(getFileOf(sql, via(stopped.connection), sidecar), "missing");
      equal(shown(sql, sidecar).connections[0]?.sees, false);
    },

  "a long file's text stops where one answer is full, cutting a page rather than going over": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const agent = connect(sql, { kind: "cli" }, T0);
    const asked = allowScope(sql, agent.id, "sensitive", true);
    ok("challenge" in asked);
    const granted = allowScope(sql, agent.id, "sensitive", true, {
      challenge: asked.challenge,
      signature: signed(),
    });
    ok("connection" in granted);
    const read = (ids: Array<string>) => {
      const answer = callTool(sql, "get", { ids }, via(granted.connection));
      ok(answer.ok, JSON.stringify(answer));
      return answer.value.notes.map(({ file }) => {
        ok(file && "pages" in file);
        return file;
      });
    };
    const cleared = (text: string, pages: Array<string>, mime = "text/plain") => {
      const made = upload(
        sql,
        key,
        Buffer.from(mime === "text/plain" ? text : `%PDF-1.7\n${text.length}`),
        mime,
      );
      ok("file" in classifyFile(sql, made.sha256, "thesis", human));
      equal(installFile(sql, key, fileJob(sql, made.sha256), { text, pages }, [], T0), "installed");
      return made.sidecar;
    };

    const pages = [thesisPage(1), thesisPage(2), thesisPage(3)];
    const [thesis] = read([cleared(pages.join("\n"), pages, "application/pdf")]);
    ok(thesis && Array.isArray(thesis["pages"]), JSON.stringify(thesis));
    same(
      [thesis["pages"].map((p: { page: number; cut?: true }) => [p.page, p.cut ?? false]), thesis["left"]],
      [
        [
          [1, false],
          [2, true],
        ],
        2,
      ],
    );
    const used = thesis["pages"].reduce((n: number, p: { text: string }) => n + p.text.length, 0);
    ok(used <= FILE_TEXT_CHARS && used > FILE_TEXT_CHARS - 40, String(used));
    const last: string = thesis["pages"].at(-1).text;
    ok(/\S$/.test(last) && /^\s/.test(thesisPage(2).slice(last.length)), last.slice(-20));
    equal(
      thesis["message"],
      "2 pages didn't fit whole in this answer. Search for the words you need to find the rest.",
    );

    const notes = thesisPage(9).repeat(2);
    const long = cleared(notes, [notes]);
    const [cut] = read([long]);
    same(
      [cut?.["pages"], cut?.["left"]],
      [
        [
          {
            page: 1,
            text: notes
              .trim()
              .slice(0, FILE_TEXT_CHARS)
              .replace(/\s+\S*$/, ""),
            cut: true,
          },
        ],
        1,
      ],
    );
    const emoji = `a${"📄".repeat(30_000)}`;
    const [wide] = read([cleared(emoji, [emoji])]);
    const widePage = wide?.["pages"]?.[0]?.text ?? "";
    equal(widePage.length, FILE_TEXT_CHARS - 1);
    equal(
      Array.from(widePage.slice(1)).every((c) => c === "📄"),
      true,
    );
    const edge = `${"ä".repeat(FILE_TEXT_CHARS - 200)} ${"ö".repeat(1_000)}`;
    const [atEdge] = read([cleared(edge, [edge])]);
    equal(atEdge?.["pages"]?.[0]?.text.length, FILE_TEXT_CHARS - 200);
    const dense = `abc ${"漢".repeat(50_000)}`;
    const [han] = read([cleared(dense, [dense])]);
    equal(han?.["pages"]?.[0]?.text.length, FILE_TEXT_CHARS);
    const [first, second] = read([long, long]);
    ok(Array.isArray(first?.["pages"]) && first["pages"].length === 1, JSON.stringify(first));
    same([second?.["pages"], second?.["left"]], [[], 1]);
    equal(second?.["message"], "Its text didn't fit in this answer. Get this note on its own to read it.");
  },

  "every state of an upload tells the person and the agent what's in the way, and only the person moves it on":
    (sql, fixtures) => {
      const key = record(sql, fixtures);
      const agent = connect(sql, { kind: "cli" }, T0);
      const asked = allowScope(sql, agent.id, "sensitive", true);
      ok("challenge" in asked);
      const granted = allowScope(sql, agent.id, "sensitive", true, {
        challenge: asked.challenge,
        signature: signed(),
      });
      ok("connection" in granted);
      const ctx = via(granted.connection);
      const message = (noteId: string) => {
        const file = getFileOf(sql, ctx, noteId);
        ok(file && file !== "missing", JSON.stringify(file));
        return file["message"];
      };

      const photo = upload(sql, key, Buffer.from("\u00ff\u00d8\u00ffphoto", "latin1"), "image/jpeg");
      same(shown(sql, photo.sidecar).reach, { via: "photo", scan: false, shared: false });
      equal(
        message(photo.sidecar),
        `It's a photo: you can see it only once the person opens it on the site and turns on "Let your Claude see it".`,
      );
      const file = getFile(sql, photo.sha256);
      ok(file);
      ok(
        "file" in
          shareFile(sql, photo.sha256, true, human, { challenge: shareHash(file), signature: signed() }),
      );
      same(shown(sql, photo.sidecar).reach, { via: "photo", scan: false, shared: true });
      equal(message(photo.sidecar), `Get the photo with photos {id: "${photo.sidecar}"}.`);
      ok(shown(sql, photo.sidecar).prompt?.includes(`photos with id ${photo.sidecar}`));

      const word = upload(sql, key, Buffer.from("PK\u0003\u0004word", "latin1"), WORD);
      same(shown(sql, word.sidecar).reach, reading("pending"));
      const broken = { text: undefined, pages: undefined };
      equal(installFile(sql, key, fileJob(sql, word.sha256), broken, [], T0), "installed");
      same(shown(sql, word.sidecar).reach, { via: "none", why: "unsupported" });
      equal(shown(sql, word.sidecar).prompt, undefined);
      equal(message(word.sidecar), "Kipi can't read this file's text. Ask the person what it says.");

      const table = {
        text: "| Course | Grade |\n| --- | --- |",
        pages: ["| Course | Grade |\n| --- | --- |"],
      };
      const letter = upload(sql, key, Buffer.from("PK\u0003\u0004letter", "latin1"), WORD);
      equal(installFile(sql, key, fileJob(sql, letter.sha256), table, [], T0), "installed");
      ok("file" in classifyFile(sql, letter.sha256, "letter", human));
      equal(installFile(sql, key, fileJob(sql, letter.sha256), table, [], T0), "installed");
      same(shown(sql, letter.sidecar).reach, {
        via: "text",
        confirmed: true,
        reading: "done",
        pages: 1,
        whole: true,
      });

      const statement = upload(sql, key, Buffer.from("IBAN: DE89 3704 0044 0532 0130 00\n"), "text/plain");
      classifyFile(sql, statement.sha256, "letter", human);
      same(shown(sql, statement.sidecar).reach, { via: "none", why: "secret" });
      equal(
        message(statement.sidecar),
        "It's a vault document: its text never reaches agents. Ask the person for what you need from it.",
      );

      const pdf = upload(sql, key, Buffer.from("%PDF-1.7\nletter"), "application/pdf");
      same(shown(sql, pdf.sidecar).reach, reading("pending"));
      const job = fileJob(sql, pdf.sha256);
      let now = T0;
      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        ok(dueJobs(sql, now).some((due) => due.id === job));
        markDispatched(sql, [job], now);
        now += LEASE_MS + 1;
      }
      const rev = filesRev(sql);
      ok(!dueJobs(sql, now).some((due) => due.id === job));
      same(shown(sql, pdf.sidecar).reach, reading("failed"));
      ok(filesRev(sql) > rev, "a failed reading tells the site");
      equal(
        message(pdf.sidecar),
        "Kipi couldn't read this file. Ask the person to open it on the site and press Read it again.",
      );
      same(retryFile(sql, pdf.sha256, ctx), { status: "forbidden", reason: "Only you can ask for that." });
      const failedRev = filesRev(sql);
      same(retryFile(sql, pdf.sha256, human), { retried: true });
      ok(filesRev(sql) > failedRev, "reading again tells the site");
      same(shown(sql, pdf.sidecar).reach, reading("pending"));
      same(retryFile(sql, pdf.sha256, human), { retried: false });
      const pictures = { text: undefined, pages: undefined };
      equal(installFile(sql, key, fileJob(sql, pdf.sha256), pictures, [], T0), "installed");
      same(shown(sql, pdf.sidecar).reach, { via: "photo", scan: true, shared: false });

      const heic = upload(sql, key, Buffer.from("....ftypheic", "latin1"), "image/heic");
      same(shown(sql, heic.sidecar).reach, { via: "photo", scan: false, shared: false, unreadable: "type" });
      equal(shown(sql, heic.sidecar).prompt, undefined);
      equal(message(heic.sidecar), "Models don't read this kind of picture. Ask the person what it shows.");
      same(photoFor(sql, granted.connection, heic.sidecar), {
        error: "Models don't read this kind of picture. Ask the person what it shows.",
      });
      const large = upload(
        sql,
        key,
        Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(5 * 1024 * 1024)]),
        "image/jpeg",
      );
      same(shown(sql, large.sidecar).reach, { via: "photo", scan: false, shared: false, unreadable: "size" });
      equal(message(large.sidecar), "It's larger than the 5 MB a model takes. Ask the person what it shows.");
      same(photoFor(sql, granted.connection, large.sidecar), {
        error: "It's larger than the 5 MB a model takes. Ask the person what it shows.",
      });

      const cv = upload(sql, key, Buffer.from("%PDF-1.7\ncv"), "application/pdf");
      const cvText = {
        text: "Nadia Karim, software engineer",
        pages: ["Nadia Karim, software engineer"],
        more: true,
      };
      equal(installFile(sql, key, fileJob(sql, cv.sha256), cvText, [], T0), "installed");
      same(shown(sql, cv.sidecar).reach, {
        via: "text",
        confirmed: false,
        reading: "done",
        pages: 0,
        whole: false,
      });
      ok("file" in classifyFile(sql, cv.sha256, "cv", human));
      equal(installFile(sql, key, fileJob(sql, cv.sha256), cvText, [], T0), "installed");
      same(shown(sql, cv.sidecar).reach, {
        via: "text",
        confirmed: true,
        reading: "done",
        pages: 1,
        whole: false,
      });
      const cvFile = getFileOf(sql, ctx, cv.sidecar);
      ok(cvFile && cvFile !== "missing" && !("pages" in cvFile), JSON.stringify(cvFile));
      equal(
        cvFile["message"],
        `Kipi searches this file's text but doesn't hand it out whole, since the file shows more than its text. Search for the words you need: its pages come back with file ${cv.sha256}.`,
      );
      ok(shown(sql, cv.sidecar).prompt?.includes("Its text is in search"));

      const blank = upload(sql, key, Buffer.from("\n\n"), "text/plain");
      ok("file" in classifyFile(sql, blank.sha256, "letter", human));
      const empty = { text: "\n\n", pages: ["\n\n"] };
      equal(installFile(sql, key, fileJob(sql, blank.sha256), empty, [], T0), "installed");
      same(shown(sql, blank.sidecar).reach, {
        via: "text",
        confirmed: true,
        reading: "done",
        pages: 0,
        whole: true,
      });
      equal(shown(sql, blank.sidecar).prompt, undefined);

      const offline = { ...ctx, offline: { syncedAt: T0, sensitive: "all" as const } };
      equal(
        fileMessage(getFileOf(sql, offline, pdf.sidecar)),
        "This file's text isn't on this laptop, and your Kipi record can't be reached right now. Ask again once it's back online.",
      );
    },

  "a file an agent may not reach looks the same as no file at all, whatever note names it": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const certificate = upload(sql, key, Buffer.from(CERTIFICATE), "text/plain", FILENAME);
    ok("file" in classifyFile(sql, certificate.sha256, "test-report", human));
    const unconfirmed = upload(
      sql,
      key,
      Buffer.from("Northvale Rowing Club, member since 2021\n"),
      "text/plain",
    );
    const statement = upload(sql, key, Buffer.from("IBAN: DE89 3704 0044 0532 0130 00\n"), "text/plain");
    const photo = upload(sql, key, Buffer.from("\u00ff\u00d8\u00ffphoto", "latin1"), "image/jpeg");
    const create = (name: string, sha256: string | undefined) => {
      const path =
        sha256 === undefined
          ? "unorganized/files/upload-2026-11-15-000000000000.txt"
          : getFile(sql, sha256)?.path;
      ok(path);
      const result = mutate(
        sql,
        {
          op: "create",
          path: `projects/${name}.md`,
          raw: `---\nid: ${ulid(T0)}\ntype: Project\ntitle: ${name}\nfile: ../${path}\n---\n`,
          class: "normal",
        },
        human,
      );
      ok(result.status === "applied", JSON.stringify(result));
      return result.noteId;
    };
    const absent = create("absent", undefined);
    const naming = {
      cleared: create("cleared", certificate.sha256),
      unconfirmed: create("unconfirmed", unconfirmed.sha256),
      vault: create("vault", statement.sha256),
      photo: create("photo", photo.sha256),
    };
    const floor = connect(sql, { kind: "cli" }, T0);
    const none = { message: "There's no file here you can read." };
    same(getFileOf(sql, via(floor), absent), none);
    const all = () => Object.entries(naming).map(([what, id]) => [what, getFileOf(sql, via(floor), id)]);
    same(
      all(),
      Object.keys(naming).map((what) => [what, none]),
    );
    const file = getFile(sql, photo.sha256);
    ok(file);
    ok(
      "file" in
        shareFile(sql, photo.sha256, true, human, { challenge: shareHash(file), signature: signed() }),
    );
    same(
      all(),
      Object.keys(naming).map((what) => [what, none]),
    );
    for (const id of Object.values(naming)) equal(shown(sql, id).connections[0]?.sees, false, id);
  },

  "a PDF with no page images Kipi can hand over is reported unreadable, while a JPEG scan or pre-column PDF stays shareable":
    (sql, fixtures) => {
      const key = record(sql, fixtures);
      const agent = connect(sql, { kind: "cli" }, T0);
      const asked = allowScope(sql, agent.id, "sensitive", true);
      ok("challenge" in asked);
      const granted = allowScope(sql, agent.id, "sensitive", true, {
        challenge: asked.challenge,
        signature: signed(),
      });
      ok("connection" in granted);
      const ctx = via(granted.connection);
      const message = (noteId: string) => {
        const file = getFileOf(sql, ctx, noteId);
        ok(file && file !== "missing", JSON.stringify(file));
        return file["message"];
      };

      const vaulted = upload(sql, key, Buffer.from("%PDF-1.7\nstatement"), "application/pdf");
      const pendingRow = getFile(sql, vaulted.sha256);
      ok(pendingRow);
      const pendingView = viewFile(undefined, pendingRow);
      ok(pendingView && "pageImages" in pendingView && pendingView.pageImages === "pending");
      equal(
        installFile(
          sql,
          key,
          fileJob(sql, vaulted.sha256),
          {
            text: "IBAN: DE89 3704 0044 0532 0130 00",
            pages: ["IBAN: DE89 3704 0044 0532 0130 00"],
            pageImages: false,
          },
          [],
          T0,
        ),
        "installed",
      );
      same(shown(sql, vaulted.sidecar).reach, {
        via: "photo",
        scan: true,
        shared: false,
        unreadable: "pages",
      });
      equal(shown(sql, vaulted.sidecar).prompt, undefined);
      equal(
        message(vaulted.sidecar),
        "This scan's pages aren't images Kipi can hand over. Ask the person what it shows.",
      );
      same(photoFor(sql, granted.connection, vaulted.sidecar), {
        error: "This scan's pages aren't images Kipi can hand over. Ask the person what it shows.",
      });
      const vaultedRow = getFile(sql, vaulted.sha256);
      ok(vaultedRow);
      const personView = viewFile(undefined, vaultedRow);
      ok(personView && "pageImages" in personView && personView.pageImages === false);
      const agentView = viewFile(granted.connection, vaultedRow);
      ok(agentView && !("pageImages" in agentView));

      const flate = upload(sql, key, Buffer.from("%PDF-1.7\nflate-scan"), "application/pdf");
      equal(
        installFile(
          sql,
          key,
          fileJob(sql, flate.sha256),
          { text: "\n", pages: ["\n"], more: true, pageImages: false },
          [],
          T0,
        ),
        "installed",
      );
      same(shown(sql, flate.sidecar).reach, {
        via: "photo",
        scan: true,
        shared: false,
        unreadable: "pages",
      });
      equal(shown(sql, flate.sidecar).prompt, undefined);
      equal(
        message(flate.sidecar),
        "This scan's pages aren't images Kipi can hand over. Ask the person what it shows.",
      );
      same(photoFor(sql, granted.connection, flate.sidecar), {
        error: "This scan's pages aren't images Kipi can hand over. Ask the person what it shows.",
      });

      const jpeg = upload(sql, key, Buffer.from("%PDF-1.7\njpeg-scan"), "application/pdf");
      equal(
        installFile(
          sql,
          key,
          fileJob(sql, jpeg.sha256),
          { text: "\n", pages: ["\n"], more: true, pageImages: true },
          [],
          T0,
        ),
        "installed",
      );
      same(shown(sql, jpeg.sidecar).reach, { via: "photo", scan: true, shared: false });
      ok(shown(sql, jpeg.sidecar).prompt?.includes(`photos with id ${jpeg.sidecar}`));
      const jpegRow = getFile(sql, jpeg.sha256);
      ok(jpegRow);
      const jpegView = viewFile(undefined, jpegRow);
      ok(jpegView && "pageImages" in jpegView && jpegView.pageImages === true);

      const legacy = upload(sql, key, Buffer.from("%PDF-1.7\nlegacy-scan"), "application/pdf");
      equal(
        installFile(sql, key, fileJob(sql, legacy.sha256), { text: "\n", pages: ["\n"], more: true }, [], T0),
        "installed",
      );
      sql.all("UPDATE files SET pageImages = NULL WHERE sha256 = ?", legacy.sha256);
      equal(getFile(sql, legacy.sha256)?.pageImages, null);
      const legacyRow = getFile(sql, legacy.sha256);
      ok(legacyRow);
      const legacyView = viewFile(undefined, legacyRow);
      ok(legacyView && !("pageImages" in legacyView));
      same(shown(sql, legacy.sidecar).reach, { via: "photo", scan: true, shared: false });
      ok(shown(sql, legacy.sidecar).prompt?.includes(`photos with id ${legacy.sidecar}`));

      ok(
        "file" in
          shareFile(sql, legacy.sha256, true, human, {
            challenge: shareHash(legacyRow),
            signature: signed(),
          }),
      );
      sql.all("UPDATE files SET pageImages = 0 WHERE sha256 = ?", legacy.sha256);
      same(shown(sql, legacy.sidecar).reach, {
        via: "photo",
        scan: true,
        shared: true,
        unreadable: "pages",
      });
      equal(shown(sql, legacy.sidecar).prompt, undefined);
      same(photoFor(sql, granted.connection, legacy.sidecar), {
        error: "This scan's pages aren't images Kipi can hand over. Ask the person what it shows.",
      });
      ok("file" in shareFile(sql, legacy.sha256, false, human));
      equal(getFile(sql, legacy.sha256)?.sharedAt, null);

      const vaultedEarly = upload(sql, key, Buffer.from("%PDF-1.7\npassport-scan"), "application/pdf");
      ok("file" in classifyFile(sql, vaultedEarly.sha256, "passport", human));
      same(shown(sql, vaultedEarly.sidecar).reach, {
        via: "photo",
        scan: true,
        shared: false,
        reading: "pending",
      });
      equal(shown(sql, vaultedEarly.sidecar).prompt, undefined);
      equal(message(vaultedEarly.sidecar), "Kipi is still reading this file. Try again in a minute.");
      const earlyJob = fileJob(sql, vaultedEarly.sha256);
      let at = T0;
      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        markDispatched(sql, [earlyJob], at);
        at += LEASE_MS + 1;
        dueJobs(sql, at);
      }
      same(shown(sql, vaultedEarly.sidecar).reach, {
        via: "photo",
        scan: true,
        shared: false,
        reading: "failed",
      });
      equal(
        message(vaultedEarly.sidecar),
        "Kipi couldn't read this file. Ask the person to open it on the site and press Read it again.",
      );
      same(retryFile(sql, vaultedEarly.sha256, human), { retried: true });
      same(shown(sql, vaultedEarly.sidecar).reach, {
        via: "photo",
        scan: true,
        shared: false,
        reading: "pending",
      });
      equal(
        installFile(
          sql,
          key,
          fileJob(sql, vaultedEarly.sha256),
          { text: "\n", pages: ["\n"], more: true, pageImages: true },
          [],
          T0,
        ),
        "installed",
      );
      same(shown(sql, vaultedEarly.sidecar).reach, { via: "photo", scan: true, shared: false });
    },
};
