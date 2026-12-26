import { inputRequired, inputResponse } from "@modelcontextprotocol/server";

import { adding, canShow, said } from "./chat.ts";
import type { ChatCall, Run } from "./chat.ts";
import { heldIn } from "./waiting.ts";
import type { Held } from "./waiting.ts";

const KEY = "approve";
const NAMED = 3;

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

/**
 * Runs one call, and when it needs the person's passkey asks for it inside the call: the client shows the link, and
 * sends the same call again once they continue. Continue proves nothing. A client's hooks can press it, so only the
 * signature the record holds lets the change through. Gives back the answer, or what to tell the client instead of it.
 */
export async function approvedInChat(call: ChatCall, run: Run) {
  const { name, args, ctx } = call;
  const reply = inputResponse(ctx.mcpReq.inputResponses, KEY);
  const approvalId = ctx.mcpReq.requestState();
  if (reply.kind !== "elicit" || typeof approvalId !== "string") {
    const answer = await run(name, args);
    const held = heldIn(answer);
    return held && canShow("url", call) ? { tell: asking(held) } : { answer };
  }
  if (reply.action !== "accept")
    return {
      tell: said(
        `Nothing changed: the person didn't approve this. It still waits for them in Kipi, under Needs you. Don't ask again unless they bring it up. If they say they approved it there, send the same call again with approval_id ${JSON.stringify(approvalId)}.`,
      ),
    };
  const answer = await run(name, adding(call, { approval_id: approvalId }));
  const held = heldIn(answer);
  if (!held) return { answer };
  return {
    tell: said(
      `Nothing changed: Kipi has no passkey approval for this yet. Give the person the link, ${held.link}, and once they say they approved it, send the same call again with approval_id ${JSON.stringify(held.approval_id)}.`,
      true,
    ),
  };
}
