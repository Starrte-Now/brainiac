import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";

import { answeredInChat } from "./answer-in-chat.ts";
import { approvedInChat } from "./approve-in-chat.ts";
import { runs } from "./chat.ts";
import { PROMPTS } from "./prompts.ts";
import { READS } from "./reads.ts";
import { serveSkill } from "./skill.ts";
import { ASK_PASSAGES, TOOLS } from "./tools.ts";
import type { Answer } from "./tools.ts";

export const INSTRUCTIONS =
  "For preferences, decisions or outcomes call describe first. Query Proposal and Question before offering. No implicit saves. If Kipi fails or misleads you, call report.";

const UNAVAILABLE = "Kipi couldn't finish that call. Get the note again before you retry a change.";

const say = (text: string) => ({
  messages: [{ role: "user" as const, content: { type: "text" as const, text } }],
});

export interface Serving {
  readonly passages?: boolean;
  readonly unattended?: boolean;
  /** The text of Kipi's skill. A laptop answering offline has none to give. */
  readonly skill?: () => Promise<string>;
}

function toolServer(
  call: (name: string, args: unknown) => Promise<Answer>,
  { passages, unattended = false, skill }: Serving,
): McpServer {
  const server = new McpServer({ name: "kipi", version: "0.0.0" }, { instructions: INSTRUCTIONS });
  for (const [name, tool] of Object.entries(TOOLS)) {
    // The SDK advertises this schema in tools/list. Its own check passes everything on: the record checks each call,
    // and a call refused here would never reach the audit log or the usage events that say what agents get wrong.
    const { jsonSchema, vendor, version }: StandardSchemaWithJSON["~standard"] = tool.input["~standard"];
    const inputSchema: StandardSchemaWithJSON = {
      "~standard": { jsonSchema, vendor, version, validate: (value) => ({ value }) },
    };
    const description = passages && name === "ask" ? ASK_PASSAGES : tool.description;
    // Claude Code runs a turn's calls one after another unless each tool says it only reads.
    const hint = READS.has(name) && { annotations: { readOnlyHint: true } };
    server.registerTool(name, { description, inputSchema, ...hint }, async (args, ctx) => {
      let answer: Answer;
      try {
        const made = { name, args, ctx, unattended };
        const outcome = await (runs(made, "request_info") ? answeredInChat : approvedInChat)(made, call);
        if ("tell" in outcome) return outcome.tell;
        answer = outcome.answer;
      } catch (error) {
        // oxlint-disable-next-line no-console -- the record's error log: Workers Logs, or the daemon's log on a laptop.
        console.error("mcp tool call failed", name, error);
        return { content: [{ type: "text", text: UNAVAILABLE }], isError: true };
      }
      if (!answer.ok) return { content: [{ type: "text", text: answer.error }], isError: true };
      const text = { type: "text" as const, text: JSON.stringify(answer.value) };
      return {
        content: [text, ...(answer.images ?? []).map((image) => ({ type: "image" as const, ...image }))],
      };
    });
  }
  for (const [name, prompt] of Object.entries(PROMPTS)) {
    const { title, description } = prompt;
    if ("args" in prompt)
      server.registerPrompt(name, { title, description, argsSchema: prompt.args }, (args) =>
        say(prompt.text(args)),
      );
    else server.registerPrompt(name, { title, description }, () => say(prompt.text()));
  }
  if (skill) serveSkill(server, skill);
  return server;
}

export const serveTools = (
  request: Request,
  call: (name: string, args: unknown) => Promise<Answer>,
  serving: Serving = {},
) => createMcpHandler(() => toolServer(call, serving)).fetch(request);
