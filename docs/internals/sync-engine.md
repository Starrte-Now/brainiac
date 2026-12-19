# Sync engine

Every tab, phone, laptop daemon and agent talks to the person's Base DO over one small protocol. The browser and
the CLI share one client (`packages/sync`).

## State on each client

The browser stores these layers in IndexedDB, the CLI in `.kipi/state.db`.

- **remote**: the last server-acknowledged version of each note (rev and text). Sensitive notes are stored only on
  a device marked as the person's with "keep sensitive notes" on. Elsewhere they stay in memory, and a restart
  fetches a snapshot.
- **pending**: the person's changes not yet acknowledged, in order, durable across restarts. Each has `clientSeq`,
  its base revision and the base text, so a three-way merge still works after server history has expired.
- **server-waiting**: a remote change not yet written to disk, on filesystems without an atomic swap. It isn't
  kept on disk: the daemon leaves the file as it is, and `kipi doctor` says why. Not built yet: a way to see and
  accept it.
- **blocked**: saved local edits the DO won't accept yet (conflict, needs approval, invalid), with the reason. The
  file keeps the edit, marked "not synced: <reason>" in the CLI, the site and `describe`.
- **working**: what the person sees on screen or disk, remote plus pending. Pending edits made on an older version
  show over the newest one, merged as the record will merge them, with the local side kept where both changed the
  same thing.

Every change to these layers is written to the store as soon as it is made, and the send never waits for that
write. If a crash loses a write that the send outran, the record's counters are ahead of the stored ones, and the
next `welcome` makes the client repair.

In a browser each open tab is its own client, with its own IndexedDB slot held by a Web Lock. A closed tab's slot,
pending edits included, goes to the next tab that opens.

On the site:

- Pending text edits are stored whatever the note's class.
- Sensitive edits are posted online to `/api/notes/<id>` with their base revision. The change comes back through
  the push.
- A delete names the revision the person saw, also when an offline delete comes back to a moved note. Restore
  names the tombstone's revision, and the record puts back the text it has.
- A device that doesn't keep sensitive notes stores only the change and the plan hash needed to resume approval.
  The plan's paths and values stay in memory or on the record.
- Recently deleted loads on demand, with no cache.

## Protocol

```
// client → DO (one WebSocket per client; packages/core protocol.ts, checked on arrival)
hello    { clientId, cursor: seq | null, lastAssigned: clientSeq, ackedUpTo, schemaVersion, appVersion, attempt, supportsSelection? }
mutate   { clientId, clientSeq, changeId, ackedUpTo, noteId, baseRev, change, approvalId? }   // changeId: random per change
         change: create { path, raw, class } | put { raw, base } | delete { base: text | rev } | restore { rev, rename? } | move { path }   // base: the text it was made on; move: a file renamed on disk
// DO → client
welcome  { clientId, highWater, ackedUpTo, connection?, manifest? }   // answer to hello; a connection's client also gets its grants and the manifest, for offline reads
snapshot { seq, notes, attempt }       // answers hello `attempt`: cursor missing, ahead of the record, or older than the 90-day log
changes  { from, to, items }            // each note changed after `from`, as it is at `to`: catch-up, then live
result   { clientId, clientSeq, changeId, ok, rev?, conflict?, needsApproval?: { planHash, items }, error? }
approved { approvals: [{ planHash, approvalId }] } // plans the person signed that nothing cited yet: after every welcome, and to every socket when one is signed
gap      { clientId, highWater }        // resend from highWater + 1
reset    { clientId, clientSeq?, reason } // two machines share this id; no clientSeq: another actor owns it
proposals {}                            // the person's sockets only: the open proposals changed, so the site asks /api/proposals again
files {}                                // the person's sockets only: their files changed (an upload, a file job, a confirmed kind), so the site asks /api/files again
manifest {}                             // every socket: the manifest changed (organize, undo); the site asks /api/schema, a daemon says hello again
```

- The DO computes each mutation's digest itself.
- A result names the `changeId` it answers, so a copy that shares a `clientId` never takes another machine's result
  as its own. A mismatch makes it repair.
- A client takes only the snapshot answering its latest hello. An older one has been overtaken. The client takes
  that snapshot even when its seq is below the cursor, since the record may have been restored.

### Approvals

A `needsApproval` result carries the plan the person signs (each note's base revision, path, class and effect) and
its hash. The record keeps the plan, so the site's Approvals page lists it whichever device sent it.

- Once the person approves on the site or phone, the record sends `approved` to every socket. It also sends it
  after every welcome until a change cites it, for a device that was off.
- A client holding a blocked edit with that plan resends it with the `approvalId`, under a new `clientSeq` and a
  new `changeId`. The record answers a `changeId` it has seen with the answer it gave.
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

`/sync` (`apps/worker/src/devices.ts`) takes WebSocket upgrades only. The base id never comes from the URL.

- **Laptop**: sends its CLI token in the `authorization` header, never the URL. Plain `ws:` is allowed only to
  loopback. The Worker routes it to the record whose id the token names (`brn_<base id>_<secret>`), and that
  record's `authenticate` decides. Another record's id with this secret gets a 401 and no socket.
- **Tab**: sends the person's session cookie from this origin's own pages. Another origin, `usercontent.`
  included, gets a 403. The base registry in Neon names the person's record, made on first use.
- The Worker drops any actor header the client sent, then sets the one the record trusts (`human` or
  `connection:<id>`).
- `kipi login` gets its token from the site. The person confirms on `/cli/login`, and the page posts a new CLI
  connection's token to the CLI's listener on `127.0.0.1`, in a form body, with the `state` only that terminal
  knows. `kipi logout` ends that connection, which closes its open sockets.

### A connection's level on the socket

- A read-level connection's `mutate` is refused with a result ("This connection can only read."). The refusal uses
  up its number like any other, so the edit moves to blocked instead of being resent forever.
- Propose and write connections sync file edits as unattributed ones ([contract](contract.md) §3). They apply like
  the person's, with no hold and no proposal, and the approval list still binds them. The daemon can't tell the
  person's saves from anything else writing the folder, so the level that holds changes binds Kipi's tools,
  not the folder.

### Each socket reads as its principal

What a connection may read comes from its own row in the record, read again for every message and push.
Changing a connection's grants closes its open sockets, so its client says hello again. A revoked token can't
reconnect.

- `snapshot`, `changes` and every push pass through the read projection (`project` in `packages/base`), so a
  socket without the sensitive scope never gets a sensitive note.
- A note the socket may not see, or one that just turned sensitive, comes as deleted and `withheld`, in snapshots
  too. The device drops it (file, index and history) even while paused, the same way it drops a note that turned
  sensitive. It learns the id and when the note changes, nothing else.
- A hello under a different principal from the one the client's cursor was earned under gets a snapshot.
- Changes to a hidden note are refused as if there were no note.
- Paths are one namespace across classes, as on disk, so creating a note at a path a hidden note holds fails. A
  caller can confirm a path it guessed exactly, but a refusal never names another note's path.

### Selected connections

A connection limited to selected notes syncs differently. Other connections keep the feed described in the rest
of this doc.

- It always gets a complete snapshot of the allowed live notes, with a socket-local sequence starting at zero.
- The Worker accepts selected sync only from clients advertising `supportsSelection` on hello. Older laptops must
  upgrade before syncing.
- A missing previous note counts as withheld. Only ids already sent on this socket can appear in removals.
- After hibernation the socket compares a digest of visible ids and revisions, and sends a new snapshot only if
  that view changed.
- The laptop learns that its copy is selected, but not the selection rules or the record's manifest.
- The laptop keeps unsent edits. For blocked edits now outside the selection it clears the old base text and
  approval details. Displaced history without an attributable note goes away too.

## Delivery guarantees

- **Exactly once, in order**: each client's mutations apply strictly in sequence. The DO accepts only
  `highWater + 1` and refuses a gap, so the client resends in order. Results are kept until the client
  acknowledges them. A repeat with the same digest gets the stored result. A different change under a used
  number, or a resend whose result was already acknowledged, gets a `reset` naming its `clientSeq`.
- **Every result consumes its number**: a mutation answered with a conflict, `needsApproval` or invalid still uses
  up its `clientSeq`, since the high-water mark advances in the same transaction. The edit moves to blocked and
  the queue keeps going. Resending it later, after approval or a fix, takes a new number.
- **Acknowledgment is implicit**: every `hello` and `mutate` carries `ackedUpTo`, and the DO drops results and
  digests up to that point.
- **A reconcile never discards local intent**: if the client's edit differs from what the server has, it goes back
  in the queue with its original base revision and base text. It passes through the three-way merge and can't
  silently overwrite another device's later change.
- **A client id belongs to its actor**: the record remembers the actor (`human` or `connection:<id>`) that first
  used each `clientId`. A `hello` or `mutate` under it from any other actor gets a `reset` with no `clientSeq`
  and nothing else: no results, counters or feed, and nothing written. The client repairs under a new id, so a
  vault whose connection was re-issued (`logout`, then `login`) carries on, pending edits included.
- **Two machines, one identity** (say, a full OS migration while the old laptop still runs): a `clientSeq` that
  arrives with a different digest, or one the DO has already dropped, gets a `reset` naming it. The copy that
  still holds that change as pending repairs under a new id. The other ignores it, so a late duplicate never
  resets a healthy client.
- **Repair** resends every pending change in order, exactly as it was made (same `changeId`, same base text),
  under the new id. The record keeps every answer it gave, by `changeId`, for 90 days. A change it has seen gets
  the same answer again without applying again, so a note deleted or reverted since stays that way and no
  proposal opens twice. Anything else goes through the merge rules.
- **Copies and restores are caught**: the OS config folder holds a device id for the machine, and `state.db`
  records which device owns its pending queue.
  - A copied vault on another machine sees a different owner. It discards the copied queue and repairs by diffing
    files against the server with no base for any of them. A difference becomes a conflict, not an overwrite, and
    nothing replays twice.
  - A machine restored from an old backup learns it from `welcome`: the DO's high-water mark is above the last
    `clientSeq` it assigned, or the DO has seen it acknowledge more than it has. It takes a new `clientId` and
    repairs the same way.
  - The client decides, because a late `hello` carries old counters and only the client knows its current ones.
    No edit is dropped, and none is applied twice.
- **Held proposals** live only in the DO and never reach working copies until released (see
  [The contract](contract.md)).
- **Version skew**: `hello` carries schema and app versions, and the record stores the app version. Not built
  yet: telling an outdated CLI to upgrade before it writes changes it doesn't understand.
- **Ordering** comes only from the DO's `seq`. Device clocks are display-only.

## Merge rules (nothing is dropped silently)

| Both sides changed…                                 | Result                                                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Different fields                                    | Merged automatically                                                                                                      |
| The same field, to different values                 | **Conflict**: both values kept in a conflict proposal; the note keeps the server value, marked "conflict", until you pick |
| The same field, to the same value                   | Merged                                                                                                                    |
| The body, in separate places                        | Three-way text merge                                                                                                      |
| The body, in the same place                         | Conflict, both versions kept                                                                                              |
| One edited, one deleted                             | Conflict: the note is restored with the edit and flagged                                                                  |
| A held proposal vs a newer change to the same field | On release, the proposal becomes a normal conflict instead of applying                                                    |

**One rule for local edits the server won't take.** A saved local edit that hits a conflict, needs an approval
(for example a verified field edited in Obsidian) or fails validation stays in the file, marked "not synced" with
the reason.

- Remote changes to that one note wait until the person resolves it: approve, pick a side, or fix the YAML.
  Everything else keeps syncing.
- A refused edit clears when an edit made on its text lands, meaning the person fixed it.
- A conflict clears once the record moves past the revision it was kept at, because someone picked a side or
  changed the note again. The protocol has no signal yet for a decided proposal, so in that second case the
  conflicting value lives on only in the proposal and the displaced versions, not in the file.

## A web edit reaches every copy

- **Other tabs, phone**: live push. Target under 300 ms.
- **Laptop, daemon running**: live push, the file written atomically (temp file, then rename), index updated.
  Target under 1 s.
- **Laptop asleep or daemon off**: catch-up from the cursor on wake or start. `kipi daemon install` registers a
  login service (launchd, systemd, Windows). Target: seconds after waking.
- **CLI or local MCP read**: the daemon already knows if it's behind. Without a daemon, one cursor check runs before
  the read. Offline answers say "local copy, synced 3 h ago". Target: before the answer.
- **Drafts and packets that used an old value**: marked stale with the change shown, immediately. Submitted
  versions stay frozen.
- **A file the person changed and saved locally**: a save the daemon has seen is never overwritten. It is sent as a
  pending change and merged, or kept as "not synced" with the reason.
  - The daemon replaces a file with an atomic swap that keeps whatever it displaced: Linux `renameat2` with
    `RENAME_EXCHANGE`, macOS `renamex_np` with `RENAME_SWAP`, Windows `ReplaceFileW` with a backup file, called
    through `bun:ffi`.
  - If the displaced file isn't the version it expected, including a save that landed a moment earlier, that file
    becomes the pending change and the server's version a conflict.
  - Displaced versions are also kept in `state.db` for 7 days (`kipi restore <file>`).
  - On filesystems without a swap call, the daemon never replaces files. Remote changes to a note on disk stay as they are and
    `kipi doctor` explains why. Not built yet: a way to see and accept them.
- **Unsaved text in an editor**: Kipi can't see it. Obsidian reloads changed files, and other editors may warn.
  Kipi promises only that saved files are never overwritten. An editor that saves a buffer loaded before a web
  edit landed saves over that edit, and the record's history keeps both.

## Guards on the local copy

- **Mass changes pause**: if more than 50 notes, or 10% of the record, would change from disk at once (a bad git
  checkout, a runaway script), the daemon stops and asks.
  - It counts notes, not files, so a move is one. The 10% applies only from 5 notes, so a few saves together in a
    small record never pause it.
  - `kipi resume` syncs them. `kipi resume --undo` writes the record's versions back, and what they replace
    is kept for `kipi restore`.
  - Deleting the vault folder outright also pauses. Nothing is deleted in the record, and `kipi repair` writes
    the folder back, pending changes included.
- **Paths are input too**: whether a path comes from the record, from `state.db` (which sits in the vault) or from
  disk, the daemon reads and writes only plain files at note paths inside the vault. Never through a symlink,
  never into a hidden folder. Sensitive notes it doesn't keep leave the device whole: file, index entry and
  displaced versions.
- **What the daemon keeps outside the vault**: its lock, pid and request files live in the user's config folder,
  so deleting the vault can't take them, and someone who can only write the vault can't plant them. One daemon
  runs per vault, held by an OS lock.
- **Displaced files**: a file a sync write displaced is kept in `.kipi/displaced` for 10 minutes and read
  again after each batch, which catches an editor still writing into its open copy. An editor holding a file open
  longer than that is missed. Kept files and temp files carry their note's id or name, so the next start recovers
  a crash mid-write.
- **Other sync tools**: `kipi doctor` detects and warns about iCloud, Dropbox, Google Drive and Obsidian Sync
  folders. Their conflict copies are ignored, except Google Drive's, which sync as notes of their own, since
  "name (1).md" is also a name people choose.
- **Broken YAML** in a hand-edited note: the note is held back with the line number shown. Everything else keeps
  syncing.
- **Two local files, two promises**:
  - `.kipi/index.db` (search) is derived. `kipi repair` rebuilds it from files plus the server.
  - `.kipi/state.db` (pending changes with base text, blocked edits) is authoritative, written with SQLite's
    write-ahead log. If it is lost, the files are still intact. Repair diffs each file against the server and turns
    the differences into pending changes or conflicts, so nothing is overwritten, though some merges may need the
    person.
- **SQLite**: the CLI uses Bun's SQLite (`bun:sqlite`), built into the binary on Linux and
  Windows and the system library on macOS. Search needs FTS5.
