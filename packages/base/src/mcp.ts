// The MCP server every transport answers with: every tool and prompt in this package, each tool call answered by
// `call`. The Worker's `/mcp` serves it in front of the record, `kipi mcp serve` in front of the local copy
// when the record can't be reached, and the filing eval in front of its fixture record, so all three advertise
// exactly the same tools.
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";

import { PROMPTS } from "./prompts.ts";
import { TOOLS } from "./tools.ts";
import type { Answer } from "./tools.ts";

// A client without the skill may otherwise skip describe and miss its consent rules.
export const INSTRUCTIONS =
  "For preferences, decisions or outcomes call describe first. Query Proposal and Question before offering. No implicit saves. If Kipi fails or misleads you, call report.";

const UNAVAILABLE = "Kipi couldn't finish that call. Get the note again before you retry a change.";

/** A prompt's text as the one user message prompts/get returns. */
const say = (text: string) => ({
  messages: [{ role: "user" as const, content: { type: "text" as const, text } }],
});

/** An MCP server with every tool and prompt, each tool call answered by `call`. Stateless: one per request. */
function toolServer(call: (name: string, args: unknown) => Promise<Answer>): McpServer {
  const server = new McpServer({ name: "kipi", version: "0.0.0" }, { instructions: INSTRUCTIONS });
  for (const [name, tool] of Object.entries(TOOLS)) {
    // The SDK advertises this schema in tools/list. Its own check passes everything on: the record checks each call,
    // and a call refused here would never reach the audit log or the usage events that say what agents get wrong.
    const { jsonSchema, vendor, version }: StandardSchemaWithJSON["~standard"] = tool.input["~standard"];
    const inputSchema: StandardSchemaWithJSON = {
      "~standard": { jsonSchema, vendor, version, validate: (value) => ({ value }) },
    };
    server.registerTool(name, { description: tool.description, inputSchema }, async (args) => {
      let answer: Answer;
      try {
        answer = await call(name, args);
      } catch (error) {
        // The record or the network failed: its words are for the logs, not the agent.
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
  return server;
}

/** Answers one MCP request, each tool call by `call`. Both protocol eras are served, since clients move at their own pace. */
export const serveTools = (request: Request, call: (name: string, args: unknown) => Promise<Answer>) =>
  createMcpHandler(() => toolServer(call)).fetch(request);
