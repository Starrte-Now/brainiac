# CLI reference (`kipi`)

The `kipi` command signs a laptop in, keeps a local copy in sync, serves MCP to local agents, and imports files. Run `kipi` with no arguments to print every command.

See [Install Kipi](./install.md#command-line) to build and install it.

## Signing in

| Command                       | Description                                                                                                          |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `kipi login [--server <url>]` | Connect this laptop in the browser. `--server` is needed once; it is saved with the laptop's token.                  |
| `kipi logout`                 | End this laptop's connection and delete its token. If the server can't be reached, the token stays so you can retry. |

Set `KIPI_TOKEN` to use a token without saving it, for CI and scripts. While a token is saved, other commands refuse a different `--server`.

## Local copy

| Command                                                       | Description                                                                                                                                   |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `kipi daemon install [--vault <dir>] [--server <url>]`        | Install the login service, so the daemon syncs the folder whenever you are logged in.                                                         |
| `kipi daemon run [--vault <dir>] [--server <url>] [--repair]` | Sync in the foreground. `--repair` compares every file with the record first.                                                                 |
| `kipi daemon uninstall`                                       | Stop the daemon and remove its login service. The folder and your sign-in stay.                                                               |
| `kipi resume [--undo]`                                        | Sync what the daemon paused. With `--undo`, write the record's versions back over notes and leave waiting files on this laptop only.          |
| `kipi repair`                                                 | Compare every file with the record, rebuild the local index, and write back a deleted folder. Runs in the foreground if no daemon is running. |
| `kipi restore <file> [<version>]`                             | List the versions sync writes replaced in the last 7 days, or put one back (1 is the newest).                                                 |
| `kipi doctor`                                                 | List everything that keeps the folder from syncing, and how to fix it.                                                                        |
| `kipi files [on\|off\|fetch]`                                 | Show, turn on, or turn off file sync. `fetch` downloads files you deleted here that this laptop may keep.                                     |
| `kipi add <file>...`                                          | Add files from any folder on this computer. The originals stay where they are.                                                                |
| `kipi sensitive [on\|off]`                                    | Show whether this laptop keeps sensitive notes and their files, or change it. Off unless you turn it on, in a terminal, after a warning.      |
| `kipi search [--offline-model on\|off]`                       | Show or change offline meaning search. `off` deletes the model and keeps offline search keyword-only.                                         |

`--vault` and `--server` are remembered, so you pass them once. See [Local copy and offline use](./local-copy.md).

## Agents

| Command                                          | Description                                                                                                                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kipi mcp serve [--server <url>] [--background]` | The stdio MCP server for a local client. Online it uses your record's tools; offline it answers reads from the local copy. `--background` narrows it to proposals with no sensitive notes, as background filing uses it. |
| `kipi filing [on\|off\|now]`                     | Show, turn on, or turn off background filing, or run it once now. Needs Claude Code (`claude`) on your `PATH`.                                                                                                           |
| `kipi hook`                                      | The Claude Code hook the plugin installs. It refuses file edits and shell commands on the vault, and reads of its private folders.                                                                                       |

See [Connect an agent](./connect-an-agent.md#local-stdio-server) and [Background filing](./local-copy.md#background-filing).

## Ask and tell

| Command                            | Description                                                                                                                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kipi ask "<question>" [--json]`   | Print what your record says about it, best match first, in the record's own words. `*` marks a value you haven't checked. Offline, it answers from the local copy. |
| `kipi tell "<text>" [--sensitive]` | Put a line in your inbox for your Claude to file. Text can be piped in. Use `--sensitive` for grades, scores, IDs, health or money. Online only.                   |

`kipi ask` runs no model, so it shows the notes that hold the answer and doesn't write one. This computer's connection decides which notes it can see. Quote the text, so your shell leaves its `?` and `'` alone.

## Import and inbox

| Command                                                | Description                                                                                                                                           |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kipi scan <file or folder>...`                        | Preview what a LinkedIn export, an OKF vault, or a CV becomes. Nothing leaves the laptop.                                                             |
| `kipi import [<file or folder>...] [--vault <folder>]` | Send the files the last scan named, read again, or the files given. Notes arrive as proposals.                                                        |
| `kipi diary [on\|off\|show\|log\|skip] [<folder>...]`  | The [work diary](./diary.md#work-diary): `show` prints what a folder's repos would log, `on` sends it and keeps it current, `skip` leaves a repo out. |
| `kipi questions [--all] [--json]`                      | List your open questions due now, or all of them with `--all`, with a link to answer them. Online only.                                               |
| `kipi photos [--json]`                                 | List photos and scans waiting to be filed, and which ones your Claude may see. Online only.                                                           |

See [Import your record](./import.md) and [Questions](./questions.md).
