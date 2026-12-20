// What the rest of the Worker needs to know about `/mcp` without loading it. handler.ts brings in the MCP SDK,
// which costs startup CPU Cloudflare caps (docs/internals/02_architecture.md), so index.ts loads it on the first
// `/mcp` request; anything index.ts needs before that lives here.

import type { Selection } from "@kipi/core";

export const NEW_AGENT_SELECTION: Selection = { notes: [], folders: [], types: [] };

export const DEV_CLIENT = "kipi-dev";

export const mcpResource = (origin: string) => `${origin}/mcp`;

/** Where a client reads which OAuth server guards `/mcp` (RFC 9728); index.ts serves it. */
export const RESOURCE_METADATA = "/.well-known/oauth-protected-resource/mcp";
