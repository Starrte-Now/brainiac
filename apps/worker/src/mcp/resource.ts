// What the rest of the Worker needs to know about `/mcp` without loading it. handler.ts brings in the MCP SDK,
// which costs startup CPU Cloudflare caps (docs/internals/architecture.md), so index.ts loads it on the first
// `/mcp` request; anything index.ts needs before that lives here.

/** The connection a static dev token speaks through: no OAuth client or consent stands behind it. */
export const DEV_CLIENT = "brainiac-dev";

/** Where MCP clients connect, and what the protected-resource metadata names. */
export const mcpResource = (origin: string) => `${origin}/mcp`;

/** Where a client reads which OAuth server guards `/mcp` (RFC 9728); index.ts serves it. */
export const RESOURCE_METADATA = "/.well-known/oauth-protected-resource/mcp";
