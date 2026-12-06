# Laptop sync

`brainiac daemon run` keeps a folder on the person's laptop in sync with their record: notes arrive as markdown
files at their record paths, and a file edited in the folder reaches the record, where the site and their agent see
it. Sensitive notes stay off a device the person hasn't marked as theirs.

## Sub-features

- `sync-down` the record's normal notes appear as files under the vault folder.
- `sync-up` editing a file's front-matter updates the note in the record.
- `sync-sensitive` test scores (sensitive) are not written to the folder.

## How to get to it (user POV)

- `brainiac login --server <origin>`, then `brainiac daemon run --vault <dir>` (or `daemon install` for a login
  service).
- Edit a note's file in that folder with any editor.

## Driving it with the daemon and call.sh

Preconditions:

- Baseline from the index, seeded; tag `verify-sync-<n>`. A scratch `R=$(mktemp -d)` with `$R/vault` created, the
  offline model off, and the daemon started in the background as in the skill's Laptop daemon section, with
  `DAEMON_PID=$!`.

- **Sync down.** `until [ -f "$R/vault/facts/roles/acme-intern-2025.md" ]; do sleep 0.5; done; find "$R/vault"
  -name '*.md'`. The list holds `facts/roles/acme-intern-2025.md`, `facts/papers/swahili-ner-2026.md`,
  `applications/tum-msc-informatics-2027/application.md` and the rest, and nothing under `facts/tests/`.
- **Sync up.** `sed -i '' 's/^title: .*/title: Acme Robotics ML intern (verify edit)/'
  "$R/vault/facts/roles/acme-intern-2025.md"` (GNU sed: `sed -i`). Then `call.sh search '{"text":"verify edit"}'
  --as verify-sync-1` finds `facts/roles/acme-intern-2025.md` with that title within a second or two.
- **Proof.** The `find` listing, the edited file's head, the `search` output, and `$R/daemon.log` (first line
  `Syncing <vault>.`). Copy them to `$EVIDENCE` before cleanup removes `$R`.

## Gotchas

- The vault folder must exist: a missing one fails with `The vault folder ... is gone. Run brainiac repair`.
- Without `search --offline-model off` first, the daemon downloads a 218 MB model into the scratch `HOME`.
- `BRAINIAC_TOKEN` needs a `--cli` token (`brn_...`). With the `/mcp` token (`brd_...`) the daemon still prints
  `Syncing <vault>.` but writes no file and logs no error, so an empty folder after a few seconds means the wrong
  token, not slow sync.
- Each `dev:token --cli` call makes a new laptop connection; mint one per daemon.
