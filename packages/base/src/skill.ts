import type { McpServer } from "@modelcontextprotocol/server";
import { skillEntry, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";

const FOLDER = "kipi";
const URI = `skill://${FOLDER}/SKILL.md`;
const HOUR_MS = 60 * 60_000;

/**
 * Serves Kipi's skill over MCP, so a client that takes skills learns how to work with a record by connecting, with
 * nothing to install. `text` reads the file the site publishes and the plugin ships, so there is one copy.
 */
export function serveSkill(server: McpServer, text: () => Promise<string>) {
  const entry = async () => skillEntry(FOLDER, { "SKILL.md": await text() });
  new SkillsExtension({
    // The same file for everyone, and nothing in it is anyone's.
    cacheHint: { ttlMs: HOUR_MS, cacheScope: "public" },
    source: {
      list: async () => ({ skills: [await entry()] }),
      get: async (uri) => (uri === URI ? entry() : undefined),
      read: async (uri) => (uri === URI ? { text: await text(), mimeType: "text/markdown" } : undefined),
    },
  }).attach(server);
}
