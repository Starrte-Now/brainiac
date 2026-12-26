import { isEmail, isLevel, isScope, MAX_UPLOAD_BYTES, validSelection } from "@kipi/base";
import type { FileToken, Signature, NeedsApproval } from "@kipi/base";
import { type } from "arktype";
import { EXTENSION_ORIGIN, isFields, isPlanItem, isYamlValue } from "@kipi/core";
import type { Refusal as ApiRefusal } from "@kipi/core";

import { ACTION_LENGTH } from "./auth/identity.ts";
import type { Checked } from "./auth/identity.ts";
import type { Caller, Signed } from "./base.ts";
import { draftDownload, packetDownload } from "./drafts.ts";
import type { Env } from "./env.ts";
import { Feedback, SiteEvents } from "./usage.ts";
import type { Usage } from "./usage.ts";
import { isUsercontent, serveUsercontent } from "./usercontent.ts";

export type Session = () => Promise<
  | {
      readonly userId: string;
      readonly baseId: string;
      checked(): Promise<Checked>;
      approval(action: string): Promise<Signature | undefined>;
      /** Where "Help improve Kipi" events are kept (usage.ts). */
      readonly usage: Usage;
      /** Who the record takes this for: the person, unless it is a company's. */
      readonly caller?: Caller;
    }
  | undefined
>;

const SHA = /^[0-9a-f]{64}$/;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const REVIEW_ITEMS = 200;
const ACCEPT_ITEMS = 500;
const MIME = /^[a-z0-9][\w.+-]*\/[\w.+-]+$/;
interface RequestFields {
  readonly approvalId?: unknown;
  readonly baseRev?: unknown;
  readonly challenge?: unknown;
  readonly class?: unknown;
  readonly clientId?: unknown;
  readonly date?: unknown;
  readonly decision?: unknown;
  readonly domain?: unknown;
  readonly email?: unknown;
  readonly fields?: unknown;
  readonly forget?: unknown;
  readonly holdDays?: unknown;
  readonly id?: unknown;
  readonly ids?: unknown;
  readonly items?: unknown;
  readonly kind?: unknown;
  readonly level?: unknown;
  readonly name?: unknown;
  readonly nonce?: unknown;
  readonly noteIds?: unknown;
  readonly on?: unknown;
  readonly path?: unknown;
  readonly policy?: unknown;
  readonly raw?: unknown;
  readonly rev?: unknown;
  readonly digest?: unknown;
  readonly seal?: unknown;
  readonly review?: unknown;
  readonly runs?: unknown;
  readonly selection?: unknown;
  readonly url?: unknown;
  readonly text?: unknown;
  readonly type?: unknown;
  readonly value?: unknown;
}

/** The routes sent a file or a backup's index as it is, and not JSON to read here. */
const SENDS_BYTES = /^\/api\/(?:files|restore\/(?:files\/[^/]+|finish))$/;

const isRequestFields = (input: unknown): input is RequestFields =>
  typeof input === "object" && input !== null && !Array.isArray(input);
const Ulids = type(ULID).array();
const ApprovalItems = type("unknown").narrow(isPlanItem).array();
const PERSON: Caller = { actor: "human" };

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
export const failed = (status: number, error: string) => json({ error } satisfies ApiRefusal, status);

const refused = () =>
  json({ needsPasskey: true, error: "Confirm with your passkey to approve this." } satisfies ApiRefusal, 403);

/**
 * What a tab sends for one person never lands in the record of another who signed in since: the site names the person
 * its tab was opened for (apps/web/src/record.ts). The extension and scripts name nobody, and are taken as they are.
 */
export function refuseSwitched(request: Request, userId: string): Response | undefined {
  const meant = request.headers.get("x-kipi-user");
  return meant === null || meant === userId
    ? undefined
    : failed(403, "Someone else is signed in on this browser now, so nothing was saved.");
}

const FILL = /^\/api\/fills\/([0-9A-HJKMNP-TV-Z]{26})(\/dismiss)?$/;

/**
 * A browser sends the session cookie with any request to this site, including one a page on the usercontent
 * origin makes: only this origin's own pages may change anything, and the browser extension may press Fill or
 * Dismiss. Its origin gets no other route, so saving a secret or approving a plan stays on the site.
 */
export const trusted = (request: Request, pathname: string) => {
  const origin = request.headers.get("origin");
  return origin === new URL(request.url).origin || (origin === EXTENSION_ORIGIN && FILL.test(pathname));
};

export function routeSite(
  request: Request,
  env: Pick<Env, "BASE" | "USERCONTENT_ORIGIN" | "TYPST">,
  session: Session,
): Promise<Response> | undefined {
  if (isUsercontent(request, env)) return serveUsercontent(request, env);
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/f/")) return Promise.resolve(failed(404, "Not found"));
  if (!pathname.startsWith("/api/")) return undefined;
  return serveApi(request, env, session, pathname);
}

export async function serveApi(
  request: Request,
  env: Pick<Env, "BASE" | "USERCONTENT_ORIGIN" | "TYPST">,
  session: Session,
  pathname: string,
): Promise<Response> {
  const post = request.method === "POST";
  if (post ? !trusted(request, pathname) : request.method !== "GET") return failed(403, "Forbidden");
  const file = /^\/api\/files\/([^/]+)\/(token|text|kind|share|retry)$/.exec(pathname);
  const input: unknown = post && !SENDS_BYTES.test(pathname) ? await request.json().catch(() => null) : null;
  const body = isRequestFields(input) ? input : {};
  const person = await session();
  if (!person) return failed(401, "Sign in first.");
  const signedFor = async (named: unknown): Promise<Signed | "refused" | undefined> => {
    if (typeof named !== "string" || named.length > ACTION_LENGTH) return undefined;
    const signature = await person.approval(named);
    return signature ? { challenge: named, signature } : "refused";
  };
  const record = env.BASE.get(env.BASE.idFromString(person.baseId));
  const caller = person.caller ?? PERSON;

  if (pathname === "/api/session" && !post) return json({ user: person.userId });
  const switched = refuseSwitched(request, person.userId);
  if (switched) return switched;
  if (pathname === "/api/onboarding" && !post) return json(await record.onboardingActivity());
  if (pathname === "/api/schema" && !post) {
    const manifest = await record.manifest(caller);
    return manifest && "status" in manifest ? refusal(manifest) : json({ manifest });
  }
  if (pathname === "/api/deleted" && !post) {
    const deleted = await record.deleted(caller);
    return "status" in deleted ? refusal(deleted) : json({ deleted });
  }
  if (pathname === "/api/notes" && !post) {
    const notes = await record.notes(caller);
    if ("status" in notes) return refusal(notes);
    return json({
      notes: notes.map(({ id, path, rev, raw, class: cls }) => ({ id, path, rev, raw, class: cls })),
    });
  }
  if (pathname === "/api/notes" && post) {
    const { id, type: noteType, fields, text } = body;
    if (
      typeof id !== "string" ||
      typeof noteType !== "string" ||
      !isYamlValue(fields) ||
      !isFields(fields) ||
      typeof text !== "string"
    )
      return failed(400, "Say what kind of thing it is, and its details.");
    const kept = await record.keepTyped({ id, type: noteType, fields, text }, caller);
    return "noteId" in kept ? json(kept) : refusal(kept);
  }
  if (pathname === "/api/diary" && post) {
    if (typeof body.date !== "string" || typeof body.text !== "string")
      return failed(400, "Say which day, and what happened.");
    const written = await record.writeDiary({ date: body.date, text: body.text }, caller);
    return "noteId" in written ? json(written) : refusal(written);
  }
  if (pathname === "/api/emails") {
    if (!post) return json(await record.emails());
    if (!isEmail(body.email) || typeof body.on !== "boolean")
      return failed(400, "Say which email, and whether it's on.");
    return json(await record.emails(body.email, body.on));
  }
  const draft = /^\/api\/drafts\/([0-9A-HJKMNP-TV-Z]{26})\/pdf$/.exec(pathname)?.[1];
  if (draft !== undefined && !post) return draftDownload(await record.draftRendering(draft), env.TYPST);
  const packet = /^\/api\/applications\/([0-9A-HJKMNP-TV-Z]{26})\/packet$/.exec(pathname)?.[1];
  if (packet !== undefined && !post) return packetDownload(await record.packet(packet), env.TYPST);
  if (pathname === "/api/apps/disconnect" && post) {
    const clientId = body.clientId;
    if (typeof clientId !== "string" || clientId.length > 2048) return failed(400, "Say which app.");
    await record.disconnectApp(clientId);
    return json({ disconnected: true });
  }
  if (pathname === "/api/apps/allow" && post) {
    const clientId = body.clientId;
    if (typeof clientId !== "string" || clientId.length > 2048) return failed(400, "Say which app.");
    return json({ allowed: await record.allowApp(clientId) });
  }
  if (pathname === "/api/profiles/check" && post) return json(await record.checkProfiles());
  const note = /^\/api\/notes\/([0-9A-HJKMNP-TV-Z]{26})(\/(move|classify|delete))?$/.exec(pathname);
  if (note?.[1] !== undefined && post) {
    if (note[3] === "move") return moveNote(body, record, caller, note[1]);
    if (note[3] === "classify") return classifyNote(body, record, caller, note[1]);
    if (note[3] === "delete") return deleteNote(body, record, caller, note[1]);
    return saveNote(body, record, caller, note[1]);
  }
  if (pathname.startsWith("/api/backup") || pathname.startsWith("/api/restore"))
    return serveBackup(request, body, record, caller, signedFor);
  if (pathname === "/api/proposals" && !post) {
    const proposals = await record.listProposals(caller);
    return "status" in proposals ? refusal(proposals) : json({ proposals });
  }
  if (pathname === "/api/proposals/accept" && post) {
    const ids = body.ids;
    if (!Ulids.allows(ids) || ids.length === 0 || ids.length > ACCEPT_ITEMS)
      return failed(400, `Send the ids of the proposals to accept, up to ${ACCEPT_ITEMS}.`);
    const result = await record.acceptProposals(ids, caller);
    return "status" in result ? refusal(result) : json(result);
  }
  if (pathname === "/api/proposals/undo" && post) {
    const runs = body.runs;
    if (!Ulids.allows(runs) || runs.length === 0 || runs.length > ACCEPT_ITEMS)
      return failed(400, `Send the runs to undo, up to ${ACCEPT_ITEMS}.`);
    const result = await record.undoAccepted(runs, caller);
    return "status" in result ? refusal(result) : json(result);
  }
  const proposal = /^\/api\/proposals\/([0-9A-HJKMNP-TV-Z]{26})$/.exec(pathname)?.[1];
  if (proposal !== undefined && post) return decideProposal(body, record, caller, proposal);
  if (pathname === "/api/review" && post) {
    const ids = body.noteIds;
    if (!Ulids.allows(ids) || ids.length === 0 || ids.length > REVIEW_ITEMS)
      return failed(400, `Send the ids of the notes to review, up to ${REVIEW_ITEMS}.`);
    return json({ nonce: await record.startReview(ids, caller) });
  }
  if (pathname === "/api/approvals" && !post) {
    const id = new URL(request.url).searchParams.get("id");
    const approvals = await record.pendingApprovals(caller, id === null ? undefined : id.slice(0, 64));
    return "status" in approvals ? refusal(approvals) : json({ approvals });
  }
  if (pathname === "/api/approvals/decline" && post) {
    const approvalId = body.approvalId;
    if (typeof approvalId !== "string" || approvalId.length > 64)
      return failed(400, "Say which approval to turn down.");
    const declined = await record.declineApproval(approvalId, caller);
    if (typeof declined === "object") return refusal(declined);
    return declined ? json({ declined: true }) : failed(404, "This approval isn't waiting any more.");
  }
  if (pathname === "/api/approve" && post) {
    const waiting = body.approvalId;
    const kept = typeof waiting === "string" && waiting.length <= 64;
    const items = !kept && ApprovalItems.allows(body.items) ? body.items : [];
    if (!kept && (items.length === 0 || items.length > REVIEW_ITEMS))
      return failed(400, "Send the plan's items, or the id of one waiting.");
    const signed = await signedFor(body.challenge);
    if (!signed) return failed(400, "Reload Kipi, then approve this again.");
    if (signed === "refused") return refused();
    const approved = kept
      ? await record.approveWaiting(waiting, signed, caller)
      : await record.approve(items, signed, caller);
    if ("status" in approved) return refusal(approved);
    return "error" in approved ? failed(403, approved.error) : json({ approvalId: approved.approvalId });
  }
  if (pathname === "/api/review/open" && post) {
    const nonce = body.nonce;
    if (typeof nonce !== "string") return failed(400, "Send the review's nonce.");
    const signed = await signedFor(nonce);
    if (!signed || signed === "refused") return refused();
    const opened = await record.openReview(nonce, signed, caller);
    return "error" in opened ? failed(403, opened.error) : json({ review: opened.review });
  }
  const handoffOf = /^\/api\/notes\/([^/]+)\/handoff$/.exec(pathname)?.[1];
  if (handoffOf !== undefined && !post) {
    if (!ULID.test(handoffOf)) return failed(404, "Not found");
    const view = await record.handoff(handoffOf, caller);
    return "status" in view || "error" in view ? refusal(view) : json(view);
  }
  const [, citedId, revision] = /^\/api\/notes\/([^/]+)\/revisions\/([1-9]\d*)$/.exec(pathname) ?? [];
  if (!post && citedId && revision) {
    if (!ULID.test(citedId) || !Number.isSafeInteger(Number(revision))) return failed(404, "Not found");
    const snapshot = await record.citedRevision(citedId, Number(revision), caller);
    return snapshot ? json(snapshot) : failed(404, "Revision unavailable");
  }
  if (pathname === "/api/unindexed" && !post) return json(await record.unindexed());
  const reindexOf = /^\/api\/notes\/([^/]+)\/reindex$/.exec(pathname)?.[1];
  if (reindexOf !== undefined && post) {
    if (!ULID.test(reindexOf)) return failed(404, "Not found");
    const retried = await record.retryIndex(reindexOf, caller);
    if ("status" in retried) return refusal(retried);
    return "error" in retried ? failed(404, retried.error) : json(retried);
  }
  const privacyOf = /^\/api\/notes\/([^/]+)\/privacy$/.exec(pathname)?.[1];
  if (privacyOf !== undefined && !post) {
    if (!ULID.test(privacyOf)) return failed(404, "Not found");
    const view = await record.notePrivacy(privacyOf, caller);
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
    const selection = body.selection;
    const rev = body.rev;
    if (typeof rev !== "number" || !validSelection(selection))
      return failed(400, "Choose which notes to include.");
    const signed = await signedFor(body.challenge);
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
  const levelOf = /^\/api\/connections\/([\w-]{1,64})\/level$/.exec(pathname)?.[1];
  if (levelOf && post) {
    const { rev, level, holdDays } = body;
    if (typeof rev !== "number" || !isLevel(level) || typeof holdDays !== "number")
      return failed(400, "Choose what this connection can do.");
    const signed = await signedFor(body.challenge);
    if (signed === "refused") return refused();
    const result = await record.setLevel(levelOf, rev, { level, holdDays }, signed);
    if ("status" in result)
      return json({ needsApproval: true, challenge: result.challenge } satisfies ApiRefusal, 409);
    if ("error" in result) return refusal(result);
    return json({ level: result.connection.level, holdDays: result.connection.holdDays });
  }
  const [, connectionId, scope] =
    /^\/api\/connections\/([\w-]{1,64})\/(sensitive|directReads|companies|opensFiles)$/.exec(pathname) ?? [];
  if (connectionId && isScope(scope) && post) {
    const on = body.on;
    if (typeof on !== "boolean") return failed(400, "Say whether to allow this access.");
    const signed = on ? await signedFor(body.challenge) : undefined;
    if (signed === "refused") return refused();
    const granted = await record.allowScope(connectionId, scope, on, caller, signed);
    if ("status" in granted && granted.status === "needsApproval")
      return json({ needsApproval: true, challenge: granted.challenge } satisfies ApiRefusal, 409);
    if ("status" in granted || "error" in granted) return refusal(granted);
    return json({ [scope]: on });
  }
  if (pathname === "/api/search-sharing") {
    const on = body.on;
    if (post && typeof on !== "boolean") return failed(400, "Say whether to share.");
    const signed = on === true ? await signedFor(body.challenge) : undefined;
    if (signed === "refused") return refused();
    const shared = await record.searchSharing(
      caller,
      typeof on === "boolean" ? { on, ...(signed && { signed }) } : undefined,
    );
    if ("status" in shared && shared.status === "needsApproval")
      return json({ needsApproval: true, challenge: shared.challenge } satisfies ApiRefusal, 409);
    return "status" in shared || "error" in shared ? refusal(shared) : json(shared);
  }
  // "Help improve Kipi" (usage.ts): what happened in a tab, answered with whether the person shares it so the tab
  // stops when they don't; the switch, which only this session reaches; and a message the person writes the team.
  if (pathname === "/api/usage" && post) {
    const sent = SiteEvents(body);
    if (sent instanceof type.errors) return failed(400, "Those aren't events this site sends.");
    await person.usage.add(
      person.baseId,
      sent.events.map((event) => ({ ...event, source: "site", session: sent.session })),
    );
    return json({ on: (await person.usage.state(person.baseId)).on });
  }
  if (pathname === "/api/usage-sharing") {
    const on = body.on;
    if (post && typeof on !== "boolean") return failed(400, "Say whether to share.");
    if (typeof on === "boolean") await person.usage.set(person.baseId, on);
    return json(await person.usage.state(person.baseId));
  }
  if (pathname === "/api/feedback" && post) {
    const said = Feedback(body);
    if (said instanceof type.errors || said.text.trim() === "")
      return failed(400, "Write what happened, in up to 4,000 characters.");
    const { text, page, session: tab } = said;
    await person.usage.add(person.baseId, [
      { source: "person", name: "feedback", session: tab, data: { text, page } },
    ]);
    return json({ sent: true });
  }
  if (pathname === "/api/secrets" || pathname.startsWith("/api/fills"))
    return serveSecrets(request, body, record, caller, signedFor);
  if (pathname === "/api/files/find" && post) {
    if (typeof body.text !== "string") return failed(400, "Say what to look for.");
    const { passkey } = await person.checked();
    const found = await record.findInFiles(body.text, passkey, caller);
    return "status" in found ? refusal(found) : json({ found });
  }
  if (pathname === "/api/files") {
    if (!post) {
      const files = await record.files(caller);
      return "status" in files ? refusal(files) : json({ files });
    }
    const sent = await readUpload(request);
    if (sent instanceof Response) return sent;
    const uploaded = await record.upload(sent.bytes, sent.input, caller);
    if ("status" in uploaded || "error" in uploaded) return refusal(uploaded);
    return json({ file: uploaded.file, sidecar: uploaded.sidecar });
  }
  const sha256 = file?.[1];
  if (!post || !file || sha256 === undefined || !SHA.test(sha256)) return failed(404, "Not found");
  if (file[2] === "share") {
    const on = body.on;
    if (typeof on !== "boolean") return failed(400, "Say whether your agents may see this photo.");
    const signed = await signedFor(body.challenge);
    if (signed === "refused") return refused();
    const shared = await record.shareFile(sha256, on, caller, signed);
    if ("status" in shared && shared.status === "needsApproval")
      return json({ needsApproval: true, challenge: shared.challenge } satisfies ApiRefusal, 409);
    if ("status" in shared) return refusal(shared);
    return "error" in shared ? refusal(shared) : json({ file: shared.file });
  }
  if (file[2] === "text") {
    const { passkey } = await person.checked();
    const words = await record.fileWords(sha256, passkey, caller);
    if ("status" in words && words.status === "needsPasskey") return refused();
    return "status" in words || "error" in words ? refusal(words) : json(words);
  }
  if (file[2] === "retry") {
    const retried = await record.retryFile(sha256, caller);
    return "status" in retried || "error" in retried ? refusal(retried) : json(retried);
  }
  if (file[2] === "kind") {
    const { kind } = body;
    if (typeof kind !== "string") return failed(400, "Say what the file is, like transcript.");
    const signed = await signedFor(body.challenge);
    if (signed === "refused") return refused();
    const classified = await record.classifyFile(sha256, kind, caller, signed);
    if ("status" in classified && classified.status === "needsApproval")
      return json({ needsApproval: true, challenge: classified.challenge } satisfies ApiRefusal, 409);
    if ("status" in classified) return refusal(classified);
    return "error" in classified ? refusal(classified) : json({ file: classified.file });
  }
  if (!env.USERCONTENT_ORIGIN)
    return failed(503, "This stage has no usercontent domain, so it can't show files.");
  const { passkey } = await person.checked();
  const minted: FileToken = await record.fileToken(sha256, caller, {
    origin: new URL(request.url).origin,
    passkey,
  });
  if ("status" in minted && minted.status === "needsPasskey") return refused();
  if ("status" in minted) return refusal(minted);
  if ("error" in minted) return refusal(minted);
  return json({ url: `${env.USERCONTENT_ORIGIN}/f/${minted.token}`, expiresAt: minted.expiresAt });
}

async function serveSecrets(
  request: Request,
  body: RequestFields,
  record: ReturnType<Env["BASE"]["get"]>,
  caller: Caller,
  signedFor: (named: unknown) => Promise<Signed | "refused" | undefined>,
): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const post = request.method === "POST";
  if (pathname === "/api/secrets") {
    if (!post) {
      const secrets = await record.secrets(caller);
      return "status" in secrets ? refusal(secrets) : json({ secrets });
    }
    const name = body.name;
    if (typeof name !== "string") return failed(400, "Name the secret, like portal.tum.");
    if (body.forget === true) {
      const forgot = await record.forgetSecret(name, caller);
      return "status" in forgot ? refusal(forgot) : json(forgot);
    }
    const value = body.value;
    const domain = body.domain;
    const policy = body.policy;
    if (value !== undefined && typeof value !== "string") return failed(400, "value is text.");
    if (domain !== undefined && domain !== null && typeof domain !== "string")
      return failed(400, "domain is a host name, or null for nowhere.");
    if (policy !== undefined && typeof policy !== "string")
      return failed(400, "policy is ask, allow or never.");
    const signed = await signedFor(body.challenge);
    if (signed === "refused") return refused();
    const saved = await record.saveSecret(
      {
        name,
        ...(value !== undefined && { value }),
        ...(domain !== undefined && { domain }),
        ...(policy !== undefined && { policy }),
      },
      caller,
      signed,
    );
    if ("challenge" in saved)
      return json({ needsApproval: true, challenge: saved.challenge } satisfies ApiRefusal, 409);
    if ("status" in saved || "error" in saved) return refusal(saved);
    return json(saved);
  }
  if (pathname === "/api/fills" && !post) {
    const fills = await record.fills(searchParams.get("url") ?? "", caller);
    return "status" in fills ? refusal(fills) : json({ fills });
  }
  const fill = FILL.exec(pathname);
  const id = fill?.[1];
  if (!post || id === undefined) return failed(404, "Not found");
  if (fill?.[2]) {
    const dismissed = await record.dismissFill(id, caller);
    return "status" in dismissed ? refusal(dismissed) : json(dismissed);
  }
  const url = body.url;
  if (typeof url !== "string") return failed(400, "Send the page's url.");
  const signed = await signedFor(body.challenge);
  if (signed === "refused") return refused();
  const released = await record.fill(id, url, caller, signed);
  if ("challenge" in released)
    return json(
      { needsApproval: true, challenge: released.challenge, host: released.host } satisfies ApiRefusal,
      409,
    );
  if ("status" in released || "error" in released) return refusal(released);
  return json(released);
}

async function saveNote(
  body: RequestFields,
  record: ReturnType<Env["BASE"]["get"]>,
  caller: Caller,
  noteId: string,
): Promise<Response> {
  const { raw, baseRev, review, approvalId } = body;
  if (typeof raw !== "string" || typeof baseRev !== "number" || !Number.isInteger(baseRev))
    return failed(400, "Send the note's text and the revision it was edited from.");
  if (review !== undefined && typeof review !== "string") return failed(400, "review is a session's nonce.");
  if (approvalId !== undefined && typeof approvalId !== "string")
    return failed(400, "approvalId is an approval's id.");
  const result = await record.mutate(
    { op: "put", noteId, baseRev, raw },
    {
      ...caller,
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
      if (caller.member) return json({ proposed: true }, 202);
      return failed(409, "This change is waiting for you as a proposal.");
    case "needsApproval":
      if (review !== undefined)
        return json(
          {
            needsApproval: true,
            error:
              "Your review session doesn't cover this change: it ended, or the change reaches past its items.",
          } satisfies ApiRefusal,
          409,
        );
      return approvalRequired(result, "This change needs your passkey approval.");
  }
}

function approvalRequired({ planHash, items }: NeedsApproval, error?: string) {
  return json({ needsApproval: true, planHash, items, ...(error && { error }) } satisfies ApiRefusal, 409);
}

async function moveNote(
  body: RequestFields,
  record: ReturnType<Env["BASE"]["get"]>,
  caller: Caller,
  noteId: string,
): Promise<Response> {
  const path = body.path;
  const baseRev = body.baseRev;
  const approvalId = body.approvalId;
  if (typeof path !== "string" || typeof baseRev !== "number" || !Number.isInteger(baseRev))
    return failed(400, "Send the note's new path and the revision you moved it from.");
  if (approvalId !== undefined && typeof approvalId !== "string")
    return failed(400, "approvalId is an approval's id.");
  const result = await record.mutate(
    { op: "move", noteId, baseRev, path },
    { ...caller, ...(approvalId !== undefined && { approvalId }) },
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
      if (caller.member) return json({ proposed: true }, 202);
      return failed(409, "This change is waiting for you as a proposal.");
    case "needsApproval":
      return approvalRequired(result);
  }
}

async function classifyNote(
  body: RequestFields,
  record: ReturnType<Env["BASE"]["get"]>,
  caller: Caller,
  noteId: string,
): Promise<Response> {
  const noteClass = body.class;
  const baseRev = body.baseRev;
  const approvalId = body.approvalId;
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
    { ...caller, ...(approvalId !== undefined && { approvalId }) },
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
      return failed(409, "This change is waiting for you as a proposal.");
    case "needsApproval":
      return approvalRequired(result);
  }
}

async function deleteNote(
  body: RequestFields,
  record: ReturnType<Env["BASE"]["get"]>,
  caller: Caller,
  noteId: string,
): Promise<Response> {
  const { baseRev, approvalId } = body;
  if (typeof baseRev !== "number" || !Number.isInteger(baseRev))
    return failed(400, "Send the revision you saw when you deleted it.");
  if (approvalId !== undefined && typeof approvalId !== "string")
    return failed(400, "approvalId is an approval's id.");
  const result = await record.mutate(
    { op: "delete", noteId, baseRev },
    { ...caller, ...(approvalId !== undefined && { approvalId }) },
  );
  switch (result.status) {
    case "applied":
      return json({ rev: result.rev });
    case "conflict":
      return failed(409, "This note changed since you opened it. Look at it again before deleting it.");
    case "invalid":
      return failed(400, result.issues.map((issue) => issue.message).join(" "));
    case "forbidden":
      return failed(403, result.reason);
    case "proposed":
      return json({ proposed: true }, 202);
    case "needsApproval":
      return approvalRequired(result);
  }
}

async function serveBackup(
  request: Request,
  body: RequestFields,
  record: ReturnType<Env["BASE"]["get"]>,
  caller: Caller,
  signedFor: (named: unknown) => Promise<Signed | "refused" | undefined>,
): Promise<Response> {
  const { pathname } = new URL(request.url);
  const post = request.method === "POST";
  if (pathname === "/api/backup" && !post) {
    const view = await record.backupView(caller);
    return "status" in view ? refusal(view) : json(view);
  }
  const token = /^\/api\/backup\/([\w-]{43})$/.exec(pathname)?.[1];
  if (token !== undefined && !post) {
    const zip = await record.backup(token, caller);
    if (!zip) return failed(404, "This download was used or ran out. Start a new backup.");
    const day = new Date().toISOString().slice(0, 10);
    return new Response(zip, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="kipi-backup-${day}.zip"`,
        "cache-control": "no-store",
      },
    });
  }
  if (!post) return failed(404, "Not found");
  const signed = await signedFor(body.challenge);
  if (signed === "refused") return refused();
  if (pathname === "/api/backup") {
    const started = await record.startBackup(caller, signed);
    if ("challenge" in started)
      return json({ needsApproval: true, challenge: started.challenge } satisfies ApiRefusal, 409);
    return "token" in started ? json(started) : refusal(started);
  }
  if (pathname === "/api/restore") {
    const { digest, seal } = body;
    if (typeof digest !== "string" || !SHA.test(digest) || typeof seal !== "string" || seal.length > 200)
      return failed(400, "Send the backup's digest and its seal.");
    const started = await record.startRestore({ digest, seal }, caller, signed);
    if ("challenge" in started)
      return json({ needsApproval: true, challenge: started.challenge } satisfies ApiRefusal, 409);
    return "sent" in started ? json(started) : refusal(started);
  }
  if (pathname === "/api/restore/cancel") {
    const cancelled = await record.cancelRestore(caller);
    return cancelled ? refusal(cancelled) : json({ cancelled: true });
  }
  if (pathname === "/api/restore/finish") {
    const index: ReadableStream<Uint8Array> | null = request.body;
    if (!index) return failed(400, "Send the backup's index.");
    const restored = await record.finishRestore(index, caller);
    return "status" in restored || "error" in restored ? refusal(restored) : json(restored);
  }
  const id = /^\/api\/restore\/files\/([0-9a-f]{64})$/.exec(pathname)?.[1];
  if (id === undefined) return failed(404, "Not found");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES) return tooLarge();
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > MAX_UPLOAD_BYTES) return tooLarge();
  const sent = await record.restoreFile(id, bytes, caller);
  return "sent" in sent ? json(sent) : refusal(sent);
}

async function decideProposal(
  body: RequestFields,
  record: ReturnType<Env["BASE"]["get"]>,
  caller: Caller,
  proposalId: string,
): Promise<Response> {
  const decision = body.decision;
  const approvalId = body.approvalId;
  if (decision !== "accept" && decision !== "reject") return failed(400, "Say accept or reject.");
  if (approvalId !== undefined && typeof approvalId !== "string")
    return failed(400, "approvalId is an approval's id.");
  const result = await record.decide(proposalId, decision, {
    ...caller,
    ...(approvalId !== undefined && { approvalId }),
  });
  switch (result.status) {
    case "needsApproval":
      return approvalRequired(result);
    case "applied":
    case "rejected":
      return json({ status: result.status });
    case "conflict":
      return json(
        {
          conflict: true,
          error: "The note changed since this was proposed, so it's now a conflict for you to pick.",
        },
        409,
      );
    case "invalid":
      return failed(400, result.issues.map((issue) => issue.message).join(" "));
    case "forbidden":
      return failed(403, result.reason);
    case "withdrawn":
    case "proposed":
      return failed(409, "This change is waiting as a proposal again.");
  }
}

/** The header an upload names its file in, URI-encoded so any name fits in a header. */
const FILE_NAME = "x-file-name";

function fileName(header: string | null): string | undefined {
  if (header === null) return undefined;
  try {
    return decodeURIComponent(header);
  } catch {
    return undefined;
  }
}

/** What an upload sent, from the site or a laptop's folder, or why it isn't taken. */
export async function readUpload(request: Request): Promise<
  | {
      readonly bytes: Uint8Array;
      readonly input: { readonly mime: string; readonly name?: string };
    }
  | Response
> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES) return tooLarge();
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > MAX_UPLOAD_BYTES) return tooLarge();
  if (bytes.byteLength === 0) return failed(400, "That file is empty.");
  const mime = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const name = fileName(request.headers.get(FILE_NAME));
  return {
    bytes,
    input: { mime: MIME.test(mime) ? mime : "application/octet-stream", ...(name !== undefined && { name }) },
  };
}

const tooLarge = () => failed(413, `Files can be up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);

type Refusal = { readonly status: "forbidden"; readonly reason: string } | { readonly error: string };

export const refusal = (result: Refusal) =>
  "status" in result ? failed(403, result.reason) : failed(400, result.error);
