import { deepStrictEqual as same, equal, match, ok } from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  allowScope,
  auditOf,
  callTool,
  connect,
  dataKey,
  FILL_MS,
  forgetSecret,
  grant,
  listSecrets,
  migrate,
  mutate,
  pendingFills,
  releaseFill,
  restrict,
  saveSecret,
  unused,
} from "../src/index.ts";
import type { Connection, Context, Level, Released, Signature, ToolContext, Sql } from "../src/index.ts";
import type { Case } from "./cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const human: Context = { actor: "human", now: T0 };
const via = (connection: Connection, now = T0): Context => ({
  actor: `connection:${connection.id}`,
  connection,
  now,
});
const PAGE = "https://campus.tum.de/apply";
const PASSWORD = "nadia-PORTAL-canary-4471";

let signatures = 0;
const signature = () => ({ credentialId: "passkey-1", counter: ++signatures, assertion: "{}" });

function setUp(sql: Sql, level: Level = "write") {
  migrate(sql);
  const key = dataKey(sql, { current: "a stage's vault key", previous: undefined });
  const saved = saveSecret(
    sql,
    key,
    { name: "portal.tum", value: PASSWORD, domain: "https://campus.tum.de/login" },
    human,
  );
  same(saved, { secret: { name: "portal.tum", domain: "campus.tum.de", policy: "ask" } });
  let agent = connect(sql, { kind: "cli" }, T0);
  if (level !== "propose") {
    const granted = grant(
      sql,
      { connectionId: agent.id, level, sensitive: false, holdDays: 0, rev: agent.rev },
      signature(),
    );
    ok("connection" in granted, JSON.stringify(granted));
    agent = granted.connection;
  }
  return { key, agent };
}

const FIELDS = [
  { field: "Username", value: "nadia.karim" },
  { field: "Password", secret: "portal.tum" },
];

function ask(sql: Sql, agent: Connection, url = PAGE, fields: unknown = FIELDS) {
  const answer = callTool(sql, "fill_form", { url, fields }, via(agent));
  ok(answer.ok, JSON.stringify(answer));
  return answer.value;
}

function waiting(sql: Sql, agent: Connection): string {
  const answer = ask(sql, agent);
  equal(answer.status, "waiting", JSON.stringify(answer));
  ok("fill" in answer && answer.fill);
  return answer.fill;
}

const forbidden = (answer: object) => {
  ok("status" in answer);
  equal(answer.status, "forbidden");
};
const releaseError = (released: Released) => {
  ok("error" in released, JSON.stringify(released));
  return released.error;
};
const values = (released: Released) => {
  ok("fields" in released, JSON.stringify(released));
  return released.fields;
};

function assertProof(sql: Sql, challenge: string, signed: Signature, now = T0): void {
  const [row] = sql.all<{
    planHash: string;
    items: string;
    assertion: string;
    credentialId: string;
    at: number;
    usedAt: number | null;
    actor: string;
  }>(
    "SELECT planHash, items, assertion, credentialId, at, usedAt, actor FROM approvals WHERE planHash = ?",
    challenge,
  );
  ok(row);
  ok(!row.items.includes(PASSWORD), row.items);
  equal(createHash("sha256").update(row.items).digest("base64url"), challenge);
  same(
    {
      planHash: row.planHash,
      assertion: row.assertion,
      credentialId: row.credentialId,
      at: row.at,
      usedAt: row.usedAt,
      actor: row.actor,
    },
    {
      planHash: challenge,
      assertion: signed.assertion,
      credentialId: signed.credentialId,
      at: now,
      usedAt: now,
      actor: "human",
    },
  );
  same(unused(sql), []);
}

export const fillCases: Record<string, Case> = {
  "an agent's fill waits for the person and never carries a secret's value": (sql) => {
    const { agent } = setUp(sql);
    const answer = ask(sql, agent);
    equal(answer.status, "waiting");
    ok("next" in answer);
    match(answer.next, /open https:\/\/campus\.tum\.de\/apply and press Fill/);
    const stored = JSON.stringify(sql.all("SELECT * FROM fills"));
    const listed = pendingFills(sql, "https://campus.tum.de/other-page", human);
    for (const text of [JSON.stringify(answer), stored, JSON.stringify(listed)])
      ok(!text.includes(PASSWORD), text);
    same(Array.isArray(listed) && listed.map((fill) => fill.fields), [FIELDS]);
    same(pendingFills(sql, "https://kth.se/apply", human), []);
    forbidden(pendingFills(sql, PAGE, via(agent)));
    forbidden(releaseFill(sql, new Uint8Array(32), answer.fill, PAGE, via(agent)));
  },

  "a page that imitates the secret's domain is refused as phishing, and another domain is refused": (sql) => {
    const { agent } = setUp(sql);
    for (const url of [
      "https://campus.tum.de.login-check.example/apply",
      "https://campus-tum.de/apply",
      "https://xn--tm-xka.de/apply",
    ]) {
      const answer = ask(sql, agent, url);
      equal(answer.status, "refused", url);
      match(answer.message, /phishing/, url);
    }
    const elsewhere = ask(sql, agent, "https://kth.se/apply");
    equal(elsewhere.status, "refused");
    match(elsewhere.message, /saved for campus\.tum\.de, and kth\.se isn't on it/);
    const dressed = callTool(
      sql,
      "fill_form",
      { url: "https://campus.tum.de@evil.example/apply", fields: FIELDS },
      via(agent),
    );
    ok(!dressed.ok);
    const plain = callTool(
      sql,
      "fill_form",
      { url: "http://campus.tum.de/apply", fields: FIELDS },
      via(agent),
    );
    ok(!plain.ok && /https/.test(plain.error));
    equal(sql.all("SELECT * FROM fills").length, 0);
  },

  "only a write connection asks for fills, and each field is a value or a secret": (sql) => {
    const { agent } = setUp(sql, "propose");
    equal(ask(sql, agent).status, "forbidden");
    const reader = connect(sql, { kind: "cli" }, T0);
    const read = grant(
      sql,
      { connectionId: reader.id, level: "read", sensitive: false, holdDays: 3, rev: reader.rev },
      signature(),
    );
    ok("connection" in read);
    equal(ask(sql, read.connection).status, "forbidden");
    const writer = setUp(sql).agent;
    const both = callTool(
      sql,
      "fill_form",
      { url: PAGE, fields: [{ field: "Password", value: "x", secret: "portal.tum" }] },
      via(writer),
    );
    ok(!both.ok && /either a value or a secret/.test(both.error));
    const none = callTool(sql, "fill_form", { url: PAGE, fields: [] }, via(writer));
    ok(!none.ok);
    saveSecret(sql, setUp(sql).key, { name: "passport.uto.abc", value: "XK1234567" }, human);
    const unknown = callTool(
      sql,
      "fill_form",
      { url: PAGE, fields: [{ field: "Password", secret: "portal.kth" }] },
      via(writer),
    );
    ok(!unknown.ok);
    equal(
      unknown.error.split("\n\n")[0],
      "No secret named portal.kth. Secrets saved for campus.tum.de: portal.tum.",
    );
  },

  "the person's Fill releases values once, on the saved domain, with their passkey for an ask secret": (
    sql,
  ) => {
    const { key, agent } = setUp(sql);
    const fill = waiting(sql, agent);
    match(
      releaseError(releaseFill(sql, key, fill, "https://campus.tum.de.login-check.example/", human)),
      /only imitates campus\.tum\.de/,
    );
    match(
      releaseError(releaseFill(sql, key, fill, "https://kth.se/", human)),
      /for campus\.tum\.de, not this page/,
    );
    const first = releaseFill(sql, key, fill, PAGE, human);
    ok("challenge" in first, JSON.stringify(first));
    equal(first.host, "campus.tum.de");
    const wrong = releaseFill(sql, key, fill, PAGE, human, {
      challenge: "something else",
      signature: signature(),
    });
    ok("error" in wrong);
    const signed = signature();
    same(
      values(releaseFill(sql, key, fill, PAGE, human, { challenge: first.challenge, signature: signed })),
      [
        { field: "Username", value: "nadia.karim" },
        { field: "Password", value: PASSWORD },
      ],
    );
    assertProof(sql, first.challenge, signed);
    match(
      releaseError(
        releaseFill(sql, key, fill, PAGE, human, {
          challenge: first.challenge,
          signature: signature(),
        }),
      ),
      /ran out or was used/,
    );
    const [call] = auditOf(sql, agent.id);
    same([call?.tool, call?.secretName], ["fill", "portal.tum"]);
  },

  "a signature over one fill can't release another": (sql) => {
    const { key, agent } = setUp(sql);
    const one = waiting(sql, agent);
    const two = waiting(sql, agent);
    const first = releaseFill(sql, key, one, PAGE, human);
    ok("challenge" in first);
    ok(
      "error" in
        releaseFill(sql, key, two, PAGE, human, { challenge: first.challenge, signature: signature() }),
    );
  },

  "allow fills without asking, only after the person's passkey made it allow; never fills nothing": (sql) => {
    const { key, agent } = setUp(sql);
    const loosen = saveSecret(sql, key, { name: "portal.tum", policy: "allow" }, human);
    ok("challenge" in loosen, JSON.stringify(loosen));
    ok(
      "error" in
        saveSecret(sql, key, { name: "portal.tum", policy: "allow" }, human, {
          challenge: "other",
          signature: signature(),
        }),
    );
    const allowSigned = signature();
    same(
      saveSecret(sql, key, { name: "portal.tum", policy: "allow" }, human, {
        challenge: loosen.challenge,
        signature: allowSigned,
      }),
      {
        secret: { name: "portal.tum", domain: "campus.tum.de", policy: "allow" },
      },
    );
    assertProof(sql, loosen.challenge, allowSigned);
    same(values(releaseFill(sql, key, waiting(sql, agent), PAGE, human))[1], {
      field: "Password",
      value: PASSWORD,
    });
    ok("challenge" in saveSecret(sql, key, { name: "portal.tum", domain: "tum.de" }, human));
    ok(
      "error" in
        saveSecret(sql, key, { name: "portal.tum", domain: "tum.de" }, human, {
          challenge: loosen.challenge,
          signature: signature(),
        }),
    );
    same(saveSecret(sql, key, { name: "portal.tum", policy: "never" }, human), {
      secret: { name: "portal.tum", domain: "campus.tum.de", policy: "never" },
    });
    const refused = ask(sql, agent);
    equal(refused.status, "refused");
    match(refused.message, /never to be filled/);
    forbidden(saveSecret(sql, key, { name: "portal.tum", policy: "ask" }, via(agent)));
  },

  "an allow signature can't be used again, even from a passkey that keeps no counter, after the secret is forgotten":
    (sql) => {
      const { key } = setUp(sql);
      const counterless = { credentialId: "synced-passkey", counter: 0, assertion: "{}" };
      const input = { name: "portal.kth", value: "x", domain: "kth.se", policy: "allow" };
      const first = saveSecret(sql, key, input, human);
      ok("challenge" in first);
      ok(
        "secret" in
          saveSecret(sql, key, input, human, { challenge: first.challenge, signature: counterless }),
      );
      forgetSecret(sql, "portal.kth", human);
      ok(
        "error" in saveSecret(sql, key, input, human, { challenge: first.challenge, signature: counterless }),
      );
      const again = saveSecret(sql, key, input, human);
      ok("challenge" in again && again.challenge !== first.challenge);
    },

  "an allow check saves only the value it was made for, and names no value in the clear": (sql) => {
    const { key } = setUp(sql);
    const input = { name: "portal.lmu", value: "the-value-she-saw", domain: "lmu.de", policy: "allow" };
    const asked = saveSecret(sql, key, input, human);
    ok("challenge" in asked);
    const swapped = saveSecret(sql, key, { ...input, value: "a-value-she-never-saw" }, human, {
      challenge: asked.challenge,
      signature: signature(),
    });
    same(swapped, { error: "This secret changed since you signed. Sign again." });
    ok(!JSON.stringify(listSecrets(sql, human)).includes("portal.lmu"));
    const otherKey = new Uint8Array(32).fill(9);
    const elsewhere = saveSecret(sql, otherKey, input, human);
    ok("challenge" in elsewhere && elsewhere.challenge !== asked.challenge);
    ok(
      "secret" in saveSecret(sql, key, input, human, { challenge: asked.challenge, signature: signature() }),
    );
  },

  "a fill is judged again when the person presses Fill: a secret moved or removed since doesn't go": (
    sql,
  ) => {
    const { key, agent } = setUp(sql);
    const moved = waiting(sql, agent);
    same(saveSecret(sql, key, { name: "portal.tum", domain: "kth.se" }, human), {
      secret: { name: "portal.tum", domain: "kth.se", policy: "ask" },
    });
    match(releaseError(releaseFill(sql, key, moved, PAGE, human)), /saved for kth\.se/);
    saveSecret(sql, key, { name: "portal.tum", domain: "campus.tum.de" }, human);
    const removed = waiting(sql, agent);
    sql.all("DELETE FROM secrets");
    match(releaseError(releaseFill(sql, key, removed, PAGE, human)), /removed from your vault/);
  },

  "a fill runs out, and one from a disconnected agent doesn't go": (sql) => {
    const { key, agent } = setUp(sql);
    const fill = waiting(sql, agent);
    const later: Context = { ...human, now: T0 + FILL_MS };
    match(releaseError(releaseFill(sql, key, fill, PAGE, later)), /ran out/);
    same(pendingFills(sql, PAGE, later), []);
    const limited = connect(sql, { kind: "cli" }, T0);
    const writer = grant(sql, { ...limited, connectionId: limited.id, level: "write" }, signature());
    ok("connection" in writer);
    const queued = waiting(sql, writer.connection);
    ok("connection" in restrict(sql, limited.id, { selection: { notes: [], folders: [], types: [] } }));
    ok("error" in releaseFill(sql, key, queued, PAGE, human));
    const kept = waiting(sql, agent);
    sql.all("DELETE FROM connections WHERE id = ?", agent.id);
    match(releaseError(releaseFill(sql, key, kept, PAGE, human)), /disconnected/);
  },

  "direct reads need a separate approval; an identity number comes masked and never stays in": (sql) => {
    const { key, agent } = setUp(sql, "read");
    saveSecret(sql, key, { name: "passport.uto", value: "A1234567" }, human);
    saveSecret(sql, key, { name: "bank.pin", value: "pin-NEVER-8093", policy: "never" }, human);
    const passport = mutate(
      sql,
      {
        op: "create",
        path: "identity/passport.md",
        raw: '---\nid: 01M9SECRETREAD0000000000PP\ntype: IdDocument\ntitle: Passport\nkind: passport\nnumber: "secret:passport.uto"\n---\n',
        class: "sensitive",
      },
      human,
    );
    equal(passport.status, "applied", JSON.stringify(passport));
    const read = (connection: Connection, extra: Partial<ToolContext> = { key }) =>
      callTool(
        sql,
        "get",
        { secrets: ["portal.tum", "passport.uto", "bank.pin", "portal.none"] },
        {
          ...via(connection),
          ...extra,
        },
      );
    const floor = read(agent);
    ok(!floor.ok && /sensitive scope/.test(floor.error), JSON.stringify(floor));
    const granted = grant(
      sql,
      { connectionId: agent.id, level: "read", sensitive: true, holdDays: 0, rev: agent.rev },
      signature(),
    );
    ok("connection" in granted, JSON.stringify(granted));
    equal(read(granted.connection).ok, false, "sensitive notes alone must not unlock the vault");
    const requested = allowScope(sql, agent.id, "directReads", true);
    ok("challenge" in requested);
    equal(read(granted.connection).ok, false, "an unsigned request changes nothing");
    const signed = { challenge: requested.challenge, signature: signature() };
    const direct = allowScope(sql, agent.id, "directReads", true, signed);
    ok("connection" in direct);
    equal(
      read(granted.connection).ok,
      false,
      "a call started without direct reads cannot gain them mid-call",
    );
    equal(read(direct.connection, { key, background: true }).ok, false);
    const answer = read(direct.connection);
    ok(answer.ok, JSON.stringify(answer));
    const { secrets = [], missing } = answer.value;
    const [tum, uto, pin] = secrets;
    same(tum, { name: "portal.tum", domain: "campus.tum.de", policy: "ask", value: PASSWORD });
    ok(uto && "masked" in uto);
    same([uto.name, uto.masked, "value" in uto], ["passport.uto", "*****567", false]);
    ok(pin && "withheld" in pin);
    same([pin.name, typeof pin.withheld, "value" in pin], ["bank.pin", "string", false]);
    same(missing, ["secret:portal.none"]);
    ok(!JSON.stringify(answer).includes("A1234567") && !JSON.stringify(answer).includes("NEVER-8093"));
    same(
      auditOf(sql, agent.id)[0]?.notes.map((n) => n.path),
      ["secret:portal.tum", "secret:passport.uto"],
    );
    const offline = read(direct.connection, { key, offline: { syncedAt: T0, sensitive: "all" } });
    ok(!offline.ok && /laptop/.test(offline.error), JSON.stringify(offline));
    const keyless = read(direct.connection, {});
    ok(!keyless.ok, JSON.stringify(keyless));
    const described = callTool(sql, "describe", { sections: ["secrets"] }, via(granted.connection));
    ok(
      described.ok && "secrets" in described.value && !JSON.stringify(described).includes(PASSWORD),
      JSON.stringify(described),
    );
    same(
      described.value.secrets?.map((s) => s.name),
      ["bank.pin", "passport.uto", "portal.tum"],
    );
    // Its name says it's an ID, whether or not a note was kept for it.
    saveSecret(sql, key, { name: "national-id.uto", value: "ID7654321" }, human);
    const alone = callTool(sql, "get", { secrets: ["national-id.uto"] }, { ...via(direct.connection), key });
    ok(alone.ok && !JSON.stringify(alone).includes("ID7654321") && /\*{6}321/.test(JSON.stringify(alone)));
    const plain = callTool(sql, "describe", {}, via(granted.connection));
    ok(plain.ok && !("secrets" in plain.value));
    const revoked = allowScope(sql, agent.id, "directReads", false);
    ok("connection" in revoked && revoked.connection.sensitive);
    equal(read(direct.connection).ok, false, "even a previously loaded grant is stale");
    ok("error" in allowScope(sql, agent.id, "directReads", true, signed));
    const log = auditOf(sql, agent.id);
    same(
      log.filter((c) => c.tool.startsWith("Direct reads")).map((c) => c.tool),
      ["Direct reads stopped", "Direct reads allowed"],
    );
    ok(!JSON.stringify(log).includes(PASSWORD));
  },

  "an ID number with no saved site fills on any site the person's passkey names, never on one that imitates theirs":
    (sql) => {
      const { key, agent } = setUp(sql);
      saveSecret(sql, key, { name: "passport.uto", value: "XK1234567" }, human);
      const fields = [{ field: "Passport number", secret: "passport.uto" }];
      const request = (url: string) => {
        const answer = callTool(sql, "fill_form", { url, fields }, via(agent));
        ok(answer.ok, JSON.stringify(answer));
        return answer.value;
      };
      sql.all("UPDATE secrets SET proposalId = 'p1' WHERE name = 'passport.uto'");
      match(JSON.stringify(request("https://kth.se/apply")), /waits on the person accepting/);
      sql.all("UPDATE secrets SET proposalId = NULL WHERE name = 'passport.uto'");

      for (const url of ["https://kth.se/apply", "https://visa.example/form"]) {
        const answer = request(url);
        equal(answer.status, "waiting", JSON.stringify(answer));
        ok("fill" in answer);
        const asked = releaseFill(sql, key, answer.fill, url, human);
        ok("challenge" in asked, "each site takes the passkey, whatever was approved before");
        equal(asked.host, new URL(url).host);
        const done = releaseFill(sql, key, answer.fill, url, human, {
          challenge: asked.challenge,
          signature: signature(),
        });
        same(done, { fields: [{ field: "Passport number", value: "XK1234567" }] });
      }
      for (const url of ["https://campus-tum.de/apply", "https://campus.tum.de.login-check.example/apply"]) {
        const answer = request(url);
        equal(answer.status, "refused");
        const message = String("message" in answer && answer.message);
        match(message, /phishing/);
        ok(!message.includes("imitates campus.tum.de"), "it names no other site the person has secrets for");
      }
      saveSecret(sql, key, { name: "bank.login", value: "hunter2-hunter2" }, human);
      const posing = mutate(
        sql,
        {
          op: "create",
          path: "identity/passport.md",
          raw: '---\nid: 01M6AM78G0STS7TB29G7A10HRF\ntype: IdDocument\ntitle: Passport\nkind: passport\nissuer: UTO\nnumber: "secret:bank.login"\n---\n',
          class: "sensitive",
        },
        human,
      );
      equal(posing.status, "applied", JSON.stringify(posing));
      const password = callTool(
        sql,
        "fill_form",
        { url: "https://kth.se/apply", fields: [{ field: "Passport number", secret: "bank.login" }] },
        via(agent),
      );
      match(JSON.stringify(password), /no saved domain/, "a note can't make a password an ID number");
      const loosened = saveSecret(sql, key, { name: "passport.uto", policy: "allow" }, human);
      ok("error" in loosened, "it can never fill without asking while it has no site");
    },

  "a secret with no saved domain fills nowhere, and a new secret needs its value": (sql) => {
    const { key, agent } = setUp(sql);
    saveSecret(sql, key, { name: "portal.tum", domain: null }, human);
    const refused = ask(sql, agent);
    ok("message" in refused);
    match(refused.message, /no saved domain/);
    ok("error" in saveSecret(sql, key, { name: "portal.kth", domain: "kth.se" }, human));
    ok("error" in saveSecret(sql, key, { name: "portal.kth", value: "x", domain: "localhost" }, human));
    ok("error" in saveSecret(sql, key, { name: "Portal KTH", value: "x" }, human));
  },
};
