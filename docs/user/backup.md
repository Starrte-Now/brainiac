# Backup and export

A backup is an encrypted copy of your whole record that you download and keep: every note as Markdown, every kept
revision, every file you uploaded as you uploaded it, and the rest of your record (types, questions, proposals,
checks, approvals) as plain data. You can open it years from now with free tools, without Kipi and without your
account.

A [local copy](./local-copy.md) is not a backup. It follows your edits and deletions, holds only notes, and leaves
out sensitive notes unless you keep them. Make a backup before you leave a device or a service, and now and then.

## Make one

1. Open **Backup** from the command palette (`Ctrl K` or `⌘ K`).
2. Read what the export will hold. It counts your notes, revisions, files and secrets, and lists what it leaves out.
3. Choose the key that opens it:
   - **Make a new key file.** Your browser makes a key and saves `kipi-export-key.txt`. The key never leaves your
     browser, so Kipi can't open your export, and can't recover the key for you. Keep the file somewhere other
     than this account, like a password manager or a USB stick, and tick the box once you have.
   - **Use my own age public key** (`age1…`), if you already use [age](https://age-encryption.org).
4. Press **Approve with your passkey**. The export is a snapshot of your record at that moment. Edits after it
   aren't in this export.
5. Wait while it builds. You can leave the page. **Cancel** stops it.
6. Press **Download with your passkey**. The file is `kipi-export-<date>.zip.age`. It can be downloaded for 24
   hours, then it is deleted. **Delete it now** removes it sooner.

Making a new export replaces the one waiting to be downloaded. The page shows the date of your last backup.

## Check it

Before you rely on a backup, check it on the computer you keep it on:

```sh
kipi export verify kipi-export-2026-12-20.zip.age --identity kipi-export-key.txt
```

It opens the export with your key and checks every file inside against the list of sizes and fingerprints the
export carries. It prints `OK` or tells you what is wrong. It needs no network and no sign-in. A download that
stopped early, a damaged file or the wrong key fails, so a partial copy never looks whole. The check also prints the
file's SHA-256, which the Backup page shows too.

## Open it

With Kipi's command line:

```sh
kipi export open kipi-export-2026-12-20.zip.age --identity kipi-export-key.txt --out my-record
```

On a Mac or Windows disk, which doesn't tell capitals apart, two notes whose names differ only in capitals can't
both be opened, so `kipi export open` stops and says which; folders that differ only in capitals are merged into one.
`record/notes.jsonl` keeps every note's exact path either way.

Without Kipi, with [age](https://age-encryption.org) (or `rage`) and any unzip:

```sh
age -d -i kipi-export-key.txt -o my-record.zip kipi-export-2026-12-20.zip.age
unzip my-record.zip -d my-record
```

Then start with `README.txt`. Inside:

- `notes/`: every note as Markdown, at its own path.
- `files/`: every file you uploaded, named by its id and its name.
- `record/`: the rest of your record, one row per line (JSON Lines), including every revision of every note.
- `manifest.json`: the snapshot's date, and the size and SHA-256 of every other file.

## What a backup leaves out

- **Secret values.** Your vault never hands a saved value back, not even to you. The export lists each secret's
  name, domain and fill policy, so you know what to enter again.
- **Connections and sign-ins.** Agents, laptops, tokens and passkeys don't move to another account. Each one
  connects again.
- **The search index.** It is rebuilt from your notes and files.

## Keep it safe

- **The export holds everything**, sensitive notes and protected originals like passport scans included. Keep it
  as you would the documents themselves.
- **Lose the key and the export can't be opened** by anyone, Kipi included. Keep the key file apart from the
  export, and keep both somewhere you control.
- Kipi deletes the export from its servers 24 hours after it is ready, or as soon as you cancel or replace it.
