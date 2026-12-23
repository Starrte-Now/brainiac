# Sync engine

Every tab, phone, laptop daemon and agent talks to the person's record over one protocol, defined in
[`protocol.ts`](../../packages/core/src/protocol.ts). The browser and the CLI share one client
([`packages/sync`](../../packages/sync/src/client.ts)), and the record's side is
[`sync.ts`](../../packages/base/src/sync.ts). The record is the only source of order. A client keeps the person's
intent until the record has answered it, and no merge drops a change without telling anyone.

## Each client keeps its layers on disk

The browser stores these layers in IndexedDB, the CLI in `.kipi/state.db`.

- **Remote.** The last version of each note the record acknowledged (rev and text).
- **Pending.** The person's changes the record hasn't acknowledged, in order. Each keeps its `clientSeq`, its base
  revision and the base text, so a three-way merge still works after the record's history has expired.
- **Blocked.** Saved local edits the record won't accept yet (conflict, needs approval, invalid), with the reason.
  The file keeps the edit, marked "not synced: <reason>" in the CLI, the site and `describe`.
- **Server-waiting.** A remote change not yet written to disk, on filesystems without an atomic swap. It isn't kept
  on disk. The daemon leaves the file as it is, and `kipi doctor` says why. Not built yet: a way to see and accept
  it.
- **Working.** What the person sees, remote plus pending. Pending edits made on an older version show over the
  newest one, merged as the record will merge them, with the local side kept where both changed the same thing.

Rules that hold across the layers:

- **The send never waits for the store.** Every change to a layer is written as soon as it is made. If a crash loses
  a write that the send outran, the record's counters are ahead of the stored ones, and the next `welcome` makes the
  client repair.
- **Sensitive notes are stored only on a device marked as the person's** with "keep sensitive notes" on. Elsewhere
  they stay in memory, and a restart fetches a snapshot. Fetching each one when it is opened would save that download,
  but then the client has to tell "not loaded" from "gone", and an open needs the network. Such a device stores only a blocked change and the plan
  hash needed to resume its approval. The plan's paths and values stay in memory or on the record.
- **One slot per tab.** In a browser each open tab is its own client, with its own IndexedDB slot held by a Web Lock.
  A closed tab's slot, pending edits included, goes to the next tab that opens. A tab that stays open doesn't take it
  over, so an edit left by a closed tab waits on the device until then. It is never lost.
- **The site sends sensitive edits over HTTP.** They post to `/api/notes/<id>` with their base revision, and the
  change comes back through the push. Pending text edits are stored whatever the note's class.
- **Deletes and restores name a revision.** A delete names the revision the person saw, also when an offline delete
  comes back to a moved note. A restore names the tombstone's revision, and the record puts back the text it has.
  Recently deleted loads on demand, with no cache.

## The protocol's rules

The message shapes live in [`protocol.ts`](../../packages/core/src/protocol.ts) and are checked on arrival. These
rules are what the shapes alone don't say.

- **The record computes each mutation's digest itself.** It never trusts a digest from the client.
- **A result names the `changeId` it answers.** `changeId` is random per change, so a copy that shares a `clientId`
  never takes another machine's result as its own. A mismatch makes it repair.
- **A client takes only the snapshot that answers its latest hello.** Each hello counts an `attempt`, and an older
  snapshot has been overtaken. The client takes that snapshot even when its seq is below the cursor, because the
  record may have been restored from a backup.
- **Notices name nothing.** `proposals` goes only to the person's sockets, and `manifest` to every socket
  except a selected connection's, which gets no manifest at all. `files` goes to the person's sockets, and to a laptop's
  only when the list of files that laptop may keep changed, so it never hints at any other file.
  None carries content: the site and the daemon read their lists again over HTTP, and a laptop's daemon says hello again
  for a new manifest. So no push hands one socket data another reader's grants would hide.
- **A connection's client gets its grants in `welcome`.** A laptop's daemon needs its level, scopes and the record's
  manifest to answer reads offline as that connection. The person's clients read everything and get none.

### Approvals

A `needsApproval` result carries the plan the person signs (each note's base revision, path, class and effect) and
its hash. The record keeps the plan, so the site's Approvals page lists it whichever device sent it.

- Once the person approves on the site or phone, the record sends `approved` to each socket whose reader may see
  that approval ([`base.ts`](../../apps/worker/src/base.ts), `approvalsFor`). It also sends it after every welcome
  until a change cites it, for a device that was off. `approved` carries only hashes and ids.
- A client holding a blocked edit with that plan resends it with the `approvalId`, under a new `clientSeq` and a new
  `changeId`. The record answers a `changeId` it has seen with the answer it gave.
- Two devices may hold blocked edits with the same exact plan. Both learn that it was signed while every affected
  note stays visible to them. Only one can consume the signature.

### Moves

A `move` is a note's file renamed or moved on disk, which the daemon sees as its id reappearing at another path.

- The record applies it to the note as it is now, since a move doesn't depend on the text. It goes through the
  mutation path's `move`, which rewrites every link to the note. An edit made with the move follows as a `put`.
- A refused move (the name is taken, or a note the sender can't see links to it) is blocked with its reason but
  holds no text. The file stays where the person put it, the record's changes still reach it there, and the next
  move that lands clears the block.

## Who a socket speaks for

[`devices.ts`](../../apps/worker/src/devices.ts) takes `/sync` WebSocket upgrades only. The record id never comes
from the URL.

- **Laptop.** Sends its CLI token in the `authorization` header, never the URL. Plain `ws:` is allowed only to
  loopback. The server routes it to the record whose id the token names (`brn_<record id>_<secret>`), and that
  record's `authenticate` decides. Another record's id with this secret gets a 401 and no socket.
- **Tab.** Sends the person's session cookie from this origin's own pages. Another origin, `usercontent.` included,
  gets a 403. The shared database's registry names the person's record, made on first use.
- **The actor header is the server's.** The server drops any actor header the client sent, then sets the one the
  record trusts (`human` or `connection:<id>`).
- **`kipi login` gets its token from the site.** The person confirms on `/cli/login`, and the page posts a new CLI
  connection's token to the CLI's listener on `127.0.0.1`, in a form body, with the `state` only that terminal
  knows. `kipi logout` ends that connection, which closes its open sockets.

### A connection's level on the socket

- **Read level can't write.** A read-level connection's `mutate` is refused with a result ("This connection can
  only read."). The refusal uses up its number like any other, so the edit moves to blocked instead of being resent
  forever.
- **The folder isn't held.** Propose and write connections sync file edits as unattributed ones
  ([contract](./01_contract.md) §3). They apply like the person's, with no hold and no proposal, and the approval
  list still binds them. The daemon can't tell the person's saves from anything else writing the folder, so the
  level that holds changes binds Kipi's tools, not the folder.

### Each socket reads as its principal

What a connection may read comes from its own row in the record, read again for every message and push. Changing a
connection's grants closes its open sockets, so its client says hello again. A revoked token can't reconnect.

- `snapshot`, `changes` and every push pass through the read projection (`project` in
  [`project.ts`](../../packages/base/src/project.ts)), so a socket without the sensitive scope never gets a
  sensitive note.
- A note the socket may not see, or one that just turned sensitive, comes as deleted and `withheld`, in snapshots
  too, and after the note is purged. The device drops it (file, index and history) even while paused. It learns the id and when the note changes,
  nothing else.
- A hello under a different principal from the one the client's cursor was earned under gets a snapshot.
- Changes to a hidden note are refused as if there were no note.
- Paths are one namespace across classes, as on disk, so creating a note at a path a hidden note holds fails. A
  caller can confirm a path it guessed exactly, but a refusal never names another note's path.

### Selected connections

A connection limited to selected notes syncs differently from every other connection.

- It always gets a complete snapshot of the allowed live notes, with a socket-local sequence starting at zero.
- The server accepts selected sync only from clients that advertise `supportsSelection` on hello. Older laptops must
  upgrade before syncing.
- A missing previous note counts as withheld. Only ids already sent on this socket can appear in removals.
- After the record sleeps, the socket compares a digest of visible ids and revisions, and sends a new snapshot only
  if that view changed.
- The laptop learns that its copy is selected, but not the selection rules or the record's manifest.
- The laptop keeps unsent edits. For blocked edits now outside the selection it clears the old base text and
  approval details. Displaced history without an attributable note goes away too.

## Delivery guarantees

- **Exactly once, in order.** Each client's mutations apply strictly in sequence. The record accepts only
  `highWater + 1` and refuses a gap, so the client resends in order. The high-water mark is kept for good, so a
  retry months later still applies once. Results are kept until the client acknowledges them. A repeat with the same
  digest gets the stored result. A different change under a used number, or a resend whose result was already
  acknowledged, gets a `reset` naming its `clientSeq`.
- **Every result consumes its number.** A mutation answered with a conflict, `needsApproval` or invalid still uses up
  its `clientSeq`, since the high-water mark advances in the same transaction. The edit moves to blocked and the
  queue keeps going. Resending it later, after approval or a fix, takes a new number.
- **Acknowledgment is implicit.** Every `hello` and `mutate` carries `ackedUpTo`, and the record drops results and
  digests up to that point.
- **A reconcile never discards local intent.** If the client's edit differs from what the record has, it goes back
  in the queue with its original base revision and base text. It passes through the three-way merge and can't
  silently overwrite another device's later change.
- **A client id belongs to its actor.** The record remembers the actor that first used each `clientId`. A `hello` or
  `mutate` under it from any other actor gets a `reset` with no `clientSeq` and nothing else: no results, counters
  or feed, and nothing written. The client repairs under a new id, so a vault whose connection was issued again
  (`logout`, then `login`) carries on, pending edits included.
- **Two machines, one identity** (say, a full OS migration while the old laptop still runs). A `clientSeq` that
  arrives with a different digest, or one the record has already dropped, gets a `reset` naming it. The copy that
  still holds that change as pending repairs under a new id. The other ignores it, so a late duplicate never resets
  a healthy client.
- **Repair replays, and the record remembers its answers.** Repair resends every pending change in order, exactly as
  it was made (same `changeId`, same base text), under the new id. The record keeps every answer it gave, by
  `changeId`, for 90 days, the same window as the change feed. A change it has seen gets the same answer again
  without applying again, so a note deleted or reverted since stays that way and no proposal opens twice. Anything
  else goes through the merge rules.
- **Offline past the feed's window.** A cursor older than the 90-day change feed gets a snapshot, and pending
  changes rebase on it through their base text.
- **Copies and restores are caught.** The OS config folder holds a device id for the machine, and `state.db` records
  which device owns its pending queue.
  - A copied vault on another machine sees a different owner. It discards the copied queue and repairs by diffing
    files against the record with no base for any of them. A difference becomes a conflict, not an overwrite, and
    nothing replays twice.
  - A machine restored from an old backup learns it from `welcome`: the record's high-water mark is above the last
    `clientSeq` it assigned, or the record has seen it acknowledge more than it has. It takes a new `clientId` and
    repairs the same way.
  - The client decides, because a late `hello` carries old counters and only the client knows its current ones. No
    edit is dropped, and none is applied twice.
- **Held proposals live only in the record.** They never reach working copies until released (see
  [the contract](./01_contract.md)).
- **Version skew.** `hello` carries schema and app versions, and the record stores the app version. Not built yet:
  telling an outdated CLI to upgrade before it writes changes it doesn't understand.
- **Order comes only from the record's `seq`.** Device clocks are for display.

## Merge rules (nothing is dropped silently)

| Both sides changed                                   | Result                                                                                                                    |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Different fields                                     | Merged automatically                                                                                                      |
| The same field, to different values                  | **Conflict**: both values kept in a conflict proposal; the note keeps the server value, marked "conflict", until you pick |
| The same field, to the same value                    | Merged                                                                                                                    |
| The body, in separate places                         | Three-way text merge                                                                                                      |
| The body, in the same place                          | Conflict, both versions kept                                                                                              |
| One edited, one deleted                              | Conflict: the note is restored with the edit and flagged                                                                  |
| A held proposal and a newer change to the same field | On release, the proposal becomes a normal conflict instead of applying                                                    |

The merge itself is [`merge.ts`](../../packages/core/src/merge.ts).

**One rule for local edits the record won't take.** A saved local edit that hits a conflict, needs an approval (for
example a verified field edited in Obsidian) or fails validation stays in the file, marked "not synced" with the
reason.

- Remote changes to that one note wait until the person resolves it: approve, pick a side, or fix the YAML.
  Everything else keeps syncing.
- A refused edit clears when an edit made on its text lands, which means the person fixed it.
- A conflict clears once the record moves past the revision it was kept at, because someone picked a side or changed
  the note again. The protocol has no signal yet for a decided proposal, so in that second case the conflicting
  value lives on only in the proposal and the displaced versions, not in the file.

## A web edit reaches every copy

The p95 targets for each path are in the [quality bar](./10_quality-bar.md).

- **Other tabs and phones.** Live push.
- **A laptop with the daemon running.** Live push, the file written atomically, index updated.
- **A laptop asleep, or the daemon off.** Catch-up from the cursor on wake or start. `kipi daemon install` registers
  a login service (launchd, systemd, Windows).
- **A local MCP read.** `kipi mcp serve` sends every call online, and answers from the local copy only when the server
  can't be reached ([`mcp.ts`](../../apps/cli/src/mcp.ts)). Offline answers say how old the copy is ("local copy,
  synced 3 h ago"). The commands a person types (`kipi questions`, `kipi photos`, `kipi import`) need the server. Two
  of the three write or need files the copy doesn't hold, and an agent can list the questions offline.
- **Drafts and packets that used an old value.** Checked against the record when rendered or verified, not marked
  stale at once. Submitted versions stay frozen.
- **A file the person changed and saved locally.** A save the daemon has seen is never overwritten. It is sent as a
  pending change and merged, or kept as "not synced" with the reason.
  - The daemon replaces a file with an atomic swap that keeps whatever it displaced
    ([`swap.ts`](../../apps/cli/src/swap.ts): `renameat2` on Linux, `renamex_np` on macOS, `ReplaceFileW` with a
    backup file on Windows).
  - If the displaced file isn't the version the daemon expected, including a save that landed a moment earlier, that
    file becomes the pending change and the record's version a conflict.
  - Displaced versions are kept in `state.db` for 7 days (`kipi restore <file>`).
  - On filesystems without a swap call, the daemon never replaces files. Remote changes to a note on disk wait, and
    `kipi doctor` explains why.
- **Unsaved text in an editor.** Kipi can't see it. Obsidian reloads changed files, and other editors may warn. Kipi
  promises only that saved files are never overwritten. An editor that saves a buffer loaded before a web edit
  landed saves over that edit, and the record's history keeps both.

## Files

The socket carries notes only. Files move over HTTP (`/cli/files`, [`devices.ts`](../../apps/worker/src/devices.ts)) with
the CLI token, in passes the daemon runs beside note sync ([`file-sync.ts`](../../apps/cli/src/file-sync.ts)). What a
laptop may keep is [the contract](./01_contract.md)'s, §5, and the record decides it on every list and every download.

- **A pass starts from the record's list.** Copies the list no longer has go first, also while file sync is off or notes
  are paused. The daemon reads the list again on every welcome, on a `files` notice, and when a note that names a file
  changes. A save in the folder uses the last list.
- **A missing or failed list removes nothing.** Only an answer can take a copy away, so a revoked token leaves files as it
  leaves notes.
- **A download is placed whole or not at all.** Its SHA-256 is checked before anything is written. It is staged in
  `.kipi/incoming`, then linked to its name, which never replaces a file. A download cut short starts again.
- **A file's text comes with it, for offline search**, from `/cli/files/<id>/text` under the same check as its bytes.
  It has no switch of its own, since the file already holds it. `state.db` keeps each file's text as one row, with the
  digest of the reading, and a new reading replaces it whole. The row and its vectors go when the file does: no longer
  allowed, deleted here, files off, or sensitive notes off.
- **A text that should have gone is never searched.** Offline search takes a text only while its file is in the folder
  with the size and time file sync last saw, looked at on each call. When a text can't be deleted, as on a full disk, the
  daemon removes `.kipi/documents-open`, and no file's text is searched until a list from the record has been applied.
- **Two hashes.** The record's file id is keyed, so a laptop can't compute it. `state.db` pairs each id with the plain
  SHA-256 of the bytes, and that pair is what stops a second upload or download.
- **Whose copy it is decides what may happen to it.** A copy from the record is moved with its note and removed when it
  must go, but only while it still holds the record's bytes. A file the person saved is never touched. A crash between
  placing a copy and recording it is settled at the next pass, so a copy is never mistaken for the person's.
- **An upload waits until the file holds still**, then takes the site's upload path, limits and checks. It lands with its
  sidecar in `unorganized/` like any upload, and the original stays where it was saved. An upload whose answer was lost is
  sent again, and the record answers with the same file.

Where the safe answer wasn't obvious:

| On the laptop                                      | What happens                                                                                       |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| A synced file is edited                            | The edit is a new, unclassified upload. The old file stays in the record until its note is changed |
| A synced file is deleted                           | It stays in the record, and isn't downloaded again until `kipi files fetch`                        |
| A copy from the record is moved                    | It stays where the person put it. Its place in the record follows its note                         |
| An edited copy must leave the disk                 | It stays, because the edit is the person's own                                                     |
| An uploaded file is deleted in the record          | The original stays and isn't uploaded again                                                        |
| Something else has a file's name                   | Neither is touched, and `kipi doctor` says so                                                      |
| Files were there before file sync first ran        | They wait for the person, however few                                                              |
| Files are uploaded from a selected or read laptop  | Refused, as elsewhere. Nothing is sent                                                             |
| The record's file is markdown                      | It stays in the record, because on disk it would sync as a note                                    |
| Extraction changed and a PDF is waiting to be read | It leaves the disk until the new reading clears it, as it leaves search                            |

## Gaps the daemon accepts

Each is rare, and none overwrites a save the daemon has seen.

- **A very late save into a replaced file.** After a swap the daemon watches the displaced file for 10 minutes. An
  editor that kept that file open and writes into it later isn't seen, and that write is lost.
- **A save in the middle of a move.** When the record moves a note, a save landing between the daemon's two tries to
  remove the old file leaves a second file at the old path. The person sees a duplicate they can delete.
- **Several failed keeps in a row.** A file left by a crash merges from the newest displaced version. If it is older
  than that, the merge can look like it reverts what came between. The record's history has every version.
- **A folder swapped for a symlink** in the microseconds between the check and the write can send that write outside
  the vault. Node has no `openat` to close this, and whoever can do it already controls the vault's folder.
- **A console window on Windows.** The scheduled task shows one while the daemon runs. It can be minimised.

## Guards on the local copy

- **Mass changes pause.** When too many notes would change from disk at once (a bad git checkout, a runaway script),
  the daemon stops and asks. The limits are in [`guards.ts`](../../apps/cli/src/guards.ts).
  - It counts notes, not files, so a move is one. The share-of-record limit applies only above a few notes, so a few
    saves together in a small record never pause it.
  - `kipi resume` syncs them. `kipi resume --undo` writes the record's versions back, and what they replace is kept
    for `kipi restore`. New files from the same change sync as made, and a file whose own edit is still blocked
    isn't put back until that edit is resolved.
  - Deleting the vault folder outright also pauses. Nothing is deleted in the record, and `kipi repair` writes the
    folder back, pending changes included.
- **A write a kill cut short is undone.** Changing a file takes several steps: a temp file, a swap (two steps on
  Windows, and for a rename that changes only the case), setting the old file aside, then recording it all in
  `state.db`. The daemon first writes down what it is about to do in `.kipi/writing`
  ([`journal.ts`](../../apps/cli/src/journal.ts)), as names and digests, and clears it once `state.db` has the
  result. A start that finds it puts the folder back as it was before anything reads it, so no missing or half-made
  file is taken for something the person did, and the write is made again. If they have saved or deleted the file
  since, what they did stands and the older text goes to `kipi restore`. The journal is trusted only to move the
  daemon's own temp files to and from notes.
- **The record hears of a change only once `state.db` has it.** Messages made inside a transaction wait for its end.
  Otherwise a kill in between would leave a note in the record that the laptop then makes again.
- **Many files at once pause uploads alone.** The limits are the same, counted over files the person hasn't been asked
  about. `kipi resume` uploads them. `kipi resume --undo` leaves them on this laptop only, for good, and changes no note
  unless notes are paused too.
- **Paths are input too.** Whether a path comes from the record, from `state.db` (which sits in the vault) or from
  disk, the daemon reads and writes only plain files at note paths inside the vault. Never through a symlink, never
  into a hidden folder. Sensitive notes it doesn't keep leave the device whole: file, index entry and displaced
  versions.
- **One path, one note, on every OS.** Paths are stored in Unicode NFC and clash-checked without case
  ([`paths.ts`](../../packages/core/src/paths.ts)), so `Résumé.md` typed on macOS and on Windows is one note, and
  `CV.md` and `cv.md` can't both exist.
- **The daemon keeps its own files outside the vault.** Its lock, pid and request files live in the user's config
  folder, so deleting the vault can't take them, and someone who can only write the vault can't plant them. One
  daemon runs per vault, held by an OS lock.
- **Displaced files are watched for a while.** A file a sync write displaced is kept in `.kipi/displaced` for a few
  minutes and read again after each batch, which catches an editor still writing into its open copy. An editor
  holding a file open longer than that is missed. Kept files and temp files also carry their note's id or name, for
  a start that finds one with no journal, as after a power cut that lost it.
- **A save the system doesn't report still syncs.** The daemon hears of changes from the system, which drops one now
  and then, mostly in a burst or just after a start. So once a minute it also looks over every file's time and size,
  and reads the ones that moved. That took 12 ms for 5,000 files on an M4. How many saves only this found is in the
  laptop's report (`late`), for people who share usage.
- **Other sync tools.** `kipi doctor` detects and warns about iCloud, Dropbox, Google Drive and Obsidian Sync
  folders. Their conflict copies are ignored, except Google Drive's, which sync as notes of their own, since
  "name (1).md" is also a name people choose.
- **Broken YAML** in a hand-edited note holds that note back, with the line number shown. Everything else keeps
  syncing.
- **Kipi's own files are never notes.** See [the folder's guide for agents](#the-folders-guide-for-agents).
- **Two local files, two promises.**
  - `.kipi/index.db` (search) is derived. `kipi repair` rebuilds it from files plus the record, keeping pending
    changes.
  - `.kipi/state.db` (pending changes with base text, blocked edits) is authoritative, written with SQLite's
    write-ahead log. If it is lost, the files are still intact. Repair diffs each file against the record and turns
    the differences into pending changes or conflicts, so nothing is overwritten, though some merges may need the
    person.
- **SQLite on the laptop.** The CLI uses Bun's SQLite (`bun:sqlite`), built into the binary on Linux and Windows and
  the system library on macOS. Search needs FTS5.

### The folder's guide for agents

The daemon keeps three files at the folder's root for an agent that opens it with no Kipi tools
([`folder-guide.ts`](../../apps/cli/src/folder-guide.ts)): `AGENTS.md` says what the folder is and where things go,
`CLAUDE.md` points to it, and `INDEX.md` is [the map](./06_agent-interface.md#the-map) of the notes on this disk,
uncapped.

- **The first line decides whose file it is.** It says Kipi generated the file. While it is there the file never
  syncs, under any name or folder, and Kipi may rewrite it. Without it the file is the person's: it syncs like any
  note, Kipi writes nothing at that name, and `kipi doctor` says so. A sync that took a generated file for a note would
  map itself and never settle.
- **The record's notes come first.** When the record has a note at one of these names, Kipi's file makes way for it.
- **`AGENTS.md` never names a note.** Agents take that file as instructions, and a note's title is untrusted text.
- **`INDEX.md` shows what the record last sent**, not unsynced edits, because the record decides what is sensitive. A
  device that doesn't keep sensitive notes never names one, and drops the line moments after the file, even while
  paused. On a device that keeps them the map holds grades, so Kipi's hook refuses reading it.
