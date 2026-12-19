# Sync engine

Every tab, phone, laptop daemon and agent talks to the person's Base DO over one small protocol. The browser and the CLI share one client (`packages/sync`).

## State on each client

| Layer              | What it is                                                                                                                                                                                                                       | Where                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **remote**         | The last server-acknowledged version of each note (rev and text). Sensitive notes only on a device you marked as yours with "keep sensitive notes" on; elsewhere they stay in memory and a restart fetches a snapshot            | IndexedDB / `.brainiac/state.db`                                                            |
| **pending**        | Your changes not yet acknowledged, in order, each with `clientSeq`, its base revision and the base text (so a three-way merge still works after server history has expired)                                                      | Same, durable across restarts                                                               |
| **server-waiting** | A remote change not yet written to disk, on filesystems without an atomic swap: the daemon leaves the file as it is and `brainiac doctor` says why. Not built yet: a way to see and accept it                                    | Not on disk                                                                                 |
| **blocked**        | Saved local edits the DO won't accept yet (conflict, needs approval, invalid), with the reason                                                                                                                                   | The file keeps your edit, marked "not synced: <reason>" in the CLI, the site and `describe` |
| **working**        | What you see: the UI state or the files on disk = remote + pending. Pending edits made on an older version show over the newest one, merged as the record will merge them, with your side kept where both changed the same thing | Screen / disk                                                                               |

Every change to these layers is written to the store as soon as it is made, and the send is never held
back for it: a send that outruns a write lost in a crash leaves the record's counters ahead of the stored
ones, so the next `welcome` makes the client repair. In a browser each open tab is its own client with its
own store slot, and a closed tab's slot, pending edits and all, goes to the next tab that opens
(`packages/sync/src/browser.ts`).

Pending text edits are written to the store whatever the note's class. The site posts sensitive edits
online to `/api/notes/<id>` with their base revision, then gets the change back through the push. The site's
delete names the revision the person saw, including when an offline delete comes back to a moved note.
Restore names the tombstone's revision, and the record puts back the text it has. Devices that do not keep
sensitive notes save the change and plan hash needed to resume approval. The plan's paths and values
stay in memory or on the record. The site loads Recently deleted on demand with no cache.

## Protocol

The messages and their fields are `ClientMessage` and `ServerMessage` in `packages/core/src/protocol.ts`.
The record checks each `ClientMessage` on arrival (`hello` and `receive` in `packages/base/src/sync.ts`); the CLI
and the site trust the record's messages. A
`needsApproval` plan is kept by the record, so the site's Approvals page lists it whichever device sent it.

A `move` is a note's file renamed or moved on disk, which the daemon sees as its id reappearing at another path.
The record applies it to the note as it is now (a move doesn't depend on the text) through the mutation path's
`move`, which rewrites every link to it; an edit made with the move follows as a `put`. A move the record refuses
(the name is taken, or a note the sender can't see links to it) is blocked with its reason, but holds no text: the
file stays where the person put it, the record's changes still reach it there, and the next move that lands
clears it.

- **Who a socket speaks for**: a laptop's token travels only in the `authorization` header and only over TLS
  (plain `ws:` only to loopback), a tab's session cookie counts only from this origin's own pages, and the base id
  never comes from the URL. The Worker sets the actor header the record trusts after dropping any the client sent
  (`apps/worker/src/devices.ts`, `apps/cli/src/link.ts`; tested in `apps/worker/test/sync.test.ts`).
  `brainiac login` hands a new CLI connection's token to the CLI's listener on `127.0.0.1` with a `state` only that
  terminal knows. `brainiac logout` ends that connection, which closes its open sockets.
- **A connection's level on the socket**: a read-level connection's `mutate` is refused and moves to blocked
  (`apply` in `packages/base/src/sync.ts`). Propose and write connections sync file edits as unattributed ones
  (contract §3): applied like the person's, with no hold and no proposal, and the approval list still binds them.
  The daemon can't tell the person's saves from anything else writing the folder, so the level that holds changes
  binds Brainiac's tools, not the folder.
- **Each socket reads as its principal**: every message and push passes through the read projection (`project`
  in `packages/base`), so a socket never gets a note it may not see, and changing a connection's grants closes its
  sockets. A revoked token can't reconnect. A selected connection gets a complete snapshot of its allowed
  live notes, and syncs only with clients that send `supportsSelection` in hello, so older laptops must upgrade
  first. After hibernation the socket sends a new snapshot only if a digest of its visible ids and revisions
  changed. The laptop learns that its copy is selected, never the selection rules or the manifest; it keeps unsent
  edits and drops the base text and approval details of blocked edits now outside the selection. A note it may not see, or one that just turned sensitive, comes as deleted and `withheld`: the device
  drops it, file, index and history, even while paused, and learns its id and when it changes, nothing else
  (`packages/base/src/sync.ts`; tested in `apps/worker/test/sync.test.ts`). Paths are one namespace across
  classes, as on disk, so creating a note at a path a hidden note holds fails: a caller can confirm a path it
  guessed exactly, but a refusal never names another note's path.

- **Exactly once, in order**: each client's mutations apply strictly in sequence, and every result (a conflict, `needsApproval` or a refusal included) uses up its `clientSeq`, so a blocked edit never stalls the queue (`receive` in `packages/base/src/sync.ts`). A resend whose result was already acknowledged gets a `reset` naming its `clientSeq`. A reconcile never discards local intent: an edit that differs from what the server has goes back in the queue with its **original** base revision and base text, so it passes through the three-way merge and can't silently overwrite another device's later change.
- **A client id belongs to its actor**: another actor using it gets a `reset` and nothing else (`claim` in
  `packages/base/src/sync.ts`), so a vault whose connection was re-issued (`logout`, then `login`) repairs under a
  new id, its pending edits included.
- **Two machines, one identity** (for example a full OS migration while the old laptop still runs): only the copy that still holds the change as pending repairs, so a late duplicate never resets a healthy client.
- **Repair** resends every pending change exactly as it was made, under a new id. The record answers a `changeId` it has seen with the answer it gave (kept 90 days, as long as the change feed), so a note deleted or reverted since stays that way and no proposal is opened twice.
- **Copies and restores are caught**: a copied vault sees another device as its queue's owner and discards the copied queue; a restored backup learns from `welcome` that its counters are behind. Either repairs by diffing files against the server with no base, so a difference becomes a conflict rather than an overwrite and nothing replays twice. The client decides, because a late `hello` carries old counters and only the client knows its current ones. No edit is dropped, and none is applied twice.
- **Held proposals** live only in the DO and are never applied to working copies until released (see "The contract").
- **Version skew**: `hello` carries schema and app versions, and the record stores the app version. Not built yet: telling an outdated CLI to upgrade before it writes changes it doesn't understand.
- **Ordering** comes only from the DO's `seq`. Device clocks are display-only.

## Merge rules (nothing is dropped silently)

Field and body merges, conflicts, and an edit against a delete: `merge` in `packages/core/src/merge.ts` and
`apply` in `packages/base/src/sync.ts`. A held proposal that meets a newer change to the same field becomes a
normal conflict on release instead of applying.

**One rule for local edits the server won't take**: a saved local edit that hits a conflict, needs an approval (for example a verified field edited in Obsidian) or fails validation stays in your file, marked "not synced" with the reason. Remote changes to that one note wait until you resolve it (approve, pick a side, or fix the YAML); everything else keeps syncing. A refused edit clears when an edit made on its text lands (you fixed it). A conflict clears once the record moves past the revision it was kept at: someone picked a side, or changed the note again. The protocol has no signal yet for a proposal being decided, so in the second case your conflicting value then lives on only in the proposal and the displaced versions, not in the file.

## A web edit reaches every copy

| Copy                                      | How                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Target               |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Other tabs, phone                         | Live push                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | < 300 ms             |
| Laptop, daemon running                    | Live push; file written atomically (temp + rename); index updated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | < 1 s                |
| Laptop asleep or daemon off               | Catch-up from the cursor on wake or start. `brainiac daemon install` registers a login service (launchd, systemd, Windows)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Seconds after waking |
| CLI or local MCP read                     | The daemon already knows if it's behind; without a daemon, one cursor check before the read. Offline answers say "local copy, synced 3 h ago"                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Before the answer    |
| A file you changed and saved locally      | A save the daemon has seen is never overwritten: it's sent as a pending change and merged, or kept as "not synced" with the reason. The daemon replaces a file with an atomic swap that keeps whatever it displaced (`apps/cli/src/swap.ts`, `apps/cli/src/disk.ts`); a displaced file that isn't the version it expected becomes your pending change and the server's version a conflict. Displaced versions stay in `state.db` for `brainiac restore <file>`. On filesystems without a swap call, the daemon never replaces files: the file stays as it is and `brainiac doctor` explains why | On save              |
| Unsaved text in an editor                 | Brainiac can't see it. Obsidian reloads changed files; other editors may warn. Brainiac promises only that saved files are never overwritten: an editor that saves a buffer loaded before a web edit landed saves over that edit, and the record's history keeps both                                                                                                                                                                                                                                                                                                                           | n/a                  |
| Drafts and packets that used an old value | Marked stale with the change shown; submitted versions stay frozen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Immediately          |

## Guards on the local copy

- **Mass changes pause**: if a large share of the record would change from disk at once (a bad git checkout, a script gone wrong), the daemon stops and asks; the thresholds are in `apps/cli/src/guards.ts`, set so a few saves together in a small record never pause it. `brainiac resume` syncs them, `brainiac resume --undo` writes the record's versions back (what they replace is kept for `brainiac restore`). A vault folder deleted outright also pauses: nothing is deleted in the record, and `brainiac repair` writes the folder back, pending changes included.
- **Paths are input too**: whatever the record, `state.db` (it sits in the vault) or disk says, the daemon reads and writes only plain files at note paths inside the vault, never through a symlink or into a hidden folder (`apps/cli/src/disk.ts`). Sensitive notes it doesn't keep leave the device whole: file, index entry and displaced versions.
- **What the daemon keeps outside the vault**: its lock, pid and request files live in the user's config folder, so deleting the vault can't take them and nobody who can only write the vault can plant them (`apps/cli/src/commands.ts`). A file a sync write displaced is kept aside for 10 minutes and read again after each batch, so an editor still writing into its open copy is caught; an editor holding a file open longer than that is missed.
- **Other sync tools**: `brainiac doctor` warns about iCloud, Dropbox, Google Drive and Obsidian Sync folders, and `apps/cli/src/guards.ts` says which conflict copies are ignored. Google Drive's ("name (1).md") sync as notes of their own, since people choose such names too.
- **Broken YAML** in a hand-edited note: the note is held back with the line number shown; everything else keeps syncing.
- **Two local files, two promises**: `.brainiac/index.db` (search) is derived and rebuilt by `brainiac repair`; `.brainiac/state.db` is authoritative (`apps/cli/src/state.ts`). If it is ever lost, your files are still intact: repair diffs each file against the server and turns the differences into pending changes or conflicts, so nothing is overwritten, though some merges may need you.
- **SQLite**: the CLI uses Bun's SQLite (`bun:sqlite`), built into the binary on Linux and Windows and the system library on macOS. Search needs FTS5.
