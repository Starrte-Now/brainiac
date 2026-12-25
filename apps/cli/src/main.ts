#!/usr/bin/env bun
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import type { Daemon } from "./daemon.ts";
import type { Answer } from "@kipi/base";

import { configDir, loadConfig, readConfig, saveConfig } from "./config.ts";
import type { Config, Diary } from "./config.ts";
import type { Bridge } from "./filing.ts";
import type { Source } from "./imports.ts";
import { serveStdio } from "./mcp.ts";
import { service } from "./service.ts";

const USAGE = `kipi login [--server <url>]
kipi logout
kipi daemon run [--vault <dir>] [--server <url>] [--repair]
kipi daemon install [--vault <dir>] [--server <url>]
kipi daemon uninstall
kipi mcp serve [--server <url>] [--background]
kipi ask <question> [--json]
kipi tell <text> [--sensitive]
kipi scan <file or folder>...
kipi import [<file or folder>...] [--vault <folder>]
kipi questions [--all] [--json]
kipi photos [--json]
kipi filing [on|off|now]
kipi diary [on|off|show|log|skip] [<folder>...]
kipi files [on|off|fetch]
kipi add <file>...
kipi sensitive [on|off]
kipi search [--offline-model on|off]
kipi hook
kipi resume [--undo]
kipi repair
kipi restore <file> [<version>]
kipi doctor`;

const self = () =>
  // A compiled binary's embedded script: /$bunfs/ on macOS and Linux, B:\~BUN\ on Windows.
  /^(\/\$bunfs\/|[A-Z]:[\\/]~BUN[\\/])/i.test(Bun.main) ? [process.execPath] : [process.execPath, Bun.main];

const bridge = (): Bridge => {
  const [command = process.execPath, ...args] = self();
  return { command, args: [...args, "mcp", "serve", "--background"] };
};

async function fileNow(claude: string): Promise<boolean> {
  const { fileInbox } = await import("./filing.ts");
  const { code, events } = await fileInbox(bridge(), { claude });
  const result = events.find((event) => event["type"] === "result");
  const said = typeof result?.["result"] === "string" ? `\n${result["result"]}` : "";
  if (code === 0) console.log(`Filing run finished.${said}`);
  else console.error(`The filing run stopped (exit ${code}).${said}`);
  return code === 0;
}

const unit = () =>
  service({
    platform: process.platform,
    home: homedir(),
    uid: userInfo().uid,
    user: userInfo().username,
    program: [...self(), "daemon", "run"],
  });

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(argv: ReadonlyArray<string>): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      vault: { type: "string" },
      server: { type: "string" },
      repair: { type: "boolean" },
      undo: { type: "boolean" },
      all: { type: "boolean" },
      json: { type: "boolean" },
      sensitive: { type: "boolean" },
      background: { type: "boolean" },
      "offline-model": { type: "string" },
    },
  });
  const dir = configDir();
  let config: Config = loadConfig(dir);
  const [command, sub, ...rest] = positionals;
  const saved = { server: config.server, token: config.token };
  const otherServer = values.server !== undefined && values.server !== config.server;
  if (otherServer && config.token && command !== "login")
    fail(
      `This computer is logged in to ${config.server}. Run kipi logout first, or kipi login --server ${values.server}.`,
    );
  const source = command === "scan" || command === "import";
  if ((values.vault && !source) || values.server) {
    config = {
      ...config,
      ...(values.vault &&
        !source && {
          vault: existsSync(values.vault) ? realpathSync(values.vault) : resolve(values.vault),
        }),
      ...(values.server && command !== "login" && { server: values.server }),
    };
    saveConfig(dir, config);
  }
  const token = process.env["KIPI_TOKEN"] || config.token;
  const vault = config.vault;

  if (command === "login") {
    const server = values.server ?? config.server;
    if (!server) fail("kipi login needs --server <url> once.");
    const { logout, openBrowser, startLogin } = await import("./login.ts");
    const login = await startLogin(server, hostname());
    console.log(`Opening your browser to connect this computer. If it doesn't open, go to:\n${login.url}`);
    openBrowser(login.url);
    const fresh = await login.token;
    saveConfig(dir, { ...config, server, token: fresh });
    if (saved.server && saved.token) await logout(saved.server, saved.token).catch(() => {});
    console.log("Logged in. Restart the daemon if it is running, so it syncs with the new connection.");
    return;
  }
  if (command === "logout") {
    if (!saved.server || !saved.token) fail("Not logged in on this computer.");
    const { logout } = await import("./login.ts");
    try {
      await logout(saved.server, saved.token);
    } catch (error) {
      fail(`Couldn't reach ${saved.server} to end this connection, so it is still saved: ${String(error)}`);
    }
    const { token: _ended, ...kept } = config;
    saveConfig(dir, kept);
    console.log("Logged out: this computer's connection is ended, and its token deleted.");
    return;
  }

  if (command === "daemon" && sub === "run") {
    if (!vault || !config.server) fail("kipi daemon run needs --vault <dir> and --server <url> once.");
    const [
      { lockVault, watchRequests },
      { Daemon },
      { fileable, filer },
      { tokenKey },
      { modelDir },
      { socketLink },
      { fileCloud },
      { removeMap },
      { healthOf, reportHealth },
    ] = await Promise.all([
      import("./commands.ts"),
      import("./daemon.ts"),
      import("./filing.ts"),
      import("./offline.ts"),
      import("./model.ts"),
      import("./link.ts"),
      import("./file-cloud.ts"),
      import("./folder-guide.ts"),
      import("./health.ts"),
    ]);
    let unlock: () => void;
    try {
      unlock = lockVault(dir, vault);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    const { server, deviceId, filing } = config;
    /** File sync takes the texts away when files are off, but there is none while this laptop is signed out. */
    const dropIfOff = (running: Daemon) => {
      if (loadConfig(dir).files === false) running.dropTexts(() => true);
    };
    const start = async (repair: boolean) => {
      const { keepSensitive = false, offlineModel } = loadConfig(dir);
      const daemon = await Daemon.start({
        root: vault,
        deviceId,
        connect: socketLink(server, token),
        ...(token && { tokenKey: tokenKey(token) }),
        ...(keepSensitive && { keepSensitive }),
        ...(repair && { repair }),
        ...(token && {
          files: {
            cloud: fileCloud(server, token, keepSensitive),
            enabled: () => loadConfig(dir).files !== false,
          },
        }),
        ...(offlineModel !== false && {
          embedder: (await import("./offline-model.ts")).inWorker(modelDir(dir), {
            fetch: true,
            idleMs: 60_000,
            enabled: () => loadConfig(dir).offlineModel !== false,
          }),
        }),
      });
      if (filing) {
        const file = filer(() => fileNow(filing.claude).then(() => {}));
        const fileNew = (ids: Iterable<string>) =>
          file([...ids].filter((id) => fileable(daemon.client.state.remote.get(id))));
        daemon.subscribe(fileNew);
        fileNew(daemon.client.state.remote.keys());
      }
      dropIfOff(daemon);
      return daemon;
    };
    let daemon = await start(values.repair ?? false);
    let restarting = Promise.resolve();
    watchRequests(dir, vault, (what) => {
      const report = (error: unknown) => console.error(`kipi ${what} failed:`, error);
      if (what === "restart")
        restarting = restarting.then(async () => {
          daemon.stop();
          // Stopping writes what the map still had to say, and that was for the setting before this one.
          if (!loadConfig(dir).keepSensitive) removeMap(vault);
          try {
            daemon = await start(false);
          } catch (error) {
            // Stopped and not started again: only a new process can sync now, and its service starts one.
            report(error);
            process.exit(1);
          }
        });
      if (what === "resume") daemon.resume().catch(report);
      if (what === "undo") daemon.resume({ undo: true }).catch(report);
      if (what === "repair") daemon.repair().catch(report);
      if (what === "files") {
        if (daemon.files) daemon.files.wake(true);
        else dropIfOff(daemon);
      }
      if (what === "fetch") daemon.files?.fetchAgain();
    });
    if (token)
      reportHealth(server, token, () => {
        const { keepSensitive = false, files } = loadConfig(dir);
        return healthOf(daemon, { keepsSensitive: keepSensitive, filesOn: files !== false });
      });
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => {
        daemon.stop();
        unlock();
        process.exit(0);
      });
    }
    console.log(`Syncing ${vault}.`);
    return;
  }
  if (command === "daemon" && sub === "install") {
    if (!vault || !config.server) fail("kipi daemon install needs --vault <dir> and --server <url> once.");
    const { path, content, encoding, unload, start } = unit();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, encoding ?? "utf8");
    if (unload) spawnSync(unload[0], unload.slice(1), { stdio: "ignore" });
    for (const step of start) {
      const run = spawnSync(step[0], step.slice(1), { stdio: "inherit" });
      if (run.status !== 0) fail(`${step.join(" ")} failed.`);
    }
    console.log(`Installed ${path}: the daemon now starts when you log in.`);
    return;
  }
  if (command === "daemon" && sub === "uninstall") {
    const { path, stop } = unit();
    for (const step of stop) spawnSync(step[0], step.slice(1), { stdio: "inherit" });
    rmSync(path, { force: true });
    console.log(`Removed ${path}.`);
    return;
  }
  if (command === "mcp" && sub === "serve") {
    if (!config.server || !token)
      fail("kipi mcp serve needs --server <url> once, and kipi login (or KIPI_TOKEN).");
    const local = {
      vault,
      deviceId: config.deviceId,
      token,
      get keepSensitive() {
        return readConfig(dir)?.keepSensitive ?? false;
      },
      get files() {
        return readConfig(dir)?.files !== false;
      },
      ...(values.background && { background: true }),
      model: async () => {
        const [{ inWorker }, { modelDir }, { threadsFor }] = await Promise.all([
          import("./offline-model.ts"),
          import("./model.ts"),
          import("./runtime.ts"),
        ]);
        return inWorker(modelDir(dir), {
          fetch: false,
          idleMs: 5 * 60_000,
          threads: threadsFor(),
          enabled: () => readConfig(dir)?.offlineModel !== false,
        });
      },
    };
    let copy: Promise<{ call: (name: string, args: unknown) => Promise<Answer> }> | undefined;
    try {
      await serveStdio({
        server: config.server,
        token,
        input: process.stdin,
        write: (line) => process.stdout.write(`${line}\n`),
        ...(values.background && { background: true }),
        offline: async (name, args) => {
          copy ??= import("./offline.ts").then(({ localCopy }) => localCopy(local));
          return (await copy).call(name, args);
        },
      });
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  if (command === "scan" || command === "import") {
    const last = join(dir, "scan.json");
    const named = [
      ...[sub, ...rest].filter((path) => path !== undefined),
      ...(values.vault ? [values.vault] : []),
    ];
    const { importSources, readSource, scanReport, Scan } = await import("./imports.ts");
    let paths = named.map((path) => resolve(path));
    if (command === "scan" && paths.length === 0) fail("kipi scan <file or folder>...");
    if (paths.length === 0) {
      if (!existsSync(last)) fail("Nothing to import: kipi scan <file or folder> first, or name them.");
      paths = Scan.assert(JSON.parse(readFileSync(last, "utf8"))).paths;
    }
    const sources: Array<Source> = [];
    for (const path of paths) {
      try {
        sources.push(await readSource(path, vault));
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
      }
    }
    if (command === "scan") {
      for (const line of sources.flatMap(scanReport)) console.log(line);
      writeFileSync(last, JSON.stringify({ paths }));
      return console.log(
        "\nNothing has left this computer. kipi import sends these: each note as a proposal you review, and inbox items for your Claude to file.",
      );
    }
    if (!config.server || !token) fail("kipi import needs kipi login first.");
    const server = config.server;
    const { callRecord } = await import("./record.ts");
    try {
      const { lines, failed } = await importSources(sources, (args) =>
        callRecord(server, token, "import", args),
      );
      for (const line of lines) console.log(line);
      if (failed) process.exitCode = 1;
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  if (command === "questions") {
    if (!config.server || !token) fail("kipi questions needs --server <url> once, and kipi login.");
    const [{ callRecord }, { QUESTIONS_QUERY, questionsReport }] = await Promise.all([
      import("./record.ts"),
      import("./questions.ts"),
    ]);
    try {
      const answer = await callRecord(config.server, token, "query", QUESTIONS_QUERY);
      if (values.json) return console.log(JSON.stringify(answer, null, 2));
      for (const line of questionsReport(answer, config.server, Date.now(), values.all ?? false))
        console.log(line);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  if (command === "ask") {
    const question = [sub, ...rest].filter((word) => word !== undefined).join(" ");
    if (question.trim() === "") fail('kipi ask "<question>"');
    if (!config.server || !token) fail("kipi ask needs kipi login first.");
    const [{ callRecord, Unreachable }, { askReport }] = await Promise.all([
      import("./record.ts"),
      import("./ask.ts"),
    ]);
    const args = { mode: "context", question };
    try {
      let from: "record" | "copy" = "record";
      const answer = await callRecord(config.server, token, "ask", args).catch(async (error: unknown) => {
        if (!(error instanceof Unreachable)) throw error;
        const { localCopy } = await import("./offline.ts");
        const copy = await localCopy({
          vault,
          deviceId: config.deviceId,
          token,
          keepSensitive: config.keepSensitive ?? false,
          files: config.files !== false,
        }).call("ask", args);
        if (!copy.ok) throw new Error(copy.error);
        from = "copy";
        return copy.value;
      });
      if (values.json) return console.log(JSON.stringify(answer, null, 2));
      for (const line of askReport(answer, from)) console.log(line);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  if (command === "tell") {
    const said = [sub, ...rest].filter((word) => word !== undefined).join(" ");
    const text = said !== "" || process.stdin.isTTY ? said : await Bun.stdin.text();
    if (text.trim() === "") fail('kipi tell "<text>", or pipe the text in.');
    if (!config.server || !token) fail("kipi tell needs kipi login first.");
    const [{ callRecord }, { tell }] = await Promise.all([import("./record.ts"), import("./tell.ts")]);
    const { server } = config;
    try {
      console.log(
        await tell(text, { sensitive: values.sensitive ?? false }, (args) =>
          callRecord(server, token, "add", args),
        ),
      );
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  if (command === "photos") {
    if (!config.server || !token) fail("kipi photos needs --server <url> once, and kipi login.");
    const [{ callRecord }, { photosReport }] = await Promise.all([
      import("./record.ts"),
      import("./photos.ts"),
    ]);
    try {
      const answer = await callRecord(config.server, token, "photos", {});
      if (values.json) return console.log(JSON.stringify(answer, null, 2));
      for (const line of photosReport(answer, config.server)) console.log(line);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  if (command === "filing") {
    // Found here, in the person's shell: the login service that runs the daemon has only the system's PATH.
    const claude = config.filing?.claude ?? Bun.which("claude");
    const missing =
      "Filing runs Claude Code on your own subscription: install it (claude on your PATH) first.";
    if (sub === "on") {
      const found = Bun.which("claude");
      if (!found) fail(missing);
      saveConfig(dir, { ...config, filing: { claude: found } });
      return console.log(
        `Filing is on with ${found}: new inbox items start a headless run. Restart the daemon to start it.`,
      );
    }
    if (sub === "off") {
      const { filing: _off, ...kept } = config;
      saveConfig(dir, kept);
      return console.log("Filing is off: inbox items wait for your Claude. Restart the daemon to stop it.");
    }
    if (sub === "now") {
      if (!config.server || !token) fail("kipi filing now needs kipi login first.");
      if (!claude) fail(missing);
      if (!(await fileNow(claude))) process.exitCode = 1;
      return;
    }
    if (sub !== undefined) fail(USAGE);
    return console.log(
      config.filing
        ? `Filing is on with ${config.filing.claude}.`
        : "Filing is off: kipi filing on turns it on.",
    );
  }
  if (command === "diary") {
    const { lately, reposIn, sendWork, setDiary, shown, workIn } = await import("./diary.ts");
    const repos = (rest.length > 0 ? rest : ["."]).flatMap((path) => {
      const found = reposIn(resolve(path));
      // Inside a repo, the folder names it; git finds its root.
      return found.length > 0 ? found : [resolve(path)];
    });
    if (sub === "show") {
      let any = false;
      for (const repo of repos) {
        const work = await workIn(repo);
        if (!work) continue;
        any = true;
        console.log(`${shown(work).join("\n")}\n`);
      }
      return console.log(
        any
          ? "Nothing has left this computer. kipi diary on sends this, and keeps it current."
          : "No commits of yours here. The diary counts the ones under the email git uses (git config user.email).",
      );
    }
    if (sub === "hook") {
      // Claude Code's SessionEnd hook. It must not hold the session up or fail it, so the work goes on alone.
      if (!config.diary?.on || !config.server || !token) return;
      const said: unknown = JSON.parse(await Bun.stdin.text());
      if (typeof said !== "object" || said === null || !("cwd" in said) || typeof said.cwd !== "string")
        return;
      const { cwd } = said;
      const [bin = process.execPath, ...args] = self();
      spawn(bin, [...args, "diary", "log", cwd], { detached: true, stdio: "ignore" }).unref();
      return;
    }
    const { diary } = config;
    if (sub === undefined)
      return console.log(
        !diary?.on
          ? "The work diary is off. kipi diary show <folder> prints what it would log, and kipi diary on <folder> turns it on."
          : diary.sent
            ? "The work diary is on: what you build in a repo is logged when an agent's session in it ends, and with kipi diary log."
            : `The work diary waits for you: accept its setting under Proposals at ${config.server ?? "your Kipi site"}. Your projects go then.`,
      );
    if (!["on", "off", "log", "skip"].includes(sub)) fail(USAGE);
    if (!config.server || !token) fail("kipi diary needs kipi login first.");
    const server = config.server;
    const { callRecord } = await import("./record.ts");
    const call = (name: string, args: unknown) => callRecord(server, token, name, args);
    // Read again for each change: a session's hook and the person's own command can run at once.
    const kept = (): Diary => ({ on: false, folders: [], skip: [], sent: false, ...loadConfig(dir).diary });
    const change = (part: Partial<Diary>) => {
      const next = { ...kept(), ...part };
      saveConfig(dir, { ...loadConfig(dir), diary: next });
      return next;
    };
    /** The whole history the first time the record takes it, and only what is recent after that. */
    const send = async (these: ReadonlyArray<string>) => {
      const { sent, folders } = kept();
      const { logged, lines, asked, off } = await sendWork(
        sent ? these : folders.flatMap((folder) => reposIn(folder)),
        call,
        { stopped: () => !kept().on, skip: () => kept().skip, ...(sent && { since: lately(new Date()) }) },
      );
      for (const line of lines) console.log(line);
      if (off)
        return console.log(
          `Nothing went yet: accept the "Work diary" setting under Proposals at ${server}. Your projects go by themselves after that.`,
        );
      if (!sent && asked > 0 && kept().on) change({ sent: true });
      console.log(`Logged ${logged} ${logged === 1 ? "project" : "projects"}.`);
    };
    try {
      if (sub === "skip") {
        const work = await workIn(repos[0] ?? ".");
        if (!work) fail("This folder isn't a repo with commits of yours.");
        const name = work.repo ?? work.project;
        change({ skip: [...new Set([...kept().skip, name])] });
        await setDiary(call, { skip: name });
        return console.log(
          `${work.project} is left out from now on. Delete its log on the site to remove what is there.`,
        );
      }
      if (sub === "log") {
        if (!diary?.on) fail("The work diary is off: kipi diary on <folder> first.");
        return await send(repos);
      }
      if (sub === "off") {
        change({ on: false, folders: [], sent: false });
        const status = await setDiary(call, { on: false });
        return console.log(
          `This laptop sends nothing more. ${status === "applied" ? "" : `Accept the change under Proposals at ${server}, so agents stop adding lines too. `}The logs stay: delete the ones you don't want on the site.`,
        );
      }
      const folders = [
        ...new Set([...kept().folders, ...(rest.length > 0 ? rest : ["."]).map((path) => resolve(path))]),
      ];
      change({ on: true, folders, sent: false });
      await setDiary(call, { on: true });
      return await send([]);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }
  if (command === "add") {
    const paths = [sub, ...rest].filter((path) => path !== undefined);
    if (paths.length === 0) fail("kipi add <file>...");
    if (!config.server || !token) fail("kipi add needs kipi login first.");
    const [{ addFiles }, { fileCloud }] = await Promise.all([import("./add.ts"), import("./file-cloud.ts")]);
    const { lines, ok } = await addFiles(paths, fileCloud(config.server, token, false), {
      vault,
      server: config.server,
    });
    for (const line of lines) console.log(line);
    if (!ok) process.exitCode = 1;
    return;
  }
  if (command === "files") {
    const { request } = await import("./commands.ts");
    const running = (what: "files" | "fetch") => vault !== undefined && request(dir, vault, what);
    if (sub === "on") {
      const { files: _on, ...kept } = config;
      saveConfig(dir, kept);
      running("files");
      return console.log(
        "File sync is on: files your record lets this laptop keep come to the folder, and files you save in it are uploaded. `kipi doctor` shows what waits and why.",
      );
    }
    if (sub === "off") {
      saveConfig(dir, { ...config, files: false });
      if (vault !== undefined) {
        // Closed first: if the texts can't go now, turning files on again must not bring them back before a sync.
        const { closeOffline, forgetDocuments } = await import("./commands.ts");
        closeOffline(vault);
        if (!running("files")) forgetDocuments(dir, vault);
      }
      return console.log(
        "File sync is off: nothing is downloaded or uploaded, and offline search no longer reads documents. Files already here stay, except one your record stops letting this laptop keep.",
      );
    }
    if (sub === "fetch") {
      if (config.files === false) fail("File sync is off: `kipi files on` first.");
      if (!running("fetch"))
        fail("The daemon isn't running: start it with `kipi daemon run`, then `kipi files fetch`.");
      return console.log(
        "Downloading the files you deleted or changed here, where this laptop may keep them.",
      );
    }
    if (sub !== undefined) fail(USAGE);
    return console.log(
      config.files === false
        ? "File sync is off: `kipi files on` turns it on."
        : "File sync is on: `kipi doctor` shows what waits and why.",
    );
  }
  if (command === "sensitive") {
    const [{ request }, { KEEPS_SENSITIVE }, { removeMap }] = await Promise.all([
      import("./commands.ts"),
      import("./guards.ts"),
      import("./folder-guide.ts"),
    ]);
    const { keepSensitive: _was, ...kept } = config;
    const place = vault ?? "your Kipi folder";
    if (sub === "on") {
      if (!process.stdin.isTTY)
        fail(
          "Run `kipi sensitive on` yourself in a terminal. It asks you to confirm, so nothing else can turn it on.",
        );
      console.log(KEEPS_SENSITIVE(place));
      if (prompt('Type "yes" to keep them on this laptop:')?.trim().toLowerCase() !== "yes")
        return console.log("Nothing changed: sensitive notes stay in the cloud.");
      saveConfig(dir, { ...kept, keepSensitive: true });
      const running = vault !== undefined && request(dir, vault, "restart");
      return console.log(
        `This laptop keeps sensitive notes now. They come ${running ? "at the next sync" : "when the daemon next starts"}, if this laptop has sensitive access: check it under Account on the site. \`kipi sensitive off\` removes them.`,
      );
    }
    if (sub === "off") {
      if (vault !== undefined) removeMap(vault);
      saveConfig(dir, kept);
      const running = vault !== undefined && request(dir, vault, "restart");
      if (vault !== undefined && !running) {
        const { forgetDocuments } = await import("./commands.ts");
        forgetDocuments(dir, vault, (file) => file.class === "sensitive");
      }
      return console.log(
        running
          ? `Sensitive notes and their files are leaving ${place}. They stay in your record.`
          : `This laptop no longer keeps sensitive notes, but the daemon isn't running. The ones already in ${place} leave when it next starts: \`kipi daemon run\`.`,
      );
    }
    if (sub !== undefined) fail(USAGE);
    return console.log(
      config.keepSensitive
        ? "This laptop keeps sensitive notes as plain files. `kipi sensitive off` removes them."
        : "Sensitive notes stay in the cloud. `kipi sensitive on` keeps them on this laptop too.",
    );
  }
  if (command === "search") {
    const { MODEL_FILES, modelDir } = await import("./model.ts");
    const mb = Math.round(MODEL_FILES.reduce((total, file) => total + file.size, 0) / 1e6);
    const choice = values["offline-model"];
    if (sub !== undefined || (choice !== undefined && choice !== "on" && choice !== "off")) fail(USAGE);
    if (choice === "off") {
      saveConfig(dir, { ...config, offlineModel: false });
      rmSync(modelDir(dir), { recursive: true, force: true });
      return console.log(
        "The offline search model is off and deleted. Search is keyword-only. Restart the daemon to clear the stored vectors. `kipi search --offline-model on` brings it back.",
      );
    }
    if (choice === "on") {
      const { offlineModel: _on, ...kept } = config;
      saveConfig(dir, kept);
      return console.log(
        `Offline search will find notes by meaning too. Restart the daemon: it downloads the model (EmbeddingGemma 300M, ${mb} MB) once and embeds your notes in the background.`,
      );
    }
    return console.log(
      config.offlineModel === false
        ? "Offline search is keyword-only: `kipi search --offline-model on` adds meaning."
        : `Offline search finds notes by meaning with a model of this computer's own (EmbeddingGemma 300M, ${mb} MB); \`kipi doctor\` shows how far it got. \`kipi search --offline-model off\` turns it off.`,
    );
  }
  if (command === "hook") {
    // Claude Code's PreToolUse hook: exit code 2 refuses the call, and the agent reads stderr. No vault, no rules.
    const { refusal, ToolCall } = await import("./hook.ts");
    const why =
      vault &&
      refusal(ToolCall.assert(JSON.parse(await Bun.stdin.text())), vault, {
        keepSensitive: config.keepSensitive ?? false,
      });
    if (why) {
      console.error(why);
      process.exit(2);
    }
    return;
  }
  if (!vault) fail(`No vault yet: start with \`kipi daemon run --vault <dir> --server <url>\`.\n\n${USAGE}`);
  const { doctor, request, restore } = await import("./commands.ts");
  if (command === "resume") {
    if (!request(dir, vault, values.undo ? "undo" : "resume"))
      fail("The daemon isn't running: start it with `kipi daemon run`, then `kipi resume`.");
    console.log(
      values.undo
        ? "Putting the record's versions back. Files waiting to upload stay on this laptop only."
        : "Syncing what was paused.",
    );
    return;
  }
  if (command === "repair") {
    if (request(dir, vault, "repair"))
      return console.log("Repairing: the daemon compares every file with the record.");
    return main(["daemon", "run", "--repair"]);
  }
  if (command === "restore") {
    if (!sub) fail("kipi restore <file> [<version>]");
    const pick = rest[0] === undefined ? undefined : Number(rest[0]);
    try {
      for (const line of restore(vault, sub, Date.now(), pick)) console.log(line);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  if (command === "doctor") {
    const checks = await doctor(dir, vault, unit().path);
    if (config.server && token) {
      const { recordSearch } = await import("./search-health.ts");
      checks.push(await recordSearch(config.server, token));
    }
    for (const check of checks) console.log(`${check.ok ? "ok  " : "fix "} ${check.text}`);
    if (checks.some((check) => !check.ok)) process.exitCode = 1;
    return;
  }
  fail(USAGE);
}

await main(Bun.argv.slice(2));
