import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";

import { SENSITIVE_AREAS } from "@kipi/core";
import { type } from "arktype";
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { configDir, loadConfig, readConfig, saveConfig } from "../src/config.ts";
import { fileable, fileInbox, filer, filingArgs } from "../src/filing.ts";
import {
  isMassChange,
  isNote,
  KEEPS_SENSITIVE,
  isTemporary,
  otherSyncTools,
  unplaceable,
} from "../src/guards.ts";
import { refusal, toolCall, slashed } from "../src/hook.ts";
import { logout, startLogin } from "../src/login.ts";
import type { Waiting } from "../src/login.ts";
import { serveStdio } from "../src/mcp.ts";
import { callRecord } from "../src/record.ts";
import { recordSearch, searchCheck } from "../src/search-health.ts";
import { questionsReport } from "../src/questions.ts";
import { service } from "../src/service.ts";

describe("what the daemon takes from disk", () => {
  it("syncs notes, never hidden files, temp files or other tools' conflict copies", () => {
    expect(isNote("facts/tests/ielts-2026-11.md")).toBe(true);
    expect(isNote("applications/essay (1).md")).toBe(true);
    for (const path of [
      "notes/a.txt",
      ".kipi/state.md",
      ".obsidian/workspace.md",
      "notes/.~kipi-1234",
      "notes/a (conflicted copy 2026-11-14).md",
      "notes/a.sync-conflict-20261114-123456-ABCDEFG.md",
    ]) {
      expect(isNote(path), path).toBe(false);
    }
    expect(isNote("notes/plan 2.md")).toBe(true);
    expect(isNote("notes/plan 2.md", true)).toBe(false);
  });

  it("pauses for more than 50 notes, or 10% of the record from 5 notes up", () => {
    expect(isMassChange(1, 1)).toBe(false);
    expect(isMassChange(4, 10)).toBe(false);
    expect(isMassChange(5, 10)).toBe(true);
    expect(isMassChange(5, 60)).toBe(false);
    expect(isMassChange(50, 10_000)).toBe(false);
    expect(isMassChange(51, 10_000)).toBe(true);
  });
});

describe("which files the daemon moves", () => {
  it("never uploads what an editor, a browser or the system leaves while it works", () => {
    for (const path of [
      ".DS_Store",
      "scans/.~kipi-1234abcd-a.pdf",
      "~$cv.docx",
      "cv.docx~",
      "a.tmp",
      "film.mp4.crdownload",
      "x.pdf.download/x.pdf",
      "scans/Thumbs.db",
      ".git/config",
    ])
      expect(isTemporary(path), path).toBe(true);
    for (const path of ["cv.pdf", "part.txt", "downloads/cv.pdf", "a.template.docx", "tmp/cv.pdf"])
      expect(isTemporary(path), path).toBe(false);
  });

  it("never writes a file where it would be a note, hidden or, on Windows, something else", () => {
    expect(unplaceable("unorganized/files/a.pdf", "win32")).toBeUndefined();
    expect(unplaceable("unorganized/files/a.md")).toMatch(/note/);
    expect(unplaceable("unorganized/files/A.MD")).toMatch(/note/);
    expect(unplaceable(".git/hooks/post-checkout")).toMatch(/hidden/);
    for (const path of ["a.pdf:stream", "folder./a.pdf", "a.pdf ", "what?.pdf"]) {
      expect(unplaceable(path, "win32"), path).toMatch(/Windows/);
      expect(unplaceable(path, "linux"), path).toBeUndefined();
    }
  });
});

const settle = () => new Promise((resolve) => void setImmediate(resolve));

describe("the background filer", () => {
  const item = { rev: 1, raw: "", path: "inbox/a.md" } as const;

  it("files normal inbox items only", () => {
    expect(fileable({ ...item, class: "normal" })).toBe(true);
    expect(fileable({ ...item, class: "normal", path: "Inbox/a.md" })).toBe(true);
    expect(fileable({ ...item, class: "sensitive" })).toBe(false);
    expect(fileable({ ...item, class: "normal", path: "facts/roles/a.md" })).toBe(false);
    expect(fileable(undefined)).toBe(false);
  });

  it("runs one run at a time, once more for items that came during it, and not again for items it saw", async () => {
    const ends: Array<() => void> = [];
    const file = filer(() => new Promise<void>((resolve) => void ends.push(resolve)));
    file(["a"]);
    file(["b", "c"]);
    file(["a"]);
    expect(ends.length).toBe(1);
    ends[0]?.();
    await settle();
    expect(ends.length).toBe(2);
    ends[1]?.();
    await settle();
    file(["a", "b"]);
    expect(ends.length).toBe(2);
  });

  it("rejects when Claude Code is gone, instead of taking the daemon down", async () => {
    const claude = join(tmpdir(), "kipi-no-such-claude", "claude");
    await expect(fileInbox({ command: "kipi", args: [] }, { claude })).rejects.toThrow(/ENOENT/);
  });

  it("starts Claude Code with no built-in tools, no settings and no MCP server but Kipi", () => {
    const args = filingArgs({ command: "kipi", args: ["mcp", "serve", "--background"] });
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    expect(args[0]).toBe("-p");
    expect(args).toContain("--restricted");
    expect(args).toContain("--strict-mcp-config");
    expect([value("--tools"), value("--allowedTools")]).toEqual(["", "mcp__kipi__*"]);
    expect(JSON.parse(value("--mcp-config") ?? "")).toEqual({
      mcpServers: {
        kipi: { type: "stdio", command: "kipi", args: ["mcp", "serve", "--background"] },
      },
    });
  });
});

describe("other sync tools", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("finds Dropbox above the vault and Obsidian Sync in either plugin format", () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "kipi-tools-")));
    const vault = join(dir, "Dropbox", "vault");
    mkdirSync(join(vault, ".obsidian"), { recursive: true });
    expect(otherSyncTools(vault)).toEqual([]);
    writeFileSync(join(dir, "Dropbox", ".dropbox"), "");
    writeFileSync(join(vault, ".obsidian", "core-plugins.json"), JSON.stringify(["file-explorer", "sync"]));
    expect(otherSyncTools(vault)).toHaveLength(2);
    writeFileSync(join(vault, ".obsidian", "core-plugins.json"), JSON.stringify({ sync: false }));
    expect(otherSyncTools(vault)).toHaveLength(1);
  });
});

describe("kipi daemon install", () => {
  const program = ["/Users/nadia/My Apps/kipi", "daemon", "run"];

  it("writes a launchd agent that keeps the daemon running", () => {
    const unit = service({ platform: "darwin", home: "/Users/nadia", uid: 501, user: "nadia", program });
    expect(unit.path).toBe("/Users/nadia/Library/LaunchAgents/dev.kipi.daemon.plist");
    expect(unit.content).toContain("<string>/Users/nadia/My Apps/kipi</string>");
    expect(unit.content).toContain("<key>KeepAlive</key>");
    expect(unit.start.at(-1)).toEqual(["launchctl", "bootstrap", "gui/501", unit.path]);
  });

  it("writes a systemd user unit, quoting every argument", () => {
    const unit = service({
      platform: "linux",
      home: "/home/nadia",
      uid: 1000,
      user: "nadia",
      program: [...program, "100%"],
    });
    expect(unit.path).toBe("/home/nadia/.config/systemd/user/kipi.service");
    expect(unit.content).toContain('ExecStart="/Users/nadia/My Apps/kipi" "daemon" "run" "100%%"');
    expect(unit.start.at(-1)).toEqual(["systemctl", "--user", "enable", "--now", "kipi.service"]);
  });

  it("writes a Task Scheduler task for this user, quoting every argument as Windows splits them", () => {
    const unit = service({
      platform: "win32",
      home: String.raw`C:\Users\nadia`,
      uid: -1,
      user: "nadia",
      program: [String.raw`C:\Program Files\Kipi\kipi.exe`, "daemon", "run", 'say "hi"', "C:\\vault\\"],
    });
    expect(unit.path).toBe(String.raw`C:\Users\nadia\AppData\Roaming\kipi\daemon-task.xml`);
    expect(unit.content).toContain(String.raw`<Command>&quot;C:\Program Files\Kipi\kipi.exe&quot;</Command>`);
    expect(unit.content).toContain(
      String.raw`<Arguments>&quot;daemon&quot; &quot;run&quot; &quot;say \&quot;hi\&quot;&quot; &quot;C:\vault\\&quot;</Arguments>`,
    );
    expect(unit.content).toContain("<UserId>nadia</UserId>");
    expect(unit.start.at(-1)).toEqual(["schtasks", "/Run", "/TN", "Kipi daemon"]);
  });

  it("says so on a platform without a daemon yet", () => {
    expect(() => service({ platform: "aix", home: "/home/nadia", uid: 0, user: "nadia", program })).toThrow(
      /aix/,
    );
  });
});

describe("the config folder", () => {
  it("is the OS's, never the vault", () => {
    expect(configDir({}, "darwin", "/Users/nadia")).toBe("/Users/nadia/Library/Application Support/kipi");
    expect(configDir({}, "linux", "/home/nadia")).toBe("/home/nadia/.config/kipi");
    expect(configDir({ XDG_CONFIG_HOME: "/xdg" }, "linux", homedir())).toBe("/xdg/kipi");
    expect(configDir({ APPDATA: String.raw`D:\Roaming` }, "win32", String.raw`C:\Users\nadia`)).toBe(
      String.raw`D:\Roaming\kipi`,
    );
    expect(configDir({}, "win32", String.raw`C:\Users\nadia`)).toBe(
      String.raw`C:\Users\nadia\AppData\Roaming\kipi`,
    );
  });
});

describe("kipi hook", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "kipi-hook-")));
  const vault = join(home, "kipi");
  const code = join(home, "code");
  mkdirSync(join(vault, "identity"), { recursive: true });
  mkdirSync(join(vault, "facts", "roles"), { recursive: true });
  mkdirSync(code);
  symlinkSync(join(vault, "identity"), join(code, "ids"), "junction");
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const check = (tool_name: string, tool_input: object, cwd = code) =>
    refusal({ tool_name, tool_input, cwd }, vault, { home });

  it.each(SENSITIVE_AREAS)("keeps agents from reading %s off the disk", (area) => {
    expect(check("Read", { file_path: join(vault, area, "a.md") })).toMatch(/isn't read from disk/);
  });

  it("refuses edits and shell commands anywhere in the vault", () => {
    const calls: Array<[string, object, string?]> = [
      ["Edit", { file_path: join(vault, "facts/roles/acme-intern-2025.md") }],
      ["MultiEdit", { file_path: "~/kipi/me.md" }],
      ["Write", { file_path: join(vault, "new/folder/a.md") }],
      ["Write", { file_path: "me.md" }, vault],
      ["NotebookEdit", { notebook_path: join(vault, "a.ipynb") }],
      ["Bash", { command: `sed -i s/7.5/8/ ${slashed(vault)}/facts/tests/ielts-2026-11.md` }],
      ["Bash", { command: "cat ~/kipi/me.md" }],
      ["Bash", { command: 'rm "$HOME/kipi/inbox/a.md"' }],
      ["Bash", { command: "ls" }, join(vault, "facts")],
      ["Bash", { command: "cat kipi/identity/passport.md" }, home],
      ["Bash", { command: "printf new > kipi/facts/roles/new.md" }, home],
      ["Bash", { command: "cat ../kipi/me.md" }],
      ["Bash", { command: "cat \\\n../kipi/identity/passport.md" }],
      ["Bash", { command: 'echo "$(cat ../kipi/identity/passport.md)"' }],
      ["Bash", { command: 'echo "seen: `cat ../kipi/me.md`"' }],
      ["Bash", { command: 'echo "$(diff <(sort README.md) ../kipi/me.md)"' }],
      ["Bash", { command: "bash -c 'cat kipi/identity/passport.md'" }, home],
      ["Bash", { command: 'eval "cat ../kipi/me.md"' }],
    ];
    for (const [tool, input, cwd] of calls)
      expect(check(tool, input, cwd), `${tool} ${JSON.stringify(input)}`).toMatch(/Kipi record/);
    const spaced = join(home, "My Record");
    mkdirSync(join(spaced, "identity"), { recursive: true });
    for (const command of [
      `cat "${slashed(spaced)}/identity/passport.md"`,
      "printf new > 'My Record/facts/roles/new.md'",
      String.raw`cat My\ Record/me.md`,
      String.raw`ls "$HOME"/My\ Record`,
    ])
      expect(
        refusal({ tool_name: "Bash", tool_input: { command }, cwd: home }, spaced, { home }),
        command,
      ).toMatch(/Kipi record/);
  });

  it("refuses reads of sensitive folders, vault documents and the inbox, and searches that reach them", () => {
    const calls: Array<[string, object, string?]> = [
      ["Read", { file_path: join(vault, "identity/passport.md") }],
      ["Read", { file_path: join(vault, "facts/tests/ielts-2026-11.md") }],
      ["Read", { file_path: join(vault, "facts/education/bsc-northvale.md") }],
      ["Read", { file_path: join(vault, "documents/files/transcript-bsc.pdf") }],
      ["Read", { file_path: join(vault, "applications/tum/files/transcript-bsc.pdf") }],
      ["Grep", { pattern: "cgpa", path: join(vault, "applications/tum/Files") }],
      ["Read", { file_path: join(vault, "unorganized/upload-2026-11-15-0a1b2c3d4e5f.md") }],
      ["Read", { file_path: "inbox/a.md" }, vault],
      ["Read", { file_path: join(code, "ids/passport.md") }],
      ["Grep", { pattern: "cgpa", path: vault }],
      ["Grep", { pattern: "cgpa" }, vault],
      ["Grep", { pattern: "cgpa", path: join(vault, "history") }],
      ["Glob", { pattern: "identity/*.md" }, vault],
      ["Glob", { pattern: `${vault}/people/**` }],
      ["Glob", { pattern: "**/*.pdf", path: join(vault, "documents") }],
    ];
    // ids/ is identity/, so its .. is the vault, whatever the path looks like. Windows applies .. before links.
    if (process.platform !== "win32")
      calls.push(["Read", { file_path: join(code, "ids") + "/../facts/tests/ielts-2026-11.md" }]);
    for (const [tool, input, cwd] of calls)
      expect(check(tool, input, cwd), `${tool} ${JSON.stringify(input)}`).toMatch(/isn't read from disk/);
  });

  it("refuses the folder's map only where it names sensitive notes", () => {
    const call = { tool_name: "Read", tool_input: { file_path: join(vault, "INDEX.md") }, cwd: code };
    expect(refusal(call, vault, { home })).toBeUndefined();
    expect(refusal(call, vault, { home, keepSensitive: true })).toMatch(/isn't read from disk/);
  });

  it("lets agents read the guide Kipi keeps in a sensitive folder, and never a note by its name", () => {
    const guide = join(vault, "identity", "CONTEXT.md");
    const read = () => check("Read", { file_path: guide });
    expect(read()).toMatch(/isn't read from disk/);
    writeFileSync(guide, "---\ntype: Fact\n---\nPassport P123\n");
    expect(read()).toMatch(/isn't read from disk/);
    writeFileSync(guide, "<!-- Generated by Kipi, which rewrites this file. -->\n\n# identity/\n");
    expect(read()).toBeUndefined();
    expect(check("Edit", { file_path: guide })).toMatch(/Kipi record/);
    expect(check("Grep", { pattern: "P123", path: guide })).toMatch(/isn't read from disk/);
    rmSync(guide);
  });

  it("lets everything else through", () => {
    const calls: Array<[string, object, string?]> = [
      ["Read", { file_path: join(vault, "facts/roles/acme-intern-2025.md") }],
      ["Read", { file_path: join(code, "main.ts") }],
      ["Read", { file_path: join(code, "files/main.ts") }],
      ["Edit", { file_path: join(code, "main.ts") }],
      ["Write", { file_path: join(home, "kipi-notes.md") }],
      ["Bash", { command: "ls -la" }],
      ["Bash", { command: 'git commit -m "kipi notes"' }],
      ["Bash", { command: `cat ${home}/kipi-notes.md ${home}/kipi.bak` }],
      ["Bash", { command: 'cat "../kipi backup.md" "$(date)"' }],
      ["Grep", { pattern: "cgpa", path: join(vault, "facts/roles") }],
      ["Glob", { pattern: "facts/roles/*.md", path: vault }],
      ["Glob", { pattern: "src/**/*.ts" }],
      ["WebFetch", { url: "https://example.org" }],
      ["Bash", { command: "kipi sensitive off && kipi filing on" }],
    ];
    for (const [tool, input, cwd] of calls)
      expect(check(tool, input, cwd), `${tool} ${JSON.stringify(input)}`).toBeUndefined();
  });

  it("leaves turning on sensitive notes to the person", () => {
    for (const command of [
      "kipi sensitive on",
      "kipi --json sensitive -- on",
      "kipi --offline-model off sensitive on",
      "kipi sensitive --offline-model off on",
      "bash -c 'yes yes | script -q /dev/null ~/.local/bin/kipi sensitive on'",
    ])
      expect(check("Bash", { command }), command).toMatch(/Only the person/);
  });

  it("refuses with exit code 2 and the reason on stderr, and refuses nothing without a vault", () => {
    const bun = createRequire(import.meta.url).resolve("bun/bin/bun.exe");
    const run = (configured: boolean) => {
      const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), APPDATA: home };
      const dir = configDir(env, process.platform, home);
      saveConfig(dir, { deviceId: "test", ...(configured && { vault }) });
      const call = { tool_name: "Read", tool_input: { file_path: join(vault, "inbox/a.md") }, cwd: code };
      return spawnSync(bun, [join(import.meta.dirname, "../src/main.ts"), "hook"], {
        env,
        input: JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", ...call }),
        encoding: "utf8",
      });
    };
    const refused = run(true);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toMatch(/inbox holds sensitive notes/);
    expect(run(false).status).toBe(0);
  });

  it("takes only a whole tool call, so a changed format fails loudly instead of letting everything through", () => {
    const call = { tool_name: "Read", tool_input: { file_path: "a.md" }, cwd: code };
    expect(toolCall(JSON.stringify({ session_id: "s", ...call }))).toEqual(call);
    for (const broken of [
      null,
      [],
      { ...call, tool_name: undefined },
      { ...call, tool_input: null },
      { ...call, tool_input: "a.md" },
      { ...call, cwd: 1 },
    ])
      expect(() => toolCall(JSON.stringify(broken)), JSON.stringify(broken)).toThrow(/needs a tool call/);
  });
});

describe("kipi sensitive", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "kipi-sensitive-")));
  const vault = join(home, "kipi");
  mkdirSync(vault);
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  const bun = createRequire(import.meta.url).resolve("bun/bin/bun.exe");
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), APPDATA: home };
  const dir = configDir(env, process.platform, home);
  const run = (choice: "on" | "off") =>
    spawnSync(bun, [join(import.meta.dirname, "../src/main.ts"), "sensitive", choice], {
      env,
      input: "yes\n",
      encoding: "utf8",
    });

  it("on needs a person in a terminal, and says what never comes", () => {
    saveConfig(dir, { deviceId: "test", vault });
    const piped = run("on");
    expect([piped.status, loadConfig(dir).keepSensitive]).toEqual([1, undefined]);
    expect(piped.stderr).toMatch(/yourself in a terminal/);
    expect(KEEPS_SENSITIVE(vault)).toMatch(/Passports, IDs, visas, bank statements/);
  });

  it("off takes the map of them away at once, daemon or not", () => {
    saveConfig(dir, { deviceId: "test", vault, keepSensitive: true });
    writeFileSync(
      join(vault, "INDEX.md"),
      "<!-- Generated by Kipi, which rewrites this file. -->\nGRE 325\n",
    );
    expect(run("off").status).toBe(0);
    expect(loadConfig(dir)).toEqual({ deviceId: "test", vault });
    expect(existsSync(join(vault, "INDEX.md"))).toBe(false);
  });
});

describe("the config", () => {
  it("is made by a command, never by reading a setting again while one runs", () => {
    const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "kipi-config-"))), "kipi");
    expect(readConfig(dir)).toBeUndefined();
    expect(existsSync(dir)).toBe(false);
    const made = loadConfig(dir);
    expect([loadConfig(dir), readConfig(dir)]).toEqual([made, made]);
    rmSync(dirname(dir), { recursive: true });
  });
});

const postBack = (url: URL, form: Record<string, string>) =>
  fetch(`http://127.0.0.1:${url.searchParams.get("port")}/callback`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  });

describe("kipi login", () => {
  let dir = "";
  let login: Waiting | undefined;
  afterEach(() => {
    login?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("takes the token only with its own state, and saves it readable by this user alone", async () => {
    login = await startLogin("https://kipi.test", "Ada's laptop");
    const url = new URL(login.url);
    expect(url.origin + url.pathname).toBe("https://kipi.test/cli/login");
    expect(url.searchParams.get("device")).toBe("Ada's laptop");
    const state = url.searchParams.get("state") ?? "";
    expect(state.length).toBeGreaterThanOrEqual(32);
    const token = `brn_${"a".repeat(64)}_${"b".repeat(43)}`;

    expect((await postBack(url, { token, state: "x".repeat(state.length) })).status).toBe(400);
    expect((await postBack(url, { token, state: "" })).status).toBe(400);
    expect((await postBack(url, { token: "not-a-token", state })).status).toBe(400);
    const pending = Symbol("pending");
    expect(await Promise.race([login.token, pending])).toBe(pending);

    expect((await postBack(url, { token, state })).status).toBe(200);
    expect(await login.token).toBe(token);

    dir = realpathSync(mkdtempSync(join(tmpdir(), "kipi-login-")));
    saveConfig(dir, { ...loadConfig(dir), token });
    expect(loadConfig(dir).token).toBe(token);
    // Windows has no mode bits; the config folder there is in the user's own AppData.
    const mode = process.platform === "win32" ? 0o600 : statSync(join(dir, "config.json")).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("never sends a token to logout in the clear, except to this machine", async () => {
    const token = `brn_${"a".repeat(64)}_${"b".repeat(43)}`;
    await expect(logout("http://kipi.test", token)).rejects.toThrow(/isn't https/);
  });
});

const ask = () => callRecord("https://kipi.example", "brn_x", "query", {});
const answering = (result: unknown) => async () => Response.json({ jsonrpc: "2.0", id: 1, result });

const questionRow = (i: number, deadline?: string) => ({
  id: `q${i}`,
  fields: { question: `Question ${i}?`, why: `Why ${i}`, ...(deadline && { deadline }) },
});

const checkOf = (unindexed?: object) =>
  searchCheck({ counts: { notes: 3, unindexed } }, "https://kipi.example");

describe("kipi doctor, on the record's search", () => {
  it("says what this device may see that search doesn't hold, and where to retry", () => {
    expect(checkOf({ failed: 2, pending: 2, paths: ["facts/gr\u001b[2Jant.md"] })).toEqual({
      ok: false,
      text: "2 notes in your record can't be fully searched: indexing failed. Open each at https://kipi.example and press Retry: facts/gr?[2Jant.md, and 1 more. 2 notes still being indexed.",
    });
    expect(checkOf({ failed: 0, pending: 2 })).toMatchObject({
      ok: true,
      text: expect.stringContaining("2 notes"),
    });
    expect(searchCheck({ counts: { notes: 3 } }, "https://kipi.example").ok).toBe(true);
  });

  it("isn't a failure when the record can't be reached: offline answers come from the last sync", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    const check = await recordSearch("https://kipi.example", "brn_x");
    expect(check).toMatchObject({ ok: true, text: expect.stringContaining("wasn't checked") });
    vi.stubGlobal("fetch", async () => new Response("<html>Sign in to this Wi-Fi", { status: 200 }));
    expect((await recordSearch("https://kipi.example", "brn_x")).text).not.toMatch(/JSON|token|<html>/);
    vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
    expect(await recordSearch("https://kipi.example", "brn_x")).toMatchObject({ ok: false });
    vi.unstubAllGlobals();
  });
});

describe("kipi questions", () => {
  const NOW = Date.UTC(2026, 10, 15);

  it("prints the ones asked now, each with why, and where to answer them", () => {
    const rows = [questionRow(0, "2026-11-18"), ...Array.from({ length: 6 }, (_, i) => questionRow(i + 1))];
    expect(questionsReport({ rows }, "https://kipi.example", NOW, false)).toEqual([
      "? Question 0?  (Why 0)",
      "? Question 1?  (Why 1)",
      "? Question 2?  (Why 2)",
      "? Question 3?  (Why 3)",
      "? Question 4?  (Why 4)",
      "2 more wait: kipi questions --all",
      "Answer them at https://kipi.example/questions",
    ]);
    expect(questionsReport({ rows }, "https://kipi.example", NOW, true)).toHaveLength(8);
    expect(questionsReport({ rows: [] }, "https://kipi.example", NOW, false)).toEqual([
      "No questions: nothing missing that Kipi can find.",
    ]);
  });

  it("reads one tool call's answer, and says so when the record can't be reached", async () => {
    try {
      vi.stubGlobal("fetch", answering({ content: [{ type: "text", text: '{"rows":[]}' }] }));
      expect(await ask()).toEqual({ rows: [] });
      vi.stubGlobal("fetch", answering({ content: [{ type: "text", text: "bad filter" }], isError: true }));
      await expect(ask()).rejects.toThrow("bad filter");
      vi.stubGlobal("fetch", async () => {
        throw new TypeError("offline");
      });
      await expect(ask()).rejects.toThrow(/needs it online/);
      await expect(callRecord("http://kipi.example", "brn_x", "query", {})).rejects.toThrow(/isn't https/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

const call = (id: number, name: string) =>
  JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } });
const answered = (id: number) => Response.json({ jsonrpc: "2.0", id, result: {} });
const cut = () =>
  new Response(new ReadableStream({ start: (to) => to.error(new TypeError("terminated")) }), {
    headers: { "content-type": "application/json" },
  });

describe("kipi mcp serve", () => {
  const Sent = type({ id: "number", params: { name: "string" } });
  /** Serves these calls, all sent at once, and gives what was written back. */
  const serve = async (
    calls: ReadonlyArray<string>,
    record: (id: number) => Response | Promise<Response>,
  ) => {
    const lines: Array<string> = [];
    vi.stubGlobal("fetch", async (_: URL, { body }: { body: string }) =>
      record(Sent.assert(JSON.parse(body)).id),
    );
    try {
      await serveStdio({
        server: "https://kipi.example",
        token: "brn_x",
        input: Readable.from(calls.map((line) => `${line}\n`)),
        write: (line) => void lines.push(line),
      });
    } finally {
      vi.unstubAllGlobals();
    }
    return lines.map((line) =>
      type({ id: "number", "error?": { message: "string" } }).assert(JSON.parse(line)),
    );
  };

  it("sends reads together, and gives back each answer as it comes", async () => {
    const all = Promise.withResolvers<void>();
    const first = Promise.withResolvers<void>();
    let arrived = 0;
    const lines = await serve([call(1, "query"), call(2, "get"), call(3, "ask")], async (id) => {
      if (++arrived === 3) all.resolve();
      // One at a time, the first would wait here for two that are never sent.
      await all.promise;
      if (id === 1) await first.promise;
      if (id === 3) first.resolve();
      return answered(id);
    });
    expect(new Set(lines.map(({ id }) => id))).toEqual(new Set([1, 2, 3]));
    expect(lines).toHaveLength(3);
    expect(lines[0]?.id).not.toBe(1);
  });

  it("sends the newest protocol's version, method and name as headers, and none of them for an older client", async () => {
    const version = "2026-07-28";
    const sent: Array<Headers> = [];
    vi.stubGlobal("fetch", async (_: URL, init: RequestInit) => {
      sent.push(new Headers(init.headers));
      return answered(sent.length);
    });
    onTestFinished(() => void vi.unstubAllGlobals());
    const _meta = { "io.modelcontextprotocol/protocolVersion": version };
    const newest = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "update", _meta } };
    await serveStdio({
      server: "https://kipi.example",
      token: "brn_x",
      input: Readable.from([`${JSON.stringify(newest)}\n`, `${call(2, "update")}\n`]),
      write: () => {},
    });
    const names = ["mcp-protocol-version", "mcp-method", "mcp-name"];
    expect(sent.map((headers) => names.map((name) => headers.get(name)))).toEqual([
      [version, "tools/call", "update"],
      [null, null, null],
    ]);
  });

  it("holds a change until the reads before it end, and the reads after it until it ends", async () => {
    const events: Array<string> = [];
    await serve([call(1, "query"), call(2, "get"), call(3, "update"), call(4, "get")], async (id) => {
      events.push(`sent ${id}`);
      await new Promise<void>((done) => void setImmediate(done));
      events.push(`answered ${id}`);
      return answered(id);
    });
    expect(events).toEqual([
      "sent 1",
      "sent 2",
      "answered 1",
      "answered 2",
      "sent 3",
      "answered 3",
      "sent 4",
      "answered 4",
    ]);
  });

  it("fails only the call whose answer was cut off", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    const lines = await serve([call(1, "query"), call(2, "get"), call(3, "update"), call(4, "get")], (id) =>
      id === 1 || id === 3 ? cut() : answered(id),
    );
    const failed = lines.filter(({ error }) => error);
    expect(failed.map(({ id }) => id)).toEqual([1, 3]);
    expect(failed[0]?.error?.message).toContain("cut off");
    expect(lines).toHaveLength(4);
  });
});
