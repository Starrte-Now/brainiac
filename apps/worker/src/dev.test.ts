import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { devUserId, vouched } from "./auth/identity.ts";
import { devSession, FIXTURE_STUDENT, mcpTokenUser, serveDev } from "./dev.ts";
import type { DevRecord } from "./dev.ts";
import { serveMcp } from "./mcp/handler.ts";

const ORIGIN = "https://brainiac.test";
const TOKEN = "a-dev-sign-in-token-for-tests";

/** Where the sign-in answer sends the page. */
const landsOn = async (res: Response) => {
  const body: unknown = await res.json();
  return body && typeof body === "object" && "location" in body ? body.location : undefined;
};

type SeedAnswer = Awaited<ReturnType<DevRecord["seedIfEmpty"]>>;

/**
 * A record that answers every seed with `answer` and keeps what it was asked. The real seedIfEmpty (all or none, only
 * while empty) is tested on the Base DO in workerd (test/base.test.ts); this tests the route around it.
 */
function stubRecord(answer: SeedAnswer) {
  const asked: Array<Parameters<DevRecord["seedIfEmpty"]>> = [];
  /** The dev token's connection once its first call made it, at the floor, and every grant asked of it. */
  let connection: Awaited<ReturnType<DevRecord["activity"]>>[number]["connection"] | undefined;
  const grants: Array<Parameters<DevRecord["grant"]>[0]> = [];
  const record: DevRecord = {
    waitForIndex: async () => "indexed",
    seedIfEmpty: async (...args) => {
      asked.push(args);
      return answer;
    },
    tool: async ({ oauthClientId }) => {
      connection ??= { id: "c1", rev: 0, oauthClientId, level: "propose", sensitive: false, holdDays: 3 };
    },
    activity: async () => (connection ? [{ connection }] : []),
    // As the record does: a plan made for another revision of the connection is refused.
    grant: async (plan) => {
      grants.push(plan);
      if (!connection || plan.connectionId !== connection.id || plan.rev !== connection.rev)
        return { error: "This connection changed since you signed. Sign again." };
      connection = { ...connection, ...plan, rev: connection.rev + 1 };
      return { connection };
    },
  };
  return { record, asked, grants };
}

function setup(answer: SeedAnswer = { status: "applied" }) {
  /** Each person's record by user id, made on first use like the base registry's. */
  const bases = new Map<string, ReturnType<typeof stubRecord>>();
  const recordOf = async (userId: string) => {
    const base = bases.get(userId) ?? stubRecord(answer);
    bases.set(userId, base);
    return base.record;
  };
  /** The changes a dev session's stand-in check was kept for (index.ts writes them to the record's row). */
  const stoodIn: Array<string> = [];
  const standIn = async (action: string) => (stoodIn.push(action), true);
  /** What the sign-in page does with the link: POST its query, the fragment's token in the header. */
  const signIn = (query: string, token = TOKEN) =>
    serveDev(
      new Request(`${ORIGIN}/dev/sign-in?${query}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      }),
      TOKEN,
      recordOf,
      standIn,
    );
  return { signIn, bases, recordOf, standIn, stoodIn };
}

/** The cookie a response set, as a browser sends it back. */
const cookieOf = (res: Response) => res.headers.get("set-cookie")?.split(";")[0] ?? "";

/** A request from this origin's own page, carrying `cookie`. */
const fromPage = (path: string, cookie: string, origin = ORIGIN, body?: object) =>
  new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/json" },
    ...(body && { body: JSON.stringify(body) }),
  });

/** For the routes that never stand in for a check. */
const noStandIn = () => Promise.reject(new Error("nothing here stands in for a passkey check"));

/** Who a response's cookie signs in, under the stage's dev token or another. */
const whoIs = (res: Response, devToken = TOKEN) => devSession(fromPage("/", cookieOf(res)), devToken);

describe("dev sign-in", () => {
  it("signs the holder of the token in as the fixture student", async () => {
    const { signIn } = setup();
    const res = await signIn("");
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly.*Secure.*Max-Age=\d+/);
    const who = await whoIs(res.clone());
    expect(who?.userId).toBe(devUserId(FIXTURE_STUDENT.email));
    expect(await landsOn(res)).toBe(`${ORIGIN}/account`);
    // A new session of the same account, which can't approve: it has checked no passkey.
    const again = await whoIs(await signIn(""));
    expect(again?.userId).toBe(who?.userId);
    expect(again?.sessionId).not.toBe(who?.sessionId);
    expect(again && vouched(again)).toBe(false);
  });

  it("serves the link's page without the token, and nothing without the right one", async () => {
    const { signIn, recordOf } = setup();
    // The token stays in the link's fragment, so the page itself needs none and sets nothing.
    const page = await serveDev(new Request(`${ORIGIN}/dev/sign-in?as=x`), TOKEN, recordOf, noStandIn);
    expect(page.status).toBe(200);
    expect(page.headers.get("set-cookie")).toBeNull();
    for (const token of ["", "wrong", `${TOKEN}x`]) {
      const res = await signIn("", token);
      expect(res.status).toBe(404);
      expect(res.headers.get("set-cookie")).toBeNull();
    }
  });

  it("makes a separate fixture account per tag, and refuses tags that aren't plain", async () => {
    const { signIn } = setup();
    expect((await whoIs(await signIn("as=e2e-1")))?.userId).toBe(devUserId("nadia.karim+e2e-1@example.edu"));
    expect((await signIn(`as=${encodeURIComponent("x@evil.example")}`)).status).toBe(404);
  });

  it("only lands within the site", async () => {
    const { signIn } = setup();
    expect(await landsOn(await signIn("next=/consent?x=1"))).toBe(`${ORIGIN}/consent?x=1`);
    for (const next of [
      "//evil.example/",
      "https://evil.example/",
      String.raw`/\evil.example/`,
      "/.//evil.example/",
      "",
    ]) {
      const location = await landsOn(await signIn(`next=${encodeURIComponent(next)}`));
      expect(new URL(String(location)).origin).toBe(ORIGIN);
    }
  });

  it("takes no session another dev token signed, a rotated one's included", async () => {
    const { signIn } = setup();
    const res = await signIn("");
    expect(await whoIs(res.clone(), "the-dev-token-after-a-rotation")).toBeUndefined();
    expect(await devSession(fromPage("/", "brainiac_dev=not-a-token"), TOKEN)).toBeUndefined();
  });
});

describe("dev passkey", () => {
  it("stands in for a check of one change, or of the session, only when its own page asks", async () => {
    const { signIn, recordOf, standIn, stoodIn } = setup();
    const cookie = cookieOf(await signIn(""));
    // For one change: kept for that change alone (approval-passkeys.ts `standInApproval`); the session's cookie stays.
    const forChange = await serveDev(
      fromPage("/dev/passkey", cookie, ORIGIN, { action: "a".repeat(64) }),
      TOKEN,
      recordOf,
      standIn,
    );
    expect(forChange.status).toBe(204);
    expect(forChange.headers.get("set-cookie")).toBeNull();
    expect(stoodIn).toEqual(["a".repeat(64)]);
    const named = (action: unknown) =>
      serveDev(fromPage("/dev/passkey", cookie, ORIGIN, { action }), TOKEN, recordOf, standIn);
    for (const action of ["", "a".repeat(129), 7]) expect((await named(action)).status).toBe(400);

    // For the session: it opens vault originals for ten minutes.
    const checked = await serveDev(fromPage("/dev/passkey", cookie), TOKEN, recordOf, standIn);
    expect(checked.status).toBe(204);
    const who = await whoIs(checked);
    expect(who?.userId).toBe(devUserId(FIXTURE_STUDENT.email));
    expect(who && vouched(who)).toBe(true);
    const later = Date.now() + 3 * 60_000;
    expect(who && vouched(who, later)).toBe(true);
    expect(who && vouched(who, later + 10 * 60_000)).toBe(false);

    // A browser sends the cookie with another site's request too, and no session means no check.
    expect(
      (
        await serveDev(
          fromPage("/dev/passkey", cookie, "https://evil.example", { action: "b" }),
          TOKEN,
          recordOf,
          standIn,
        )
      ).status,
    ).toBe(404);
    expect(
      (await serveDev(fromPage("/dev/passkey", "", ORIGIN, { action: "b" }), TOKEN, recordOf, standIn))
        .status,
    ).toBe(404);
    expect(stoodIn).toEqual(["a".repeat(64)]);
  });

  it("signs out", async () => {
    const { signIn, recordOf } = setup();
    const cookie = cookieOf(await signIn(""));
    const out = await serveDev(fromPage("/dev/sign-out", cookie), TOKEN, recordOf, noStandIn);
    expect(out.status).toBe(204);
    expect(out.headers.get("set-cookie")).toMatch(/^brainiac_dev=;.*Max-Age=0/);
  });
});

const noRecord = async () => undefined;

const indexRequest = (authorization: string, body: unknown) =>
  new Request(`${ORIGIN}/dev/wait-for-index?as=index`, {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const unexpectedRecord = () => Promise.reject(new Error("must not read a record"));

describe("dev index barrier", () => {
  it("requires the dev token and a valid revision before reaching the fixture record", async () => {
    expect(
      (
        await serveDev(
          indexRequest("Bearer wrong", { id: "note", rev: 1 }),
          TOKEN,
          unexpectedRecord,
          noStandIn,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await serveDev(
          indexRequest(`Bearer ${TOKEN}`, { id: "note", rev: 0 }),
          TOKEN,
          unexpectedRecord,
          noStandIn,
        )
      ).status,
    ).toBe(400);
    expect(
      (await serveDev(indexRequest(`Bearer ${TOKEN}`, { id: "note", rev: 1 }), TOKEN, noRecord, noStandIn))
        .status,
    ).toBe(410);
  });
});

const mint = (authorization: string, query = "") =>
  serveDev(
    new Request(`${ORIGIN}/dev/token${query}`, { method: "POST", headers: { authorization } }),
    TOKEN,
    noRecord,
    noStandIn,
  );

/** The token /dev/token answers for the account `query` names. */
const minted = async (query = "") => {
  const body: unknown = await (await mint(`Bearer ${TOKEN}`, query)).json();
  return body && typeof body === "object" && "access_token" in body ? String(body.access_token) : "";
};

// initialize calls no tool, so the record is never asked anything.
const unused = () => Promise.reject(new Error("initialize reaches no record"));

describe("dev token", () => {
  it("mints a static token that opens its own account's /mcp, and nothing without the dev token", async () => {
    expect((await mint("Bearer wrong")).status).toBe(404);
    const get = new Request(`${ORIGIN}/dev/token`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect((await serveDev(get, TOKEN, noRecord, noStandIn)).status).toBe(404);

    const token = await minted();
    const tagged = await minted("?as=e2e-1");
    // Static: asking again answers the same token, and each account has its own.
    expect(await minted()).toBe(token);
    expect(tagged).not.toBe(token);

    const opened: Array<string> = [];
    const records = {
      of: async (userId: string) => (opened.push(userId), { tool: unused, authenticate: unused }),
      byId: () => undefined,
    };
    const initialize = (bearer: string, devToken = TOKEN) =>
      serveMcp(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "test", version: "1" },
            },
          }),
        }),
        records,
        devToken ? { devUser: (given) => mcpTokenUser(given, devToken) } : {},
      );
    expect((await initialize(token)).status).toBe(200);
    expect((await initialize(tagged)).status).toBe(200);
    expect(opened).toEqual([devUserId(FIXTURE_STUDENT.email), devUserId("nadia.karim+e2e-1@example.edu")]);

    // One account's token under another's tag, a token made from another dev token (a rotated one), and any token
    // where there is no dev sign-in (prod): all refused, with the challenge that sends a client to sign in.
    const refused = [
      await initialize(`brd_e2e-1_${token.slice("brd_".length)}`),
      await initialize(token, "another-dev-token"),
      await initialize(token, ""),
    ];
    for (const res of refused) {
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain(
        `${ORIGIN}/.well-known/oauth-protected-resource/mcp`,
      );
    }
    expect(opened).toHaveLength(2);
  });
});

describe("dev token, for every kind of tag", () => {
  const hex = "0123456789abcdef".repeat(4);
  /** Tags an account may have: every character class, both ends of the length, and ones shaped like a token. */
  const tags = [
    "a",
    "e2e-1",
    "E2E-1",
    "0",
    "-",
    "a-b-c",
    "x".repeat(40),
    "brd",
    "brd-abc",
    hex.slice(0, 40),
    "ABC",
  ];
  /** Tags that name no account: empty of sense, too long, or with a character that could bend the address. */
  const refusedTags = ["x".repeat(41), "a_b", "a.b", "a+b", "a@b", "a/b", "a b", "ä", "a%0ab"];

  it("gives each account one token that opens that account alone, and no token to a tag that isn't one", async () => {
    const tokens = new Map<string, string>([["", await minted()]]);
    for (const tag of tags) tokens.set(tag, await minted(`?as=${encodeURIComponent(tag)}`));
    // One token an account, the same every time it is asked for.
    expect(new Set(tokens.values()).size).toBe(tokens.size);
    for (const [tag, token] of tokens)
      expect(await minted(tag === "" ? "" : `?as=${encodeURIComponent(tag)}`)).toBe(token);

    const users = new Set<string>();
    for (const [tag, token] of tokens) {
      const user = await mcpTokenUser(token, TOKEN);
      // It opens the account it was made for: the fixture address with the tag, case kept.
      expect(user).toBe(devUserId(tag === "" ? FIXTURE_STUDENT.email : `nadia.karim+${tag}@example.edu`));
      users.add(String(user));
      // Under any other tag, or none, the same secret part opens nothing.
      const secret = token.slice(token.lastIndexOf("_") + 1);
      for (const other of ["", ...tags].filter((name) => name !== tag))
        expect(await mcpTokenUser(`brd_${other === "" ? "" : `${other}_`}${secret}`, TOKEN)).toBeUndefined();
      // Nor does it with any one character of the secret part changed, or one dropped or added.
      for (const at of [0, 31, 63]) {
        const changed = `${secret.slice(0, at)}${secret[at] === "0" ? "1" : "0"}${secret.slice(at + 1)}`;
        expect(await mcpTokenUser(token.replace(secret, changed), TOKEN)).toBeUndefined();
      }
      expect(await mcpTokenUser(token.slice(0, -1), TOKEN)).toBeUndefined();
      expect(await mcpTokenUser(`${token}0`, TOKEN)).toBeUndefined();
      expect(await mcpTokenUser(token.toUpperCase(), TOKEN)).toBeUndefined();
    }
    expect(users.size).toBe(tokens.size);

    for (const tag of refusedTags) {
      expect((await mint(`Bearer ${TOKEN}`, `?as=${encodeURIComponent(tag)}`)).status).toBe(404);
      expect(await mcpTokenUser(`brd_${tag}_${hex}`, TOKEN)).toBeUndefined();
    }
  });

  it("can't be mistaken for a dev session, nor a dev session for it, though one secret signs both", async () => {
    const { signIn } = setup();
    const session = cookieOf(await signIn("")).split("=")[1] ?? "";
    const token = await minted();
    // A session is three dotted parts a JWT signs over; a token is `brd_` and 64 hex digits over `mcp:<address>`.
    expect(session.split(".")).toHaveLength(3);
    expect(token).toMatch(/^brd_[0-9a-f]{64}$/);
    expect(await mcpTokenUser(session, TOKEN)).toBeUndefined();
    expect(await devSession(fromPage("/", `brainiac_dev=${token}`), TOKEN)).toBeUndefined();
    // What a session's signature covers is base64url and a dot; what a token's covers has a colon and an at sign,
    // which base64url has neither of. So no text signed for one is ever the text signed for the other.
    const signed = session.split(".").slice(0, 2).join(".");
    expect(signed).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(`mcp:${FIXTURE_STUDENT.email}`).not.toMatch(/^[A-Za-z0-9_.-]+$/);
  });
});

/** /dev/token with `query`, against one account's record. */
function granting() {
  const base = stubRecord({ status: "applied" });
  const ask = async (query: string, authorization = `Bearer ${TOKEN}`) => {
    const res = await serveDev(
      new Request(`${ORIGIN}/dev/token${query}`, { method: "POST", headers: { authorization } }),
      TOKEN,
      async () => base.record,
      noStandIn,
    );
    const body: unknown = await res.json().catch(() => undefined);
    const connection = body && typeof body === "object" && "connection" in body ? body.connection : undefined;
    return { status: res.status, connection };
  };
  return { ask, grants: base.grants };
}

describe("dev token grants", () => {
  it("sets what the token's connection may do, and leaves what it wasn't asked to change", async () => {
    const { ask, grants } = granting();
    expect(await ask("?level=write&sensitive=1")).toEqual({
      status: 200,
      connection: { level: "write", sensitive: true, holdDays: 3 },
    });
    // Each grant names the connection as it is now, so a second one lands too; the scope it has stays.
    expect(await ask("?hold=0")).toEqual({
      status: 200,
      connection: { level: "write", sensitive: true, holdDays: 0 },
    });
    expect(await ask("?level=read")).toEqual({
      status: 200,
      connection: { level: "read", sensitive: true, holdDays: 0 },
    });
    expect(grants.map((plan) => plan.rev)).toEqual([0, 1, 2]);
  });

  it("grants nothing it wasn't asked for, nothing it can't read, and nothing without the dev token", async () => {
    const { ask, grants } = granting();
    // A plain token: the record isn't even asked.
    expect(await ask("")).toEqual({ status: 200, connection: undefined });
    expect((await ask("?level=admin")).status).toBe(400);
    expect((await ask("?hold=forever")).status).toBe(400);
    expect((await ask("?level=write&hold=-1")).status).toBe(400);
    expect((await ask("?level=write", "Bearer wrong")).status).toBe(404);
    expect(grants).toEqual([]);
  });
});

/** A fixture note, at `path` or where the fixture keeps it. */
const note = (from: string, path = from) => ({
  path,
  raw: readFileSync(join(import.meta.dirname, "../../../fixtures/nadia", from), "utf8"),
  class: "normal",
});
const ROLE = "facts/roles/acme-intern-2025.md";
const PERSON = "people/dr-okafor.md";

/** A /dev/seed request with `body`, as scripts/dev-auth.ts sends it. */
const seedRequest = (body: unknown, authorization = `Bearer ${TOKEN}`, query = "") =>
  new Request(`${ORIGIN}/dev/seed${query}`, {
    method: "POST",
    headers: { authorization },
    body: JSON.stringify(body),
  });

describe("dev seed", () => {
  it("hands the notes to the account's own record as creates by the person", async () => {
    const { bases, recordOf } = setup();
    const seed = (...args: Parameters<typeof seedRequest>) =>
      serveDev(seedRequest(...args), TOKEN, recordOf, noStandIn);
    const notes = [note(ROLE), note(PERSON)];

    expect((await seed({ notes }, "Bearer wrong")).status).toBe(404);
    expect((await seed({ notes: [{ path: "x.md", raw: 1, class: "normal" }] })).status).toBe(400);
    expect(bases.size).toBe(0);

    expect(await (await seed({ notes })).json()).toEqual({ seeded: 2, existing: 0 });
    const [base] = bases.values();
    expect(base?.asked).toEqual([[notes.map((n) => ({ op: "create", ...n })), { actor: "human" }]]);
    // A tagged account gets a record of its own.
    await seed({ notes }, `Bearer ${TOKEN}`, "?as=e2e-1");
    expect(bases.size).toBe(2);
  });

  it("says how many notes a used record already held, and passes on a refusal", async () => {
    const used = setup({ status: "notEmpty", notes: 3 });
    const kept = await serveDev(seedRequest({ notes: [note(ROLE)] }), TOKEN, used.recordOf, noStandIn);
    expect(await kept.json()).toEqual({ seeded: 0, existing: 3 });

    const refusing = setup({ status: "invalid" });
    const refused = await serveDev(seedRequest({ notes: [note(ROLE)] }), TOKEN, refusing.recordOf, noStandIn);
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ result: { status: "invalid" } });
  });
});
