import type { Fields } from "@kipi/core";
import { type } from "arktype";

const Added = type({ status: "'applied'", path: "string" });
const Refusal = type({ "message?": "string", "issues?": type({ message: "string" }).array() });

/** Puts what the person said in their inbox, where their Claude files it. Throws unless the record took it. */
export async function tell(
  text: string,
  { sensitive }: { readonly sensitive: boolean },
  add: (args: object) => Promise<Fields>,
): Promise<string> {
  const answer = await add({ text: `${text.trim()}\n`, ...(sensitive && { sensitive }) });
  const added = Added(answer);
  if (!(added instanceof type.errors)) return `In your inbox, for your Claude to file: ${added.path}`;
  const refused = Refusal(answer);
  const why =
    refused instanceof type.errors
      ? undefined
      : (refused.message ?? refused.issues?.map(({ message }) => message).join(" "));
  throw new Error(`Not added. ${why ?? "Kipi's answer had no result. Try again."}`);
}
