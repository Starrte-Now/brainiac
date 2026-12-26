# Install Kipi

Kipi works in the browser with nothing installed. Install the `kipi` CLI when you want a laptop copy, a local MCP server, or to import files from your laptop.

## Start on the web only

1. Press **Start your record** on [keepkipi.com](https://keepkipi.com), and continue with Google or your email. On a browser you have signed in on before, your passkey comes first.
2. Open **Settings → AI access** and connect your agent ([Connect an agent](./connect-an-agent.md)).
3. Tell your agent about a role or a project, or upload your CV on the site and let an agent with sensitive access file it from **Unorganized**. Your agent proposes notes, and you accept or reject them in **Needs you**. A LinkedIn export imports from a laptop ([Import your record](./import.md)).

A record with nothing in it yet offers **Add files** and **Type one in**. Once something is kept, **Home** offers to connect Claude, until an agent has read your record or you press **Later**.

## Command line

The `kipi` command runs on macOS, Linux, and Windows. Kipi has no installer yet, so build it from source. You need Node.js 26 and `vp`.

```sh
git clone https://github.com/arkieforge/brainiac
cd brainiac && vp i
cd apps/cli && vp run build
# The binary is apps/cli/dist/kipi. Put it on your PATH:
cp dist/kipi ~/.local/bin/
```

Then sign in this laptop:

```sh
kipi login --server https://<domain>
```

Your browser opens a **Connect a laptop** page that names this computer. Choose which notes the laptop may sync, then press **Connect**. The laptop starts without sensitive notes.

| Task                                  | Command                                    |
| ------------------------------------- | ------------------------------------------ |
| Sign in this laptop                   | `kipi login --server https://<domain>`     |
| Preview what files would import       | `kipi scan ~/CV.pdf ~/linkedin-export.zip` |
| Import what the last scan read        | `kipi import`                              |
| Keep a local copy in sync             | `kipi daemon install --vault ~/kipi`       |
| Run the MCP server for a local client | `kipi mcp serve`                           |
| See what keeps the copy from syncing  | `kipi doctor`                              |
| Sign out and end this laptop's access | `kipi logout`                              |

- **Scripts and CI**: Set `KIPI_TOKEN` to a laptop token instead of running `kipi login`. It is used while set and never saved.
- **One server per laptop**: While the laptop is signed in, other commands refuse a different `--server`. Run `kipi logout` first, or `kipi login --server <url>` to switch.
- **Settings**: The CLI keeps its sign-in and settings outside your vault, in `~/Library/Application Support/kipi` (macOS), `~/.config/kipi` (Linux), or `%APPDATA%\kipi` (Windows).

See the [CLI reference](./cli.md) for every command.

## Claude Code plugin

The plugin teaches Claude Code how to use your record and keeps it off the vault files.

```text
/plugin marketplace add arkieforge/brainiac
/plugin install kipi@kipi
```

- **What it adds**: The Kipi skill, and a hook that blocks Claude Code's file edits and shell commands on your vault folder and its reads of the folders that hold sensitive notes, documents, and the inbox. The hook points Claude Code to Kipi's tools instead.
- **What it doesn't do**: Install the CLI or connect MCP. Do those first, with `kipi login` and then the remote URL or `kipi mcp serve` ([Connect an agent](./connect-an-agent.md)).
- **The hook is advisory**: It needs `kipi` on your `PATH`. Other programs, and an agent with an unrestricted shell, can still change the folder. Those edits sync without the 3-day hold, and the approval list still applies ([Privacy and approvals](./privacy.md)).

## Next steps

- [User guide index](./README.md): how Kipi works.
- [Connect an agent](./connect-an-agent.md): give your Claude access to your record.
- [Import your record](./import.md): bring in a LinkedIn export, an OKF vault, or a CV.
- [Local copy and offline use](./local-copy.md): keep your record in a folder on your laptop.
