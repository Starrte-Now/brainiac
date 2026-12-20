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
| `kipi resume [--undo]`                                        | Sync changes the daemon paused, or with `--undo`, write the record's versions back over them.                                                 |
| `kipi repair`                                                 | Compare every file with the record, rebuild the local index, and write back a deleted folder. Runs in the foreground if no daemon is running. |
| `kipi restore <file> [<version>]`                             | List the versions sync writes replaced in the last 7 days, or put one back (1 is the newest).                                                 |
| `kipi doctor`                                                 | List everything that keeps the folder from syncing, and how to fix it.                                                                        |
| `kipi search [--offline-model on\|off]`                       | Show or change offline meaning search. `off` deletes the model and keeps offline search keyword-only.                                         |

`--vault` and `--server` are remembered, so you pass them once. See [Local copy and offline use](./local-copy.md).

## Agents

| Command                                          | Description                                                                                                                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kipi mcp serve [--server <url>] [--background]` | The stdio MCP server for a local client. Online it uses your record's tools; offline it answers reads from the local copy. `--background` narrows it to proposals with no sensitive notes, as background filing uses it. |
| `kipi filing [on\|off\|now]`                     | Show, turn on, or turn off background filing, or run it once now. Needs Claude Code (`claude`) on your `PATH`.                                                                                                           |
| `kipi hook`                                      | The Claude Code hook the plugin installs. It refuses file edits and shell commands on the vault, and reads of its private folders.                                                                                       |

See [Connect an agent](./connect-an-agent.md#local-stdio-server) and [Background filing](./local-copy.md#background-filing).

## Import and inbox

| Command                                                | Description                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `kipi scan <file or folder>...`                        | Preview what a LinkedIn export, an OKF vault, or a CV becomes. Nothing leaves the laptop.               |
| `kipi import [<file or folder>...] [--vault <folder>]` | Send the files the last scan named, read again, or the files given. Notes arrive as proposals.          |
| `kipi questions [--all] [--json]`                      | List your open questions due now, or all of them with `--all`, with a link to answer them. Online only. |
| `kipi photos [--json]`                                 | List photos and scans waiting to be filed, and which ones your Claude may see. Online only.             |

See [Import your record](./import.md) and [Questions](./questions.md).

## Backups

| Command                                                                      | Description                                                                                                 |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `kipi export verify <export.zip.age> --identity <key file>`                  | Check a downloaded backup with its key: every file inside against its manifest. Offline, no sign-in needed. |
| `kipi export open <export.zip.age> --identity <key file> --out <new folder>` | Check a backup and unpack it into a new folder: notes as Markdown, your files, and the rest as JSON Lines.  |

See [Backup and export](./backup.md).
