# Local copy and offline use

Keep your record in a folder on your laptop, edit it in any editor or Obsidian, and read it offline. A local copy is optional: the cloud is the full product, and tool names, answers, and rules are the same in both.

## Keep a local copy

Sign in once with `kipi login` ([Install Kipi](./install.md#command-line)), then install the daemon:

```sh
kipi daemon install --vault ~/kipi
```

The daemon now starts when you log in (launchd on macOS, a systemd user unit on Linux, Task Scheduler on Windows) and keeps the folder in sync both ways. Run `kipi daemon run` instead to sync in the foreground.

- **What's on disk**: Your normal notes as plain markdown files, in an Obsidian-compatible folder, and the [files](#files) this laptop may keep.
- **Sensitive notes**: They stay in the cloud and load when needed, unless you [keep them on this laptop](#keep-sensitive-notes-on-this-laptop). Secrets are never written to disk.
- **Guides for agents**: Kipi keeps `AGENTS.md`, `CLAUDE.md`, `INDEX.md`, and `CONTEXT.md` at the top of the folder, and a `CONTEXT.md` in each folder that holds notes. They follow the [Interpretable Context Methodology](https://github.com/RinDig/Interpretable-Context-Methodology), so an agent reads one short file for the job in front of it instead of your whole record. The top one says which folder a job is in. A folder's own says what to read, the steps, and what to leave behind, for your own folders too. They never sync, and Kipi rewrites them as your notes and types change. To use one of these names yourself, save your own file there or delete the first line of Kipi's. Kipi then leaves it alone and syncs it as a note.
- **Edits you save**: Sync to the record and to your other devices. A save the daemon has seen is never overwritten.
- **Edits from the site**: Reach the folder live while the daemon runs, or as soon as it starts or the laptop wakes.
- **Stop syncing**: `kipi daemon uninstall` stops the daemon and removes its service. The folder, the CLI's settings and sign-in, and offline reads of the last synced copy stay until you delete them.

## Files

Files sync both ways, beside your notes.

**From your record to the laptop**

- A file comes to the folder once Kipi's checks find nothing in it and you confirm its kind. It sits beside its note and moves when you move the note.
- A file that clears is sensitive, so it comes only to a laptop that [keeps sensitive notes](#keep-sensitive-notes-on-this-laptop).
- Passports, IDs, visas, bank statements, and anything you haven't confirmed never come to the laptop. Open them on the site.
- When a file stops being allowed, Kipi removes its copy at the next sync. That happens when you mark it as a passport, delete its note, or take the laptop's access away.
- A laptop keeps up to 2 GB of files from your record, newest first.

**From the laptop to your record**

- Save a PDF, photo, or document in the folder, and Kipi uploads it. It appears in **Unorganized** and waits for you to confirm its kind, like any upload. The same 25 MB limit and plan storage apply.
- From any other folder, `kipi add <file>` does the same without moving the file. Your agent can run it too, when work in a project leaves a document worth keeping.
- Your agents can read these without waiting for you if you [let them](./privacy.md#files-and-scans).
- Your original stays where you saved it. Kipi never moves or deletes it, even if it turns out to be a passport.
- **You edit a file**: The new version uploads as a new file. The old one stays in your record until you delete its note.
- **You delete a file**: Only this laptop's copy goes. To delete it from your record, delete its note. `kipi files fetch` downloads deleted files again.
- **Files already in the folder**: Kipi asks before it uploads files that were there before file sync started, or many new ones at once. `kipi resume` uploads them. `kipi resume --undo` leaves them on this laptop only.
- **What's skipped**: Hidden and temporary files, empty files, files over 25 MB, and links to other places. A file still being written waits until it's done. `kipi doctor` lists what waits, what's skipped and why, and what failed.
- A laptop limited to selected notes can't upload. Use the site.

Run `kipi files off` to sync notes only, and `kipi files on` to turn files back on. With files off, those already here stay, but offline search doesn't read them.

## Keep sensitive notes on this laptop

This is off unless you turn it on. Sensitive notes hold grades, test scores, health, money and people. On the laptop they are plain files, and any app or person that can open the folder can read them.

1. Under **Account** on the site, let this laptop see sensitive notes. That needs your passkey.
2. Run `kipi sensitive on` in a terminal, read the warning and type `yes`.

The notes and the files beside them come at the next sync. Passports, IDs, visas and bank statements never do. `kipi sensitive off` takes the copies off this laptop again and leaves your record as it is. A file you saved in the folder yourself stays.

## Let your own scripts read it

The folder is plain markdown with YAML front matter, so a script can read your record with no key and no network: a website generator, a CV builder, a job tracker. Point it at the folder.

- **What a note looks like**: Its path and every field you or an agent gave it, `public: true` and your own fields included, plus Kipi's `id`. Kipi adds `synced` for what a connector saw and `verified` for what you checked.
- **Publishing from it**: Take only notes you marked yourself, such as `public: true`, and only the fields you name. A whole-folder copy would publish everything on this laptop.
- **Grades**: Education notes and scores are in the folder only if this laptop [keeps sensitive notes](#keep-sensitive-notes-on-this-laptop).
- **Writing back**: A markdown file with a `type` that a script saves in the folder becomes a note, like one you save yourself.
- **One answer instead of files**: `kipi mcp serve` answers questions and queries from the same folder.

## Cloud and local copy

| Feature                      | Cloud (nothing on disk)                                     | Local copy                                                                           |
| ---------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Capture text, files, links   | Site upload, your agent's `add`, `kipi tell`, `kipi import` | Same                                                                                 |
| Filing your inbox            | Your agent ("file my inbox")                                | Same, or [background filing](#background-filing) on your subscription                |
| Files                        | Upload and open on the site                                 | Also sync with the folder, except [vault documents](#files)                          |
| Editing                      | Site editor, live                                           | Any editor or Obsidian, live                                                         |
| Search and answers           | Keyword and meaning search                                  | Same search over the notes this laptop holds; offline, see [below](#offline-answers) |
| Agents                       | Remote MCP at `https://<domain>/mcp`                        | `kipi mcp serve` (stdio)                                                             |
| Review, questions, approvals | Site and phone                                              | Same. `kipi questions` lists open questions                                          |
| Applications, CVs, packets   | Built in the cloud. PDFs and packets download from the site | Same, online only                                                                    |
| Secrets                      | Cloud vault                                                 | Same vault, never written to disk                                                    |
| Offline                      | No                                                          | Yes                                                                                  |

## Offline answers

When your record can't be reached, `kipi mcp serve` answers from the local copy.

- Questions, lookups, notes, and search work. Each answer says it is offline and when the copy last synced ("local copy, synced 3 h ago").
- An answer from the copy says so with the date, since your record may have changed. Check it again online before you send it anywhere.
- Every write is refused and nothing is queued. Related notes, drafts, and photos are refused too. Proposals and revision history stay in the cloud.
- **Documents**: While file sync is on, search and answers read the text of the [files](#files) your record has put on this laptop, and name the page. A new document is found by its words at once, and by meaning after the daemon has worked through its pages, about 2 seconds each. Any other document needs your record online, and so do scans nobody could read.
- An edit you saved on the laptop while offline shows in answers once it syncs.
- **Meaning search offline**: The daemon downloads a small search model (about 220 MB) once and indexes your notes on the laptop. Until it finishes, offline search is keyword-only and says so. `kipi doctor` shows its progress.
- **Keyword only**: `kipi search --offline-model off` deletes the model. `kipi search --offline-model on` brings it back. Restart the daemon after either.

## Background filing

The daemon can file new inbox items without you in a chat, using Claude Code on your own subscription.

```sh
kipi filing on    # needs claude on your PATH; restart the daemon after
kipi filing now   # one filing run right now
kipi filing off
```

- Each run can reach only Kipi's tools: no shell, no files, and no other connectors.
- It handles normal items only. Sensitive and unclassified items wait for a session you're in.
- Every change it makes to your notes waits for you as a proposal, whatever the laptop's level. Questions it asks appear at once. Changes to numbers, dates, or verified facts cite the source page.
- It needs a laptop connection with record-wide access. A laptop limited to selected notes can't take inbox items.
- At most 3 of its questions wait at once, shown as untrusted text without links.
- **Account** marks its calls as background filing, in the list that opens from when the laptop was last used.

## When sync stops to ask

- **Many changes at once**: If more than 50 notes would change from disk at once, or at least 5 that are more than 10% of the record (a bad git checkout, a runaway script), the daemon pauses. `kipi resume` syncs them. `kipi resume --undo` writes the record's versions back over changed files. New files from the same change still sync, and a file whose earlier edit the record refused isn't put back until you resolve that edit.
- **Many files at once**: The same limits apply to files waiting to upload. Notes keep syncing. See [Files](#files).
- **Deleted folder**: Deleting the whole folder also pauses. Nothing is deleted in the record, and `kipi repair` writes the folder back, unsynced changes included.
- **Not synced**: A saved edit that conflicts, needs your passkey (such as a verified field edited in Obsidian), or has broken front matter stays in the file, marked "not synced" with the reason. Everything else keeps syncing. Resolve it on the site or fix the file.
- **Overwritten by mistake**: Versions a sync write replaced are kept for **7 days**. `kipi restore <file>` lists them, and `kipi restore <file> 1` puts the newest back.
- **Unsaved editor text**: Kipi can't see it. Obsidian reloads changed files, and other editors may warn. An editor that saves an old buffer over a newer edit still leaves both in the record's history.
- **Other sync tools**: `kipi doctor` warns about iCloud, Dropbox, Google Drive, and Obsidian Sync folders. Don't keep the vault in one.
- **Some filesystems**: Where a file can't be swapped safely in one step, the daemon never replaces files, and `kipi doctor` says why.

## Troubleshooting

Run `kipi doctor`. It lists everything that keeps the folder from syncing and what to do.

- **"The daemon isn't running"**: `kipi daemon install` keeps it running, or start it with `kipi daemon run`.
- **"This folder isn't a vault yet"**: `kipi daemon run --vault <dir>` sets it up.
- **Search or files look wrong**: `kipi repair` compares every file with the record and rebuilds the local index. Nothing is overwritten. Differences become unsynced changes or conflicts for you to settle.
