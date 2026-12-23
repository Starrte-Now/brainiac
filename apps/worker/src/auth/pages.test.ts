import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vite-plus/test";

import { authScript, landing } from "./pages.ts";

const ORIGIN = "https://kipi.test";
const CLERK = "https://example-1.clerk.accounts.dev";

describe("landing after sign-in", () => {
  it("goes back to Clerk's authorize step for an MCP client, and nowhere else on Clerk", () => {
    const authorize = `${CLERK}/oauth/authorize-with-immediate-redirect?client_id=c1&state=s1`;
    expect(landing(authorize, ORIGIN, CLERK)).toBe(authorize);
    expect(landing(`${CLERK}/oauth/authorize?client_id=c1`, ORIGIN, CLERK)).toBe(
      `${CLERK}/oauth/authorize?client_id=c1`,
    );
    for (const elsewhere of [
      `${CLERK}/v1/tickets/accept?ticket=t1`,
      `${CLERK}/oauth/authorize/../../v1/tickets/accept`,
      `${CLERK}/`,
      "https://example-1.clerk.accounts.dev.evil.example/oauth/authorize",
      "http://example-1.clerk.accounts.dev/oauth/authorize",
      "https://evil.example/oauth/authorize",
      "//evil.example/oauth/authorize",
      String.raw`/\evil.example`,
      "javascript:alert(1)",
    ])
      expect(landing(elsewhere, ORIGIN, CLERK)).toBe(`${ORIGIN}/account`);
    expect(landing(authorize, ORIGIN)).toBe(`${ORIGIN}/account`);
  });

  it("stays on this origin for the site's own pages, and lands on the account page without one", () => {
    expect(landing("/approvals/a1?x=1", ORIGIN, CLERK)).toBe(`${ORIGIN}/approvals/a1?x=1`);
    expect(landing(null, ORIGIN, CLERK)).toBe(`${ORIGIN}/account`);
    expect(landing("", ORIGIN, CLERK)).toBe(`${ORIGIN}/account`);
  });
});

interface KipiAuth {
  ready: Promise<void>;
  signIn: (element: object, landsOn: string) => boolean;
  passkeySignIn: () => Promise<boolean>;
}

/** `/auth.js` in a browser that runs one passkey request at a time, with a Clerk form that opens an autofill request
 * unless told it isn't supported and, like the real one, leaves it open when unmounted (#273). */
async function signInBrowser() {
  let pending = false;
  let shown: Promise<void> | undefined;
  const get = async ({ mediation }: { mediation?: string }) => {
    if (pending) throw new DOMException("A request is already pending.", "OperationError");
    pending = true;
    if (mediation === "conditional") return new Promise(() => {});
    pending = false;
    return { toJSON: () => ({ id: "passkey-1" }) };
  };
  const sessions: Array<string> = [];
  const Clerk = {
    __internal_isWebAuthnAutofillSupported: async () => true,
    load: async () => {},
    mountSignIn: () => {
      shown = Clerk.__internal_isWebAuthnAutofillSupported().then((supported) => {
        if (supported) get({ mediation: "conditional" }).catch(() => {});
      });
    },
    unmountSignIn: () => {},
    client: {
      signIn: {
        create: async ({ ticket }: { ticket: string }) => ({
          status: "complete",
          createdSessionId: `session for ${ticket}`,
        }),
      },
    },
    setActive: async ({ session }: { session: string }) => void sessions.push(session),
  };
  const window: { Clerk: typeof Clerk; kipiAuth?: KipiAuth } = { Clerk };
  const script = authScript({
    dev: false,
    clerk: { key: "pk_test_fixture", frontendApi: "https://clerk.kipi.test" },
  });
  runInNewContext(await script.text(), {
    window,
    getComputedStyle: () => ({ getPropertyValue: () => " #000" }),
    document: {
      documentElement: {},
      createElement: () => ({ dataset: {} }),
      head: { append: (tag: { onload: () => void }) => tag.onload() },
    },
    navigator: { credentials: { get } },
    PublicKeyCredential: { parseRequestOptionsFromJSON: (options: unknown) => options },
    fetch: async (path: string) =>
      Response.json(path.endsWith("/options") ? { options: {} } : { ticket: "ticket-1" }),
  });
  if (!window.kipiAuth) throw new Error("auth.js set no kipiAuth");
  return { auth: window.kipiAuth, sessions, formShown: () => shown };
}

describe("signing in with a passkey", () => {
  it("isn't refused by the browser because Clerk's form is waiting for autofill", async () => {
    const { auth, sessions, formShown } = await signInBrowser();
    await auth.ready;
    auth.signIn({}, "/account");
    await formShown();
    expect(await auth.passkeySignIn()).toBe(true);
    expect(sessions).toEqual(["session for ticket-1"]);
  });
});
