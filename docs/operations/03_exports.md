# Exports

How a record export runs, what to check when one fails, what it costs, and what a future restore must accept.
The format is in [Record format](../internals/03_record-format.md#exports), the guarantees in
[Security](../internals/07_security.md#exports), and the person's side in [Backup and export](../user/backup.md).

## How one runs

1. The site's `POST /api/export` answers a challenge over the record, the age public key and the current change.
   The person signs it with a passkey, and the signed request copies every exported table, the live notes and the
   list of files into `export_rows`, one JSON line per row, in the same transaction (`requestExport` in
   [`export.ts`](../../packages/base/src/export.ts)). SQLite does the copying, so nothing passes through memory,
   and nothing leaves the record.
2. The record's alarm claims the export for a 16-minute lease and builds it
   ([`base.ts`](../../apps/worker/src/base.ts) `#buildExport`): each file read from storage and opened, zipped,
   encrypted with age and written as a multipart upload to `exports/<base>/<id>/archive.age`. Tables are read back
   from `export_rows` a page at a time, twice: once for the entry's size and digests, once for its bytes. It sends
   due jobs every 15 seconds and yields between files and every 1 MB, so edits and syncs keep being served. The
   purge leaves a file an export being built still names (`exportHolds`) until the export is done.
3. Ready, the archive can be downloaded for 24 hours. Its `export_rows` go the moment it is ready, failed or
   canceled. Expired, canceled, replaced and failed exports lose their archive, and an unfinished multipart upload
   is aborted.

## When one fails

The person sees the reason on the Backup page, and the export's row keeps it (`exports.error`). Logs carry only
`export failed`, `export upload abort failed` or `export cleanup failed` with the error, never record content.

- **"A file was missing from storage."** A file's blob is gone though its row exists: a bug, as for a packet. Find
  the file by its id in `record/files.jsonl` of an older export or in the record, and check `blobs_gone`.
- **"couldn't be finished after 3 tries".** Each attempt was cut off: the alarm hit its 15 minutes or the Worker's
  CPU limit (`limits.cpuMs` in [`alchemy.run.ts`](../../alchemy.run.ts)), or the isolate ran out of memory. Compare
  the record's file bytes with the measurements below before raising the limit.
- **Cleanup keeps failing.** File storage refused a delete or an abort. The record retries each minute, keeping
  the unfinished upload's id, and `exports.cleanedAt` stays empty until it works. An attempt whose first step, the
  abort of the attempt before's upload, is refused logs `export upload abort failed` and leaves the next attempt to
  try again. Objects under `exports/` older than a day with no `building` or `ready` row are safe to delete by hand.

## Cost, measured

`node --expose-gc --max-old-space-size=48 apps/worker/bench/export-memory.ts` runs the approval and the build's own
path in Node on a record with 100 notes and, by default, 4,000 revisions and 4,000 audit rows of 9 KB each (71 MB of
tables) plus 21 files (125 MB). Garbage is collected before each file, and the 48 MB heap cap makes V8 collect as
it goes, so the peak is what the build holds; the run finishing under the cap is the proof. `node apps/worker/bench/export.ts` runs a whole export in workerd through
the record's alarm while the person keeps saving edits through the site, and times each save. (workerd's resident
memory isn't the measure: it also holds Miniflare's local file storage.) On a laptop, December 2026:

| Record                                    | Build in workerd | Memory held | Saves during the build (p50 / p95 / max) |
| ----------------------------------------- | ---------------- | ----------- | ---------------------------------------- |
| 40 notes, 21 files, 125 MB (one of 25 MB) | 3.5 s            | 37 MB       | 40 / 75 / 76 ms                          |
| 400 notes, 61 files, 265 MB               | 6.9 s            | 56 MB       | 33 / 67 / 74 ms                          |
| 40 notes, 5 files of 25 MB                | 3.6 s            | 45 MB       | 18 / 72 / 76 ms                          |

In Node, December 2026, the default run: approval takes 129 ms and adds nothing to the heap; the build peaks at
59 MB over 3.0 s. With `--revisions 8000` (141 MB of tables): approval 276 ms, build peak 60 MB over 4.1 s. With
`--files 0 --revisions 300 --kb 190` (rows of 190 KB, 112 MB of tables): approval 154 ms, build peak 47 MB.

Memory doesn't grow with the record: a page of at most 256 rows and 4 million characters (one row, however long,
if it is longer), one file and one 5 MB part at a time, well under a
record's 128 MB. Approval copies the tables in one synchronous statement each, so it holds up the record's other
requests for about 2 ms per MB of tables. The build yields between files and between each 1 MB of a file, so a save waits at most
for one slice. A free record (200 MB) builds in seconds. A full Pro record (10 GB) needs about two minutes of CPU,
which is why the Worker's CPU limit is 5 minutes.

## The restore issue

Restoring an export into an account is not built. A restore must:

- Accept `format: "kipi-export"` at the versions it knows, and refuse others by name. Check the archive with the
  same `verifyExport` before writing anything.
- Write into an empty record only, through the mutation path, as the person, so every rule and approval applies.
  Revisions, the change feed and approvals are history to keep, not changes to replay.
- Re-upload each file from `files/` through the upload path, so it is sealed with the new record's data key and
  checked again. File ids change, since they are keyed per record. Rewrite every note's reference to the new id.
- Leave connections, tokens and passkeys out, and ask for secret values again by the names in `secrets.jsonl`.
- Rebuild the search index from the restored notes and files.
- Be drilled quarterly on a fixture record in staging, and meet the targets in
  [Residency and backups](../internals/07_security.md#residency-and-backups).
