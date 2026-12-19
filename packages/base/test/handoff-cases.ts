// Conformance cases for an upload's handoff to the person's agent (#231): what keeps each connection from a file,
// the passkey grant that lets one see sensitive notes, and `get` handing an authorized agent the file's text by its
// note's id, never by the person's filename. cases.ts runs them on both engines.
import { deepStrictEqual as same, equal, ok } from "node:assert/strict";

import { ulid } from "@brainiac/core";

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
  filesRev,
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

// The fixture student's own name for her certificate, and what it says: nobody real.
const FILENAME = "Nadia_Karim_IELTS_2019331001.txt";
const CERTIFICATE = "Northvale Language Centre\nIELTS Academic, overall band 7.5\nTest date 2026-03-14\n";

/** A page of the fixture student's thesis, long enough that three don't fit in one answer. */
const thesisPage = (n: number) =>
  `Page ${n} of the fixture thesis. ${"Transit apps and their riders. ".repeat(800)}`;

/** What the site shows of a PDF nobody confirmed yet, while it is read or after its reading failed. */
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

/** An upload by the person on the site, as the DO records it, and its sidecar note's id. */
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

/** The file's job as the consumer takes it. */
function fileJob(sql: Sql, sha256: string) {
  const job = dueJobs(sql, T0).find((j) => j.noteId === fileOwner(sha256));
  ok(job, "no file job");
  ok(jobInput(sql, job.id));
  return job.id;
}

/** The `file` entry `get` hands the caller for one note, or the note listed missing. */
function getFileOf(sql: Sql, ctx: ToolContext, id: string, args: object = {}) {
  const answer = callTool(sql, "get", { ids: [id], ...args }, ctx);
  ok(answer.ok, JSON.stringify(answer));
  const value = answer.value as { notes: Array<{ file?: Record<string, unknown> }>; missing: Array<string> };
  return value.missing.includes(id) ? "missing" : value.notes[0]?.file;
}

/** What the site shows the person for a note's file. */
function shown(sql: Sql, noteId: string) {
  const view = handoff(sql, noteId, human);
  ok("reach" in view, JSON.stringify(view));
  return view;
}

export const handoffCases: Record<string, Case> = {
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

      // At the floor the agent can't tell the upload exists: its note reads as missing, as a made-up id does.
      equal(getFileOf(sql, via(agent), sidecar), "missing");
      equal(getFileOf(sql, via(agent), "01JZZZZZZZZZZZZZZZZZZZZZZZ"), "missing");

      // The person sees why on the site: this connection can't see the note, and the kind isn't confirmed yet.
      const before = shown(sql, sidecar);
      same(before.reach, { via: "text", confirmed: false, reading: "done", pages: 0, whole: true });
      // A client id with no host (a urn:) is shown whole, never as a blank name.
      equal(connectionName({ kind: "oauth", oauthClientId: "urn:example:client" }), "urn:example:client");
      // Named by its app, when it connected and when it last called, so two of one app can be told apart.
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
      // The prompt names the note, never the person's filename or what the file says.
      ok(before.prompt?.includes(sidecar), before.prompt);
      ok(!before.prompt?.includes("Nadia") && !before.prompt?.includes("7.5"), before.prompt);

      // Granting is a scope grant: it waits for a passkey over exactly this grant, and an agent can't make it.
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
      // Nothing else about it loosens.
      same([granted.connection.level, granted.connection.holdDays], ["propose", 3]);
      // The record keeps her signature with the grant it approved, used at once (contract §4).
      same(
        sql.all<{ assertion: string; used: number }>(
          "SELECT assertion, usedAt IS NOT NULL AS used FROM approvals WHERE planHash = ?",
          asked.challenge,
        ),
        [{ assertion: "{}", used: 1 }],
      );
      equal(shown(sql, sidecar).connections[0]?.sees, true);

      // It sees the note now, and the file's summary with what's in the way: never the filename.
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

      // She confirms it: the text waits for its job, which the agent hears.
      ok("file" in classifyFile(sql, sha256, "test-report", human));
      same(shown(sql, sidecar).reach, {
        via: "text",
        confirmed: true,
        reading: "pending",
        pages: 0,
        whole: true,
      });
      equal(
        (getFileOf(sql, agentCtx, sidecar) as Record<string, unknown>)["message"],
        "Brainiac is still reading this file. Try again in a minute.",
      );
      const pages = [CERTIFICATE];
      equal(installFile(sql, key, fileJob(sql, sha256), { text: CERTIFICATE, pages }, [], T0), "installed");
      const read = { via: "text", confirmed: true, reading: "done", pages: 1, whole: true };
      same(shown(sql, sidecar).reach, read);
      // Confirmed again, it is read again: its pages stay readable meanwhile, and the site doesn't say otherwise.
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
      // Its audit row names the page it read.
      const [audit] = sql.all<{ noteIds: string }>(
        "SELECT noteIds FROM audit WHERE actor = ? ORDER BY id DESC LIMIT 1",
        `connection:${agent.id}`,
      );
      ok(audit?.noteIds.includes(`${fileOwner(sha256)}#p1`), audit?.noteIds);
      // body: false leaves the file out, as it does the body.
      equal(getFileOf(sql, agentCtx, sidecar, { body: false }), undefined);

      // Turning it off needs no passkey and holds on the next call.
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
      return (answer.value as { notes: Array<{ file: Record<string, unknown> }> }).notes.map(
        (note) => note.file,
      );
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

    // Three long pages: the first whole, the second cut where the room ends, the third left out.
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
    // Up to the room and no further, the cut page ending on a whole word.
    const used = thesis["pages"].reduce((n: number, p: { text: string }) => n + p.text.length, 0);
    ok(used <= FILE_TEXT_CHARS && used > FILE_TEXT_CHARS - 40, String(used));
    const last: string = thesis["pages"].at(-1).text;
    ok(/\S$/.test(last) && /^\s/.test(thesisPage(2).slice(last.length)), last.slice(-20));
    equal(
      thesis["message"],
      "2 pages didn't fit whole in this answer. Search for the words you need to find the rest.",
    );

    // A plain-text file is one page, however long: it is cut too, never handed out whole.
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
    // Counted as the answer counts them: a page of emoji never goes over the room, nor splits one.
    const emoji = `a${"📄".repeat(30_000)}`;
    const [wide] = read([cleared(emoji, [emoji])]);
    const widePage = (wide?.["pages"] as Array<{ text: string }> | undefined)?.[0]?.text ?? "";
    // One letter, then pairs: the room ends inside a pair, which is dropped whole.
    equal(widePage.length, FILE_TEXT_CHARS - 1);
    equal(
      Array.from(widePage.slice(1)).every((c) => c === "📄"),
      true,
    );
    // A space at the very edge of how far back the cut looks is still where it stops.
    // Letters the upload checks never take for an encoded run.
    const edge = `${"ä".repeat(FILE_TEXT_CHARS - 200)} ${"ö".repeat(1_000)}`;
    const [atEdge] = read([cleared(edge, [edge])]);
    equal(
      (atEdge?.["pages"] as Array<{ text: string }> | undefined)?.[0]?.text.length,
      FILE_TEXT_CHARS - 200,
    );
    // Text with a space only far from the room's end is cut at the room, not back at that space.
    const dense = `abc ${"漢".repeat(50_000)}`;
    const [han] = read([cleared(dense, [dense])]);
    equal((han?.["pages"] as Array<{ text: string }> | undefined)?.[0]?.text.length, FILE_TEXT_CHARS);
    // Two files in one answer share its room: the second gets what the first left, here none.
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

      // A photo reaches an agent only as the picture, once she shares it with her passkey.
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

      // A type nothing reads stays unread: no prompt, and the agent is told to ask.
      const docx = upload(
        sql,
        key,
        Buffer.from("PK\u0003\u0004word", "latin1"),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      );
      same(shown(sql, docx.sidecar).reach, { via: "none", why: "unsupported" });
      equal(shown(sql, docx.sidecar).prompt, undefined);
      equal(
        message(docx.sidecar),
        "Brainiac can't read this kind of file's text. Ask the person what it says.",
      );

      // What the checks find keeps the text from agents, whatever she confirms.
      const statement = upload(sql, key, Buffer.from("IBAN: DE89 3704 0044 0532 0130 00\n"), "text/plain");
      classifyFile(sql, statement.sha256, "letter", human);
      same(shown(sql, statement.sidecar).reach, { via: "none", why: "secret" });
      equal(
        message(statement.sidecar),
        "It's a vault document: its text never reaches agents. Ask the person for what you need from it.",
      );

      // A PDF waits for its reading; a reading that gives up says so, and only the person starts it again.
      const pdf = upload(sql, key, Buffer.from("%PDF-1.7\nletter"), "application/pdf");
      same(shown(sql, pdf.sidecar).reach, reading("pending"));
      // Its job is handed out and never comes back, as many times as it may be, and then it has failed.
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
      // The person's open tabs hear of it, as they do of any change to a file.
      ok(filesRev(sql) > rev, "a failed reading tells the site");
      equal(
        message(pdf.sidecar),
        "Brainiac couldn't read this file. Ask the person to open it on the site and press Read it again.",
      );
      same(retryFile(sql, pdf.sha256, ctx), { status: "forbidden", reason: "Only you can ask for that." });
      const failedRev = filesRev(sql);
      same(retryFile(sql, pdf.sha256, human), { retried: true });
      ok(filesRev(sql) > failedRev, "reading again tells the site");
      same(shown(sql, pdf.sidecar).reach, reading("pending"));
      same(retryFile(sql, pdf.sha256, human), { retried: false });
      // Read and found to be pictures only, it becomes a scan to share.
      const pictures = { text: undefined, pages: undefined };
      equal(installFile(sql, key, fileJob(sql, pdf.sha256), pictures, [], T0), "installed");
      same(shown(sql, pdf.sidecar).reach, { via: "photo", scan: true, shared: false });

      // A photo no model takes is never sent to be shared: a type models don't read, or one too large.
      const heic = upload(sql, key, Buffer.from("....ftypheic", "latin1"), "image/heic");
      same(shown(sql, heic.sidecar).reach, { via: "photo", scan: false, shared: false, unreadable: "type" });
      equal(shown(sql, heic.sidecar).prompt, undefined);
      equal(message(heic.sidecar), "Models don't read this kind of picture. Ask the person what it shows.");
      // photos says the same, never sending the agent to ask for a share the site doesn't offer.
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

      // A PDF that shows more than its text (a CV with a headshot) stays unclassified: once she confirms it, its
      // text is searched, and the agent is sent to search rather than handed the pages.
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
        `Brainiac searches this file's text but doesn't hand it out whole, since the file shows more than its text. Search for the words you need: its pages come back with file ${cv.sha256}.`,
      );
      ok(shown(sql, cv.sidecar).prompt?.includes("Its text is in search"));

      // Read, and nothing in it: no prompt, since no agent would get anything.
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

      // Offline the laptop's copy has no files, and says so rather than seeming to have none.
      const offline = { ...ctx, offline: { syncedAt: T0, holdsSensitive: true } };
      equal(
        (getFileOf(sql, offline, pdf.sidecar) as Record<string, unknown>)["message"],
        "A file's text isn't kept on this laptop, and your Brainiac record can't be reached right now. Ask again once it's back online.",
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
    // Normal notes the floor can see, each naming an upload it may not reach, and one naming a file that isn't there.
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
    // Shared or not, a photo it can't reach stays unknown.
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
    // And the site doesn't tell her it does: the note is visible, the file isn't.
    for (const id of Object.values(naming)) equal(shown(sql, id).connections[0]?.sees, false, id);
  },

  "a PDF with no page images Brainiac can hand over is reported unreadable, while a JPEG scan or pre-column PDF stays shareable":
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

      // A text-layer PDF vaulted by its checks (an IBAN) has no JPEG page images: never offered as a scan to share.
      // Before its first job finishes, the person's view marks pageImages pending so the site hides the share button.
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
        "This scan's pages aren't images Brainiac can hand over. Ask the person what it shows.",
      );
      same(photoFor(sql, granted.connection, vaulted.sidecar), {
        error: "This scan's pages aren't images Brainiac can hand over. Ask the person what it shows.",
      });
      const vaultedRow = getFile(sql, vaulted.sha256);
      ok(vaultedRow);
      const personView = viewFile(undefined, vaultedRow);
      ok(personView && "pageImages" in personView && personView.pageImages === false);
      const agentView = viewFile(granted.connection, vaultedRow);
      ok(agentView && !("pageImages" in agentView));

      // A Flate-image scan (no text layer, no JPEG page images) is also reported unreadable, with no prompt.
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
        "This scan's pages aren't images Brainiac can hand over. Ask the person what it shows.",
      );
      same(photoFor(sql, granted.connection, flate.sidecar), {
        error: "This scan's pages aren't images Brainiac can hand over. Ask the person what it shows.",
      });

      // A JPEG scan still reports a shareable scan and gets a prompt.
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

      // A PDF whose first reading predates the column migrates with pageImages = null: treated as unknown (shareable),
      // never unreadable, until a re-read finds no page images. If it was already shared, photos refuses it and the
      // person can still turn sharing off.
      const legacy = upload(sql, key, Buffer.from("%PDF-1.7\nlegacy-scan"), "application/pdf");
      equal(
        installFile(sql, key, fileJob(sql, legacy.sha256), { text: "\n", pages: ["\n"], more: true }, [], T0),
        "installed",
      );
      sql.all("ALTER TABLE files DROP COLUMN pageImages");
      sql.all("ALTER TABLE audit DROP COLUMN searched");
      sql.all("DROP TABLE last_searches");
      sql.all("ALTER TABLE approvals DROP COLUMN requesters");
      sql.all("ALTER TABLE connections DROP COLUMN directReads");
      sql.all("DROP INDEX audit_created");
      sql.all("ALTER TABLE audit DROP COLUMN createdNote");
      sql.all("ALTER TABLE audit DROP COLUMN successSeq");
      sql.all("UPDATE meta SET value = ? WHERE key = 'schemaVersion'", String(SCHEMA_VERSION - 7));
      same(migrate(sql), { from: SCHEMA_VERSION - 7, to: SCHEMA_VERSION });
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
      // After a re-read discovers no page images, it becomes unreadable, photos refuses it, and stopping the share works.
      sql.all("UPDATE files SET pageImages = 0 WHERE sha256 = ?", legacy.sha256);
      same(shown(sql, legacy.sidecar).reach, {
        via: "photo",
        scan: true,
        shared: true,
        unreadable: "pages",
      });
      equal(shown(sql, legacy.sidecar).prompt, undefined);
      same(photoFor(sql, granted.connection, legacy.sidecar), {
        error: "This scan's pages aren't images Brainiac can hand over. Ask the person what it shows.",
      });
      ok("file" in shareFile(sql, legacy.sha256, false, human));
      equal(getFile(sql, legacy.sha256)?.sharedAt, null);

      // A PDF vaulted by kind before its first read reports pending/failed reading rather than offering the hidden share.
      const vaultedEarly = upload(sql, key, Buffer.from("%PDF-1.7\npassport-scan"), "application/pdf");
      ok("file" in classifyFile(sql, vaultedEarly.sha256, "passport", human));
      same(shown(sql, vaultedEarly.sidecar).reach, {
        via: "photo",
        scan: true,
        shared: false,
        reading: "pending",
      });
      equal(shown(sql, vaultedEarly.sidecar).prompt, undefined);
      equal(message(vaultedEarly.sidecar), "Brainiac is still reading this file. Try again in a minute.");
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
        "Brainiac couldn't read this file. Ask the person to open it on the site and press Read it again.",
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
