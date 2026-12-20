import { isEmail, validSelection } from "@kipi/base";
import type { FileToken, Signature } from "@kipi/base";
import { EXTENSION_ORIGIN } from "@kipi/core";
import type { PlanItem } from "@kipi/core";
import { type } from "arktype";

import { ACTION_LENGTH } from "./auth/identity.ts";
import type { Checked } from "./auth/identity.ts";
import type { Signed } from "./base.ts";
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
    }
  | undefined
>;

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const SHA = /^[0-9a-f]{64}$/;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const REVIEW_ITEMS = 200;
const MIME = /^[a-z0-9][\w.+-]*\/[\w.+-]+$/;
const PERSON = { actor: "human" } as const;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failed = (status: number, error: string) => json({ error }, status);

const refused = () => json({ needsPasskey: true, error: "Confirm with your passkey to approve this." }, 403);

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

async function serveApi(
  request: Request,
  env: Pick<Env, "BASE" | "USERCONTENT_ORIGIN" | "TYPST">,
  session: Session,
  pathname: string,
): Promise<Response> {
  const post = request.method === "POST";
  if (post ? !trusted(request, pathname) : request.method !== "GET") return failed(403, "Forbidden");
  const file = /^\/api\/files\/([^/]+)\/(token|kind|share|retry)$/.exec(pathname);
  const body: unknown = post && pathname !== "/api/files" ? await request.json().catch(() => null) : null;
  const person = await session();
  if (!person) return failed(401, "Sign in first.");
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
  if (pathname === "/api/emails") {
    if (!post) return json(await record.emails());
    const ask =
      typeof body === "object" && body !== null && "email" in body && "on" in body ? body : undefined;
    if (!isEmail(ask?.email) || typeof ask.on !== "boolean")
      return failed(400, "Say which email, and whether it's on.");
    return json(await record.emails(ask.email, ask.on));
  }
  const draft = /^\/api\/drafts\/([0-9A-HJKMNP-TV-Z]{26})\/pdf$/.exec(pathname)?.[1];
  if (draft !== undefined && !post) return draftDownload(await record.draftRendering(draft), env.TYPST);
  const packet = /^\/api\/applications\/([0-9A-HJKMNP-TV-Z]{26})\/packet$/.exec(pathname)?.[1];
  if (packet !== undefined && !post) return packetDownload(await record.packet(packet), env.TYPST);
  if (pathname === "/api/apps/disconnect" && post) {
    const clientId = field(body, "clientId");
    if (typeof clientId !== "string" || clientId.length > 2048) return failed(400, "Say which app.");
    await record.disconnectApp(clientId);
    return json({ disconnected: true });
  }
  if (pathname === "/api/apps/allow" && post) {
    const clientId = field(body, "clientId");
    if (typeof clientId !== "string" || clientId.length > 2048) return failed(400, "Say which app.");
    return json({ allowed: await record.allowApp(clientId) });
  }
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
  if (pathname === "/api/approvals" && !post) {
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
  if (pathname === "/api/approve" && post) {
    const waiting = field(body, "approvalId");
    const items = field(body, "items");
    const kept = typeof waiting === "string" && waiting.length <= 64;
    if (!kept && (!Array.isArray(items) || items.length === 0 || items.length > REVIEW_ITEMS))
      return failed(400, "Send the plan's items, or the id of one waiting.");
    const signed = await signedFor(field(body, "challenge"));
    if (!signed) return failed(400, "Reload Kipi, then approve this again.");
    if (signed === "refused") return refused();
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
  const [, connectionId, scope] =
    /^\/api\/connections\/([\w-]{1,64})\/(sensitive|directReads)$/.exec(pathname) ?? [];
  if (connectionId && (scope === "sensitive" || scope === "directReads") && post) {
    const on = field(body, "on");
    if (typeof on !== "boolean") return failed(400, "Say whether to allow this access.");
    const signed = on ? await signedFor(field(body, "challenge")) : undefined;
    if (signed === "refused") return refused();
    const granted = await record.allowScope(connectionId, scope, on, PERSON, signed);
    if ("status" in granted && granted.status === "needsApproval")
      return json({ needsApproval: true, challenge: granted.challenge }, 409);
    if ("status" in granted || "error" in granted) return refusal(granted);
    return json({ [scope]: granted.connection[scope] });
  }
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
    const on = field(body, "on");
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
    if ("status" in classified && classified.status === "needsApproval")
      return json({ needsApproval: true, challenge: classified.challenge }, 409);
    if ("status" in classified) return refusal(classified);
    return "error" in classified ? refusal(classified) : json({ file: classified.file });
  }
  if (!env.USERCONTENT_ORIGIN)
    return failed(503, "This stage has no usercontent domain, so it can't show files.");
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

const field = (body: unknown, key: string): unknown =>
  typeof body === "object" && body !== null ? Object.entries(body).find(([k]) => k === key)?.[1] : undefined;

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
      break;
  }
  // The RPC stub's mapped type drops `needsApproval` (its plan holds `unknown` values), so it's read as an object.
  const answer: object = result;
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
      break;
  }
  // The RPC stub's mapped type drops `needsApproval` (its plan holds `unknown` values), so it's read as an object.
  const answer: object = result;
  if ("planHash" in answer && "items" in answer)
    return json({ needsApproval: true, planHash: answer.planHash, items: answer.items }, 409);
  return failed(409, "This change is waiting for you as a proposal.");
}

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
      break;
  }
  // The RPC stub's mapped type drops `needsApproval` (its plan holds `unknown` values), so it's read as an object.
  const answer: object = result;
  if ("planHash" in answer && "items" in answer)
    return json({ needsApproval: true, planHash: answer.planHash, items: answer.items }, 409);
  return failed(409, "This change is waiting for you as a proposal.");
}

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
