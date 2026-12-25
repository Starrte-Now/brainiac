import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

/** The generated map at the folder's root (folder-guide.ts). It names sensitive notes where the laptop keeps them. */
export const INDEX = "INDEX.md";

const PRIVATE = [
  "facts/education",
  "facts/tests",
  "history",
  "identity",
  "health",
  "finance",
  "people",
  "letters",
  "diary",
  "documents/files",
  "unorganized",
  "inbox",
];

const EDITS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const READS = new Set(["Read", "Grep", "Glob"]);

/** The parts of a tool's input the hook reads. Each tool sends its own, and `refusal` checks the ones it uses. */
interface ToolInput {
  readonly command?: unknown;
  readonly file_path?: unknown;
  readonly notebook_path?: unknown;
  readonly path?: unknown;
  readonly pattern?: unknown;
}
export interface ToolCall {
  readonly tool_name: string;
  readonly tool_input: ToolInput;
  readonly cwd: string;
}

const isInput = (value: unknown): value is ToolInput => typeof value === "object" && value !== null;

/**
 * What Claude Code sends the hook. Checked by hand, because this runs before every tool call an agent makes and
 * loading ArkType took most of its time.
 */
export function toolCall(sent: string): ToolCall {
  const call: unknown = JSON.parse(sent);
  if (
    typeof call !== "object" ||
    call === null ||
    !("tool_name" in call && "tool_input" in call && "cwd" in call) ||
    typeof call.tool_name !== "string" ||
    typeof call.cwd !== "string" ||
    !isInput(call.tool_input)
  )
    throw new TypeError("The hook needs a tool call with tool_name, tool_input and cwd.");
  return { tool_name: call.tool_name, tool_input: call.tool_input, cwd: call.cwd };
}

function real(path: string): string {
  const missing: Array<string> = [];
  let found = path;
  while (!existsSync(found)) {
    const parent = dirname(found);
    if (parent === found) return path;
    missing.unshift(basename(found));
    found = parent;
  }
  return join(realpathSync.native(found), ...missing);
}

function shellWords(command: string): Array<string> {
  const words: Array<string> = [];
  let word = "";
  let quote = "";
  const open: Array<string> = [];
  const end = () => {
    if (word) words.push(word);
    word = "";
  };
  for (let i = 0; i < command.length; i++) {
    const char = command.charAt(i);
    if (quote === '"' && (char === "`" || (char === "$" && command.charAt(i + 1) === "("))) {
      end();
      open.push(char === "`" ? '"`' : '")');
      quote = "";
      if (char === "$") i++;
    } else if (!quote && open.length > 0 && char === open.at(-1)?.at(-1)) {
      end();
      if (open.pop()?.startsWith('"')) quote = '"';
    } else if (!quote && char === "(") {
      end();
      open.push(")");
    } else if (quote && char === quote) quote = "";
    else if (quote === "'") word += char;
    else if (char === "\\") word += command.charAt(++i);
    else if (quote) word += char;
    else if (char === "'" || char === '"') quote = char;
    else if (/[\s;|&<>()=`]/.test(char)) end();
    else word += char;
  }
  end();
  return words;
}

function within(path: string, folder: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** `path` as a shell command writes it: on Windows the shell (Git Bash) takes `\` as an escape, so with `/`. */
export const slashed = (path: string) => path.replaceAll(sep, "/");

const isKipi = (word: string) => /(^|[\\/])kipi(\.exe)?$/i.test(word);

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

export function refusal(
  call: ToolCall,
  configured: string,
  {
    home = homedir(),
    keepSensitive = false,
  }: { readonly home?: string; readonly keepSensitive?: boolean } = {},
): string | undefined {
  const input = call.tool_input;
  const vault = real(configured);
  // Joined without normalizing, so `real` sees `link/..` as the OS does.
  const at = (...parts: Array<string>) =>
    real(
      parts.reduce((path, part) => {
        const expanded = part.replace(/^~(?=$|[\\/])/, home);
        return isAbsolute(expanded) ? expanded : `${path}${sep}${expanded}`;
      }, call.cwd),
    );
  const tools = "Use the kipi MCP tools instead (describe, query, get, create, update)";

  const file = text(input.file_path) ?? text(input.notebook_path);
  if (EDITS.has(call.tool_name) && file !== undefined && within(at(file), vault))
    return `${at(file)} is in the person's Kipi record, which changes only through Kipi. ${tools}, so the change is attributed and checked.`;

  if (call.tool_name === "Bash") {
    const command = (text(input.command) ?? "")
      .replaceAll(/\\\r?\n/g, "")
      .replaceAll(/\$\{HOME\}|\$HOME(?!\w)/g, slashed(home));
    const named = [...new Set([vault, configured, slashed(vault), slashed(configured)])].some((name) =>
      command
        .split(name)
        .slice(1)
        .some((after) => !/^[\w.-]/.test(after)),
    );
    const words = shellWords(command);
    const nested = words.flatMap((word, i) =>
      ["-c", "eval"].includes(words[i - 1] ?? "") ? shellWords(word) : [],
    );
    const all = [...words, ...nested];
    // Anything between the words is an option, so a kipi command that says both is refused.
    const turnsOn = all.some((word, at) => {
      if (!isKipi(word)) return false;
      const next = all.findIndex((other, i) => i > at && isKipi(other));
      const said = all.slice(at + 1, next < 0 ? undefined : next);
      const sensitive = said.indexOf("sensitive");
      return sensitive >= 0 && said.includes("on", sensitive);
    });
    if (turnsOn)
      return "Only the person turns on keeping sensitive notes on this laptop. Ask them to run `kipi sensitive on` in their own terminal.";
    if (named || [".", ...words, ...nested].some((word) => within(at(word), vault)))
      return `This command touches ${vault}, the person's Kipi record. Don't read or change it from the shell. ${tools}.`;
  }

  if (READS.has(call.tool_name)) {
    const pattern = call.tool_name === "Glob" ? (text(input.pattern)?.split("/") ?? []) : [];
    const wild = pattern.findIndex((part) => /[*?[{]/.test(part));
    const fixed = (wild < 0 ? pattern : pattern.slice(0, wild)).join("/") || ".";
    const target = at(text(input.file_path) ?? text(input.path) ?? ".", fixed);
    const blocked = [...PRIVATE, ...(keepSensitive ? [INDEX] : [])]
      .map((folder) => join(vault, folder))
      .find((folder) => within(target, folder) || within(folder, target));
    // A note's file sits in a files/ folder beside it, and every file the upload checks clear is sensitive.
    const parts = relative(vault, target).split(sep);
    const files = within(target, vault) ? parts.findIndex((part) => part.toLowerCase() === "files") : -1;
    const beside = files < 0 ? undefined : join(vault, ...parts.slice(0, files + 1));
    if (blocked ?? beside)
      return `${blocked ?? beside} holds sensitive notes, vault documents or raw inbox input, so it isn't read from disk. ${tools}, which apply this connection's permissions.`;
  }
  return undefined;
}
