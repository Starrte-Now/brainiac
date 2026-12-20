// The site's own routes beside `/sync`: who is signed in, the record's manifest, its files, its secrets and the
// fills agents asked for, its proposals, the person's passkey approvals, and whether the weekly questions email
// goes out. Each one finds the
// record from the session (through the registry), calls one method on it and maps the answer; none takes a base id
// from the request. A file's bytes never come from here: only a single-use token for the usercontent origin.
import { isEmail, validSelection } from "@kipi/base";
import type { FileToken, Signature } from "@kipi/base";
import { EXTENSION_ORIGIN } from "@kipi/core";
import type { PlanItem } from "@kipi/core";

import { ACTION_LENGTH } from "./auth/identity.ts";
import type { Checked } from "./auth/identity.ts";
import type { Signed } from "./base.ts";
import { draftDownload, packetDownload } from "./drafts.ts";
import type { Env } from "./env.ts";
import { isUsercontent, serveUsercontent } from "./usercontent.ts";

/**
 * The signed-in person and their record, from the session and the registry; `undefined` when nobody is. What their
 * passkey checks allow comes from the Worker's own record of the session signing with a Kipi passkey
 * (auth/approval-passkeys.ts), never from the request's body: `checked` whether it may open an original, and
 * `approval(action)` the proof that it signed for that one change on this record, taken so no other request gets it.
 * Only a request that approves or opens an original asks.
 */
export type Session = () => Promise<
  | {
      readonly userId: string;
      readonly baseId: string;
      checked(): Promise<Checked>;
      approval(action: string): Promise<Signature | undefined>;
    }
  | undefined
>;

/** The largest upload the site takes. */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const SHA = /^[0-9a-f]{64}$/;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/** The most items one review session may cover. */
const REVIEW_ITEMS = 200;
const MIME = /^[a-z0-9][\w.+-]*\/[\w.+-]+$/;
const PERSON = { actor: "human" } as const;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failed = (status: number, error: string) => json({ error }, status);

/**
 * What a request that needs a passkey check gets without one: it asks for one (`needsPasskey`), and the page opens
 * the prompt.
 */
const refused = () => json({ needsPasskey: true, error: "Confirm with your passkey to approve this." }, 403);

/** The person pressing Fill or Dismiss on a fill an agent asked for, in the browser extension or on the site. */
const FILL = /^\/api\/fills\/([0-9A-HJKMNP-TV-Z]{26})(\/dismiss)?$/;

/**
 * A browser sends the session cookie with any request to this site, including one a page on the usercontent
 * origin makes: only this origin's own pages may change anything, and the browser extension may press Fill or
 * Dismiss. Its origin gets no other route, so saving a secret or approving a plan stays on the site.
 */
const trusted = (request: Request, pathname: string) => {
  const origin = request.headers.get("origin");
  return origin === new URL(request.url).origin || (origin === EXTENSION_ORIGIN && FILL.test(pathname));
};

/**
 * The routes for files and the site's data, or `undefined` for a request that isn't one. The usercontent origin
 * answers here and nowhere else; the main origin never serves a file's bytes, so `/f/` is a 404 on it.
 */
export function routeSite(
  request: Request,
  env: Pick<Env, "BASE" | "BLOBS" | "USERCONTENT_ORIGIN" | "TYPST">,
  session: Session,
): Promise<Response> | undefined {
  if (isUsercontent(request, env)) return serveUsercontent(request, env);
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/f/")) return Promise.resolve(failed(404, "Not found"));
  if (!pathname.startsWith("/api/")) return undefined;
  return serveApi(request, env, session, pathname);
}

async function serveApi(
  request: Request,
  env: Pick<Env, "BASE" | "BLOBS" | "USERCONTENT_ORIGIN" | "TYPST">,
  session: Session,
  pathname: string,
): Promise<Response> {
  const post = request.method === "POST";
  if (post ? !trusted(request, pathname) : request.method !== "GET") return failed(403, "Forbidden");
  const file = /^\/api\/files\/([^/]+)\/(token|kind|share|retry)$/.exec(pathname);
  // Every POST but an upload is JSON.
  const body: unknown = post && pathname !== "/api/files" ? await request.json().catch(() => null) : null;
  const person = await session();
  if (!person) return failed(401, "Sign in first.");
  /**
   * The person's passkey check for the change `named` (the plan's hash or the record's challenge a first call
   * answered, or a review's nonce), taken so it counts once: `undefined` when the request names no change, and
   * "refused" when this session made no check for that one. Only the routes that approve call it, once the rest of
   * the request is valid, so a request that would fail anyway never uses up the check.
   */
  const signedFor = async (named: unknown): Promise<Signed | "refused" | undefined> => {
    if (typeof named !== "string" || named.length > ACTION_LENGTH) return undefined;
    const signature = await person.approval(named);
    return signature ? { challenge: named, signature } : "refused";
  };
  const record = env.BASE.get(env.BASE.idFromString(person.baseId));

  if (pathname === "/api/session" && !post) return json({ user: person.userId });
  if (pathname === "/api/onboarding" && !post) return json(await record.onboardingActivity());
  if (pathname === "/api/schema" && !post) return json({ manifest: await record.manifest() });
  if (pathname === "/api/deleted" && !post) {
    const deleted = await record.deleted(PERSON);
    return "status" in deleted ? refusal(deleted) : json({ deleted });
  }
  // What Kipi emails the person, each on unless they turn it off, on its own.
  if (pathname === "/api/emails") {
    if (!post) return json(await record.emails());
    const ask =
      typeof body === "object" && body !== null && "email" in body && "on" in body ? body : undefined;
    if (!isEmail(ask?.email) || typeof ask.on !== "boolean")
      return failed(400, "Say which email, and whether it's on.");
    return json(await record.emails(ask.email, ask.on));
  }
  // A saved draft as a PDF, and an application's packet as a zip: downloads for the person only.
  const draft = /^\/api\/drafts\/([0-9A-HJKMNP-TV-Z]{26})\/pdf$/.exec(pathname)?.[1];
  if (draft !== undefined && !post) return draftDownload(await record.draftRendering(draft), env.TYPST);
  const packet = /^\/api\/applications\/([0-9A-HJKMNP-TV-Z]{26})\/packet$/.exec(pathname)?.[1];
  if (packet !== undefined && !post) return packetDownload(await record.packet(packet), env.TYPST);
  // An encrypted export of the whole record (docs/user/backup.md): what it would hold, starting one with the
  // person's passkey over the record, the key and the snapshot, canceling it, and downloading the archive.
  if (pathname === "/api/export" || pathname.startsWith("/api/export/"))
    return serveExport(request, body, record, person, signedFor, env);
  // The person ends an MCP client's connection (the account page's Disconnect): whatever they granted it is gone,
  // and it starts again from the floor if it calls again.
  if (pathname === "/api/apps/disconnect" && post) {
    const clientId = field(body, "clientId");
    if (typeof clientId !== "string" || clientId.length > 2048) return failed(400, "Say which app.");
    await record.disconnectApp(clientId);
    return json({ disconnected: true });
  }
  // The way back: a disconnected app may connect again, from the floor.
  if (pathname === "/api/apps/allow" && post) {
    const clientId = field(body, "clientId");
    if (typeof clientId !== "string" || clientId.length > 2048) return failed(400, "Say which app.");
    return json({ allowed: await record.allowApp(clientId) });
  }
  // Drift checks of the person's own profiles: paid, so only the signed-in person starts one.
  if (pathname === "/api/profiles/check" && post) return json(await record.checkProfiles());
  const note = /^\/api\/notes\/([0-9A-HJKMNP-TV-Z]{26})(\/(move|classify))?$/.exec(pathname);
  if (note?.[1] !== undefined && post) {
    if (note[3] === "move") return moveNote(body, record, note[1]);
    if (note[3] === "classify") return classifyNote(body, record, note[1]);
    return saveNote(body, record, note[1]);
  }
  if (pathname === "/api/proposals" && !post) {
    const proposals = await record.listProposals(PERSON);
    return "status" in proposals ? refusal(proposals) : json({ proposals });
  }
  const proposal = /^\/api\/proposals\/([0-9A-HJKMNP-TV-Z]{26})$/.exec(pathname)?.[1];
  if (proposal !== undefined && post) return decideProposal(body, record, proposal);
  if (pathname === "/api/review" && post) {
    const ids = typeof body === "object" && body !== null && "noteIds" in body ? body.noteIds : undefined;
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      ids.length > REVIEW_ITEMS ||
      !ids.every((id) => ULID.test(id))
    )
      return failed(400, `Send the ids of the notes to review, up to ${REVIEW_ITEMS}.`);
    return json({ nonce: await record.startReview(ids, PERSON) });
  }
  // Plans waiting for the person's passkey, whoever asked (an agent, the laptop, another tab), as the record keeps
  // them: a page shows these, never a plan from its own URL. Sensitive values load only here, on demand.
  if (pathname === "/api/approvals" && !post) {
    // One plan by its id (an agent's link), or the newest waiting.
    const id = new URL(request.url).searchParams.get("id");
    // The RPC stub's mapped type drops a plan's `unknown` values, so the answer passes through as JSON.
    // oxlint-disable-next-line typescript/await-thenable -- an RPC call is a promise; the stub's type loses that here.
    const approvals: unknown = await record.pendingApprovals(id === null ? undefined : id.slice(0, 64));
    return json({ approvals });
  }
  if (pathname === "/api/approvals/decline" && post) {
    const approvalId = field(body, "approvalId");
    if (typeof approvalId !== "string" || approvalId.length > 64)
      return failed(400, "Say which approval to turn down.");
    return (await record.declineApproval(approvalId))
      ? json({ declined: true })
      : failed(404, "This approval isn't waiting any more.");
  }
  // The person approves a plan a change came back `needsApproval` with: the change cites the approval once. A plan
  // the record kept (`approvalId`) is approved as the record holds it; the site's own tab sends the items it got.
  // Either way `challenge` is the plan's hash the passkey check was made for.
  if (pathname === "/api/approve" && post) {
    const waiting = field(body, "approvalId");
    const items = field(body, "items");
    const kept = typeof waiting === "string" && waiting.length <= 64;
    if (!kept && (!Array.isArray(items) || items.length === 0 || items.length > REVIEW_ITEMS))
      return failed(400, "Send the plan's items, or the id of one waiting.");
    const signed = await signedFor(field(body, "challenge"));
    // A tab from before approvals named their plan's hash would only ask for a passkey again and again.
    if (!signed) return failed(400, "Reload Kipi, then approve this again.");
    if (signed === "refused") return refused();
    // The record hashes the items itself and refuses a plan that isn't the one signed for.
    const plan: Array<PlanItem> = Array.isArray(items) ? items : [];
    const approved = kept ? await record.approveWaiting(waiting, signed) : await record.approve(plan, signed);
    return "error" in approved ? failed(403, approved.error) : json({ approvalId: approved.approvalId });
  }
  if (pathname === "/api/review/open" && post) {
    const nonce = field(body, "nonce");
    if (typeof nonce !== "string") return failed(400, "Send the review's nonce.");
    const signed = await signedFor(nonce);
    if (!signed || signed === "refused") return refused();
    const opened = await record.openReview(nonce, signed, PERSON);
    return "error" in opened ? failed(403, opened.error) : json({ review: opened.review });
  }
  // What keeps each of the person's connections from a note's file, and the prompt that hands it to their Claude.
  const handoffOf = /^\/api\/notes\/([^/]+)\/handoff$/.exec(pathname)?.[1];
  if (handoffOf !== undefined && !post) {
    if (!ULID.test(handoffOf)) return failed(404, "Not found");
    const view = await record.handoff(handoffOf, PERSON);
    return "status" in view || "error" in view ? refusal(view) : json(view);
  }
  const [, citedId, revision] = /^\/api\/notes\/([^/]+)\/revisions\/([1-9]\d*)$/.exec(pathname) ?? [];
  if (!post && citedId && revision) {
    if (!ULID.test(citedId) || !Number.isSafeInteger(Number(revision))) return failed(404, "Not found");
    const snapshot = await record.citedRevision(citedId, Number(revision), PERSON);
    return snapshot ? json(snapshot) : failed(404, "Revision unavailable");
  }
  // Why a note is sensitive, and which other sensitive notes quote it (so the person sees what loosening touches).
  const privacyOf = /^\/api\/notes\/([^/]+)\/privacy$/.exec(pathname)?.[1];
  if (privacyOf !== undefined && !post) {
    if (!ULID.test(privacyOf)) return failed(404, "Not found");
    const view = await record.notePrivacy(privacyOf, PERSON);
    if ("status" in view) return refusal(view);
    return "error" in view ? failed(404, view.error) : json(view);
  }
  if (pathname === "/api/selection" && !post) return json(await record.selectionOptions());
  const selectionFor = /^\/api\/connections\/([\w-]{1,64})\/selection$/.exec(pathname)?.[1];
  if (selectionFor) {
    if (!post) {
      const options = await record.selectionOptions(selectionFor);
      return options ? json(options) : failed(404, "No such connection.");
    }
    const selection = field(body, "selection");
    const rev = field(body, "rev");
    if (typeof rev !== "number" || !validSelection(selection))
      return failed(400, "Choose which notes to include.");
    const signed = await signedFor(field(body, "challenge"));
    if (signed === "refused") return refused();
    const result = await record.selectNotes(selectionFor, rev, selection, signed);
    if ("status" in result) return json(result, 409);
    if ("error" in result) return refusal(result);
    return json({ saved: true });
  }
  const revoke = /^\/api\/connections\/([\w-]{1,64})\/disconnect$/.exec(pathname)?.[1];
  if (revoke && post) {
    if (!(await record.disconnectLaptop(revoke))) return failed(404, "No such laptop.");
    return json({ disconnected: true });
  }
  // Only the person's session can change a scope. Each expansion signs the resulting grant (contract §4).
  const [, connectionId, scope] =
    /^\/api\/connections\/([\w-]{1,64})\/(sensitive|directReads)$/.exec(pathname) ?? [];
  if (connectionId && (scope === "sensitive" || scope === "directReads") && post) {
    const on = field(body, "on");
    if (typeof on !== "boolean") return failed(400, "Say whether to allow this access.");
    // Stopping it needs no passkey, so it never uses up a check made for something else.
    const signed = on ? await signedFor(field(body, "challenge")) : undefined;
    if (signed === "refused") return refused();
    const granted = await record.allowScope(connectionId, scope, on, PERSON, signed);
    if ("status" in granted && granted.status === "needsApproval")
      return json({ needsApproval: true, challenge: granted.challenge }, 409);
    if ("status" in granted || "error" in granted) return refusal(granted);
    return json({ [scope]: granted.connection[scope] });
  }
  // "Help improve search" (packages/base sharing.ts): off holds at once and deletes what was shared; on again lets the
  // record's searches out, a privacy loosening that needs the person's passkey over the `challenge` a first call
  // answers (contract §4).
  if (pathname === "/api/search-sharing") {
    const on = field(body, "on");
    if (post && typeof on !== "boolean") return failed(400, "Say whether to share.");
    const signed = on === true ? await signedFor(field(body, "challenge")) : undefined;
    if (signed === "refused") return refused();
    const shared = await record.searchSharing(
      PERSON,
      typeof on === "boolean" ? { on, ...(signed && { signed }) } : undefined,
    );
    if ("status" in shared && shared.status === "needsApproval")
      return json({ needsApproval: true, challenge: shared.challenge }, 409);
    return "status" in shared || "error" in shared ? refusal(shared) : json(shared);
  }
  if (pathname === "/api/secrets" || pathname.startsWith("/api/fills"))
    return serveSecrets(request, body, record, signedFor);
  if (pathname === "/api/files") {
    if (!post) {
      const files = await record.files(PERSON);
      return "status" in files ? refusal(files) : json({ files });
    }
    const mime = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES) return tooLarge();
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > MAX_UPLOAD_BYTES) return tooLarge();
    if (bytes.byteLength === 0) return failed(400, "That file is empty.");
    const name = fileName(request.headers.get(FILE_NAME));
    const uploaded = await record.upload(
      bytes,
      { mime: MIME.test(mime) ? mime : "application/octet-stream", ...(name !== undefined && { name }) },
      PERSON,
    );
    if ("status" in uploaded || "error" in uploaded) return refusal(uploaded);
    // The RPC stub's mapped type drops the success arm (its MutationResult holds `unknown` values), so it's read
    // as a plain object here.
    const answer: object = uploaded;
    return json({
      file: "file" in answer ? answer.file : undefined,
      sidecar: "sidecar" in answer ? answer.sidecar : undefined,
    });
  }
  const sha256 = file?.[1];
  if (!post || !file || sha256 === undefined || !SHA.test(sha256)) return failed(404, "Not found");
  if (file[2] === "share") {
    const on = field(body, "on");
    if (typeof on !== "boolean") return failed(400, "Say whether your agents may see this photo.");
    const signed = await signedFor(field(body, "challenge"));
    if (signed === "refused") return refused();
    const shared = await record.shareFile(sha256, on, PERSON, signed);
    // Letting agents see a photo loosens privacy: it needs the person's passkey check for `challenge` (contract §4).
    if ("status" in shared && shared.status === "needsApproval")
      return json({ needsApproval: true, challenge: shared.challenge }, 409);
    if ("status" in shared) return refusal(shared);
    return "error" in shared ? refusal(shared) : json({ file: shared.file });
  }
  if (file[2] === "retry") {
    const retried = await record.retryFile(sha256, PERSON);
    return "status" in retried || "error" in retried ? refusal(retried) : json(retried);
  }
  if (file[2] === "kind") {
    const kind = typeof body === "object" && body !== null && "kind" in body ? body.kind : undefined;
    if (typeof kind !== "string") return failed(400, "Say what the file is, like transcript.");
    const signed = await signedFor(field(body, "challenge"));
    if (signed === "refused") return refused();
    const classified = await record.classifyFile(sha256, kind, PERSON, signed);
    // Loosening a kind the person confirmed needs their passkey check for `challenge` (contract §4).
    if ("status" in classified && classified.status === "needsApproval")
      return json({ needsApproval: true, challenge: classified.challenge }, 409);
    if ("status" in classified) return refusal(classified);
    return "error" in classified ? refusal(classified) : json({ file: classified.file });
  }
  if (!env.USERCONTENT_ORIGIN)
    return failed(503, "This stage has no usercontent domain, so it can't show files.");
  // Opening an original takes the session's own check, never one made for a change.
  const { passkey } = await person.checked();
  const minted: FileToken = await record.fileToken(sha256, PERSON, {
    origin: new URL(request.url).origin,
    passkey,
  });
  if ("status" in minted && minted.status === "needsPasskey") return refused();
  if ("status" in minted) return refusal(minted);
  if ("error" in minted) return refusal(minted);
  return json({ url: `${env.USERCONTENT_ORIGIN}/f/${minted.token}`, expiresAt: minted.expiresAt });
}

/**
 * `GET /api/export`: what an export would hold, the latest one's state and the last backup's date.
 * `POST /api/export` (`{ recipient, challenge? }`): the first call answers 409 with the challenge and the inventory;
 * the second, once the session checked a passkey for that challenge, starts it. `POST /api/export/cancel` stops it
 * or withdraws a finished one. `GET /api/export/download` streams the encrypted archive while its window is open,
 * to a session that checked a passkey in the last 10 minutes, as opening a protected original needs.
 */
async function serveExport(
  request: Request,
  body: unknown,
  record: ReturnType<Env["BASE"]["get"]>,
  person: { checked(): Promise<Checked> },
  signedFor: (named: unknown) => Promise<Signed | "refused" | undefined>,
  env: Pick<Env, "BLOBS">,
): Promise<Response> {
  const { pathname } = new URL(request.url);
  const post = request.method === "POST";
  if (pathname === "/api/export" && !post) {
    const state = await record.exportStatus(PERSON);
    return "status" in state ? refusal(state) : json(state);
  }
  if (pathname === "/api/export" && post) {
    const recipient = field(body, "recipient");
    if (typeof recipient !== "string" || recipient.length > 100)
      return failed(400, "Send the age public key (age1…) to encrypt the export to.");
    const signed = await signedFor(field(body, "challenge"));
    if (signed === "refused") return refused();
    const asked = await record.requestExport(recipient, PERSON, signed);
    if ("status" in asked && asked.status === "needsApproval")
      return json({ needsApproval: true, challenge: asked.challenge, inventory: asked.inventory }, 409);
    if ("status" in asked || "error" in asked) return refusal(asked);
    return json({ export: asked.export });
  }
  if (pathname === "/api/export/cancel" && post) {
    const canceled = await record.cancelExport(PERSON);
    return "status" in canceled ? refusal(canceled) : json(canceled);
  }
  if (pathname === "/api/export/download" && !post) {
    if (!(await person.checked()).passkey) return refused();
    const archive = await record.exportDownload(PERSON);
    if (archive !== undefined && "status" in archive) return refusal(archive);
    const object = archive && (await env.BLOBS.get(archive.key));
    if (!archive || !object) return failed(404, "No export is ready to download. Start a new one.");
    return new Response(object.body, {
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(archive.bytes),
        "content-disposition": `attachment; filename="${archive.name}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "repr-digest": `sha-256=:${Buffer.from(archive.sha256, "hex").toString("base64")}:`,
      },
    });
  }
  return failed(404, "Not found");
}

const field = (body: unknown, key: string): unknown =>
  typeof body === "object" && body !== null ? Object.entries(body).find(([k]) => k === key)?.[1] : undefined;

/**
 * The person's secrets and the fills their agents asked for (secrets.ts), for the site and the browser extension.
 * `GET /api/secrets` lists names, domains and policies, never values; `POST /api/secrets` saves one
 * (`{ name, value?, domain?, policy?, challenge? }`); `POST /api/secrets` with `forget: true` removes it.
 * `GET /api/fills?url=` lists the fills waiting for that page; `POST /api/fills/<id>` (`{ url, challenge? }`) is the
 * person pressing Fill there, and answers each field's value; `POST /api/fills/<id>/dismiss` turns one down. A
 * change that needs the person's passkey answers 409 with the challenge, which they send back once they checked one
 * for it (`signedFor`).
 */
async function serveSecrets(
  request: Request,
  body: unknown,
  record: ReturnType<Env["BASE"]["get"]>,
  signedFor: (named: unknown) => Promise<Signed | "refused" | undefined>,
): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const post = request.method === "POST";
  if (pathname === "/api/secrets") {
    if (!post) {
      const secrets = await record.secrets(PERSON);
      return "status" in secrets ? refusal(secrets) : json({ secrets });
    }
    const name = field(body, "name");
    if (typeof name !== "string") return failed(400, "Name the secret, like portal.tum.");
    if (field(body, "forget") === true) {
      const forgot = await record.forgetSecret(name, PERSON);
      return "status" in forgot ? refusal(forgot) : json(forgot);
    }
    const value = field(body, "value");
    const domain = field(body, "domain");
    const policy = field(body, "policy");
    if (value !== undefined && typeof value !== "string") return failed(400, "value is text.");
    if (domain !== undefined && domain !== null && typeof domain !== "string")
      return failed(400, "domain is a host name, or null for nowhere.");
    if (policy !== undefined && typeof policy !== "string")
      return failed(400, "policy is ask, allow or never.");
    const signed = await signedFor(field(body, "challenge"));
    if (signed === "refused") return refused();
    const saved = await record.saveSecret(
      {
        name,
        ...(value !== undefined && { value }),
        ...(domain !== undefined && { domain }),
        ...(policy !== undefined && { policy }),
      },
      PERSON,
      signed,
    );
    if ("challenge" in saved) return json({ needsApproval: true, challenge: saved.challenge }, 409);
    if ("status" in saved || "error" in saved) return refusal(saved);
    return json(saved);
  }
  if (pathname === "/api/fills" && !post) {
    const fills = await record.fills(searchParams.get("url") ?? "", PERSON);
    return "status" in fills ? refusal(fills) : json({ fills });
  }
  const fill = FILL.exec(pathname);
  const id = fill?.[1];
  if (!post || id === undefined) return failed(404, "Not found");
  if (fill?.[2]) {
    const dismissed = await record.dismissFill(id, PERSON);
    return "status" in dismissed ? refusal(dismissed) : json(dismissed);
  }
  const url = field(body, "url");
  if (typeof url !== "string") return failed(400, "Send the page's url.");
  const signed = await signedFor(field(body, "challenge"));
  if (signed === "refused") return refused();
  const released = await record.fill(id, url, PERSON, signed);
  if ("challenge" in released)
    return json({ needsApproval: true, challenge: released.challenge, host: released.host }, 409);
  if ("status" in released || "error" in released) return refusal(released);
  return json(released);
}

/**
 * `POST /api/notes/<id>` `{ raw, baseRev, review?, approvalId? }`: the site's edit to a note straight to the record,
 * as the person. A sensitive note's edits always come here: a tab never queues one in its sync client, whose queue lives
 * in IndexedDB on a device the person may not have marked as theirs (contract §5). Review mode's edits come here
 * too, with the review session they were made in (`review`), which the record checks covers this note. Online
 * only. A `baseRev` the note has moved past is a conflict, never an overwrite; the change reaches every tab
 * through the sync push. An edit that needs the person's passkey answers 409 with the plan to sign, and is sent
 * again, the same text on the same base, with the approval's id.
 */
async function saveNote(
  body: unknown,
  record: ReturnType<Env["BASE"]["get"]>,
  noteId: string,
): Promise<Response> {
  const given = typeof body === "object" && body !== null ? body : {};
  const raw = "raw" in given ? given.raw : undefined;
  const baseRev = "baseRev" in given ? given.baseRev : undefined;
  const review = "review" in given ? given.review : undefined;
  const approvalId = "approvalId" in given ? given.approvalId : undefined;
  if (typeof raw !== "string" || typeof baseRev !== "number" || !Number.isInteger(baseRev))
    return failed(400, "Send the note's text and the revision it was edited from.");
  if (review !== undefined && typeof review !== "string") return failed(400, "review is a session's nonce.");
  if (approvalId !== undefined && typeof approvalId !== "string")
    return failed(400, "approvalId is an approval's id.");
  const result = await record.mutate(
    { op: "put", noteId, baseRev, raw },
    {
      ...PERSON,
      ...(review !== undefined && { review }),
      ...(approvalId !== undefined && { approvalId }),
    },
  );
  switch (result.status) {
    case "applied":
      return json({ rev: result.rev });
    case "conflict":
      return failed(409, "This note changed since you started editing it. Your edit wasn't saved.");
    case "invalid":
      return failed(400, result.issues.map((issue) => issue.message).join(" "));
    case "forbidden":
      return failed(403, result.reason);
    case "proposed":
      // Answered below, with the plan to sign the stub's type drops.
      break;
  }
  // The RPC stub's mapped type drops `needsApproval` (its plan holds `unknown` values), so it's read as an object.
  const answer: object = result;
  // A review edit the session doesn't cover ends the review; it isn't signed for one change at a time.
  if ("planHash" in answer && review !== undefined)
    return json(
      {
        needsApproval: true,
        error:
          "Your review session doesn't cover this change: it ended, or the change reaches past its items.",
      },
      409,
    );
  if ("planHash" in answer && "items" in answer)
    return json(
      {
        needsApproval: true,
        error: "This change needs your passkey approval.",
        planHash: answer.planHash,
        items: answer.items,
      },
      409,
    );
  return failed(409, "This change is waiting for you as a proposal.");
}

/**
 * The person moves a note (`POST /api/notes/<id>/move`, `{ path, baseRev, approvalId? }`): a sidecar takes its file
 * along, and every link to it follows. A move that needs their passkey answers 409 with the plan to sign, sent again
 * with the approval's id.
 */
async function moveNote(
  body: unknown,
  record: ReturnType<Env["BASE"]["get"]>,
  noteId: string,
): Promise<Response> {
  const path = field(body, "path");
  const baseRev = field(body, "baseRev");
  const approvalId = field(body, "approvalId");
  if (typeof path !== "string" || typeof baseRev !== "number" || !Number.isInteger(baseRev))
    return failed(400, "Send the note's new path and the revision you moved it from.");
  if (approvalId !== undefined && typeof approvalId !== "string")
    return failed(400, "approvalId is an approval's id.");
  const result = await record.mutate(
    { op: "move", noteId, baseRev, path },
    { ...PERSON, ...(approvalId !== undefined && { approvalId }) },
  );
  switch (result.status) {
    case "applied":
      return json({ rev: result.rev });
    case "conflict":
      return failed(409, "This note changed since you opened it. Open it again and move it then.");
    case "invalid":
      return failed(400, result.issues.map((issue) => issue.message).join(" "));
    case "forbidden":
      return failed(403, result.reason);
    case "proposed":
      // Answered below, with the plan to sign the stub's type drops.
      break;
  }
  // The RPC stub's mapped type drops `needsApproval` (its plan holds `unknown` values), so it's read as an object.
  const answer: object = result;
  if ("planHash" in answer && "items" in answer)
    return json({ needsApproval: true, planHash: answer.planHash, items: answer.items }, 409);
  return failed(409, "This change is waiting for you as a proposal.");
}

/**
 * The person changes a note's privacy class (`POST /api/notes/<id>/classify`, `{ class, baseRev, approvalId? }`).
 * Making a sensitive note normal loosens privacy, so the record answers 409 with the plan to sign, sent again with
 * the approval's id (contract §4); making a normal note sensitive lands at once.
 */
async function classifyNote(
  body: unknown,
  record: ReturnType<Env["BASE"]["get"]>,
  noteId: string,
): Promise<Response> {
  const noteClass = field(body, "class");
  const baseRev = field(body, "baseRev");
  const approvalId = field(body, "approvalId");
  if (
    (noteClass !== "normal" && noteClass !== "sensitive") ||
    typeof baseRev !== "number" ||
    !Number.isInteger(baseRev)
  )
    return failed(400, "Send the privacy class (normal or sensitive) and the note's revision.");
  if (approvalId !== undefined && typeof approvalId !== "string")
    return failed(400, "approvalId is an approval's id.");
  const result = await record.mutate(
    { op: "classify", noteId, baseRev, class: noteClass },
    { ...PERSON, ...(approvalId !== undefined && { approvalId }) },
  );
  switch (result.status) {
    case "applied":
      return json({ rev: result.rev });
    case "conflict":
      return failed(409, "This note changed since you opened it. Try again.");
    case "invalid":
      return failed(400, result.issues.map((issue) => issue.message).join(" "));
    case "forbidden":
      return failed(403, result.reason);
    case "proposed":
      // Answered below, with the plan to sign the stub's type drops.
      break;
  }
  // The RPC stub's mapped type drops `needsApproval` (its plan holds `unknown` values), so it's read as an object.
  const answer: object = result;
  if ("planHash" in answer && "items" in answer)
    return json({ needsApproval: true, planHash: answer.planHash, items: answer.items }, 409);
  return failed(409, "This change is waiting for you as a proposal.");
}

/**
 * The person accepts or rejects a proposal (`POST /api/proposals/<id>`, `{ decision, approvalId? }`). Only this
 * session route decides: the record refuses every connection. Accepting one that changes a verified value answers
 * 409 with the plan to sign, sent again with the approval's id. A note that moved on since the proposal turns it
 * into a conflict, which answers 409 too; the list then shows the conflict to pick.
 */
async function decideProposal(
  body: unknown,
  record: ReturnType<Env["BASE"]["get"]>,
  proposalId: string,
): Promise<Response> {
  const decision = field(body, "decision");
  const approvalId = field(body, "approvalId");
  if (decision !== "accept" && decision !== "reject") return failed(400, "Say accept or reject.");
  if (approvalId !== undefined && typeof approvalId !== "string")
    return failed(400, "approvalId is an approval's id.");
  const result = await record.decide(proposalId, decision, {
    ...PERSON,
    ...(approvalId !== undefined && { approvalId }),
  });
  // The RPC stub's mapped type drops the arms whose plans hold `unknown` values, so it's read as an object.
  const answer: object = result;
  if ("planHash" in answer && "items" in answer)
    return json({ needsApproval: true, planHash: answer.planHash, items: answer.items }, 409);
  if (!("status" in answer)) return failed(500, "The record gave no answer.");
  switch (answer.status) {
    case "applied":
    case "rejected":
      return json({ status: answer.status });
    case "conflict":
      return json(
        {
          conflict: true,
          error: "The note changed since this was proposed, so it's now a conflict for you to pick.",
        },
        409,
      );
    case "invalid":
      return failed(
        400,
        "issues" in answer && Array.isArray(answer.issues)
          ? answer.issues.map((issue: { message: string }) => issue.message).join(" ")
          : "That proposal can't be decided.",
      );
    case "forbidden":
      return failed(403, "reason" in answer ? String(answer.reason) : "Only you decide proposals.");
  }
  return failed(409, "This change is waiting as a proposal again.");
}

/** The header an upload names its file in, URI-encoded so any name fits in a header. */
const FILE_NAME = "x-file-name";

/** The uploader's filename from its header, or `undefined` for none or one that isn't URI-encoded text. */
function fileName(header: string | null): string | undefined {
  if (header === null) return undefined;
  try {
    return decodeURIComponent(header);
  } catch {
    return undefined;
  }
}

const tooLarge = () => failed(413, `Files can be up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);

type Refusal = { readonly status: "forbidden"; readonly reason: string } | { readonly error: string };

const refusal = (result: Refusal) =>
  "status" in result ? failed(403, result.reason) : failed(400, result.error);
