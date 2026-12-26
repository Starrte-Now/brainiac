import { CLIENT_CAPABILITIES_META_KEY, inputRequired, inputResponse } from "@modelcontextprotocol/server";
import type { ServerContext } from "@modelcontextprotocol/server";
import { heldIn } from "./tools.ts";
import type { Answer, Held } from "./tools.ts";

const KEY = "approve";
const NAMED = 3;

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

function approving(name: string, args: unknown, approvalId: string): object {
  if (name !== "company") return { ...(isObject(args) && args), approval_id: approvalId };
  const inner = isObject(args) && "args" in args && isObject(args.args) ? args.args : {};
  return { ...(isObject(args) && args), args: { ...inner, approval_id: approvalId } };
}

/** Said on each call by the clients that can show a link. The rest get the link in the answer, as text. */
function opensLinks(envelope: object | undefined): boolean {
  const can = envelope && CLIENT_CAPABILITIES_META_KEY in envelope && envelope[CLIENT_CAPABILITIES_META_KEY];
  const asks = isObject(can) && "elicitation" in can && can.elicitation;
  return isObject(asks) && "url" in asks && isObject(asks.url);
}

function asking({ approval_id, link, items }: Held) {
  const more = items.length - NAMED;
  const what = items.slice(0, NAMED).map((item) => item.path);
  return inputRequired({
    // The approval's id is one an agent may send anyway. It lets nothing through without the person's signature on
    // this exact change (`settle`), so it needs no signature of its own.
    requestState: approval_id,
    inputRequests: {
      [KEY]: inputRequired.elicitUrl({
        url: link,
        message: `This needs your passkey: ${what.join(", ")}${more > 0 ? ` and ${more} more` : ""}. Open Kipi to see the change and approve it, then continue here.`,
      }),
    },
  });
}

const said = (text: string, isError = false) => ({
  content: [{ type: "text" as const, text }],
  ...(isError && { isError }),
});

export interface ApprovableCall {
  readonly name: string;
  readonly args: unknown;
  readonly ctx: ServerContext;
  /** Nobody is there to answer, as when a laptop files the inbox by itself. */
  readonly unattended: boolean;
}

/**
 * Runs one call, and when it needs the person's passkey asks for it inside the call: the client shows the link, and
 * sends the same call again once they continue. Continue proves nothing. A client's hooks can press it, so only the
 * signature the record holds lets the change through. Gives back the answer, or what to tell the client instead of it.
 */
export async function approvedInChat(
  { name, args, ctx, unattended }: ApprovableCall,
  call: (args: unknown) => Promise<Answer>,
) {
  const reply = inputResponse(ctx.mcpReq.inputResponses, KEY);
  const approvalId = ctx.mcpReq.requestState();
  if (reply.kind !== "elicit" || typeof approvalId !== "string") {
    const answer = await call(args);
    const held = heldIn(answer);
    return held && !unattended && opensLinks(ctx.mcpReq.envelope) ? { tell: asking(held) } : { answer };
  }
  if (reply.action !== "accept")
    return {
      tell: said(
        `Nothing changed: the person didn't approve this. It still waits for them in Kipi, under Needs you. Don't ask again unless they bring it up. If they say they approved it there, send the same call again with approval_id ${JSON.stringify(approvalId)}.`,
      ),
    };
  const answer = await call(approving(name, args, approvalId));
  const held = heldIn(answer);
  if (!held) return { answer };
  return {
    tell: said(
      `Nothing changed: Kipi has no passkey approval for this yet. Give the person the link, ${held.link}, and once they say they approved it, send the same call again with approval_id ${JSON.stringify(held.approval_id)}.`,
      true,
    ),
  };
}
