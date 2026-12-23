# Connectors

A connector reads an outside source (GitHub, a DOI registry, ORCID, a public profile, a saved page) and may only
propose notes and refresh its own `synced:` block ([contract §3](./01_contract.md#3-who-may-change-what)). Each one
is split in two: the server does the outside I/O in
[`apps/worker/src/connectors`](../../apps/worker/src/connectors), and the record decides what the answer does, with
no I/O, in `packages/base/src` ([`github.ts`](../../packages/base/src/github.ts),
[`papers.ts`](../../packages/base/src/papers.ts), [`orcid.ts`](../../packages/base/src/orcid.ts),
[`profiles.ts`](../../packages/base/src/profiles.ts), [`links.ts`](../../packages/base/src/links.ts)). User-visible
behaviour is in the user guides: [projects](../user/projects.md), [papers](../user/papers.md),
[profiles](../user/profiles.md) and [links](../user/links.md).

## One write path for every connector

- **A connector is not a connection.** Its changes are recorded under its own principal (`connector:github`,
  `connector:doi`, ...), which no grant can raise. New notes are always proposals at the floor.
- **Only its own block, key by key.** The one direct write is the note's `synced:` block, through the mutation
  path, setting only the keys that changed. A sweep that finds nothing new writes nothing.
- **The approval list still binds.** A block value the person verified changes only with their passkey, so the
  connector's write is refused and its job fails. DOI lookups and link checks then wait a week, and a profile waits
  until the person asks again. This is why review never offers `synced:` fields for Correct: one tap would hold
  every later refresh for a passkey.
- **Results install only at the job's revision.** An edit while a read is out drops the result, and the note is
  read again for its new revision (the jobs outbox in [Architecture](./02_architecture.md)).
- **A failed read is not an answer.** A registry error on a DOI lookup fails the job, so the block keeps what it
  said. A profile or page that can't be read (blocked, an error, no credential on the stage) is written as
  `unchecked` with why, never as an empty answer, and detectors compare nothing from it.
- **No is remembered.** Each connector records what it proposed (`github_repos`, `orcid_works` in the record's
  store), so a rejected proposal or a deleted note is never proposed again. This can't be derived from notes: a
  deleted note leaves nothing to compare against.
- **Nothing about the person leaves in a request.** Outside services get the DOI, URL or title they need and a
  generic client name, never the person's details. Laptops never call a connector; they get the blocks through
  sync, and the same detectors in `packages/core` run on their copy.

## GitHub

- **The installation proves nothing, the person's sign-in does.** An installation feeds a record only after the
  signed-in person's own GitHub sign-in shows they can reach it. The install link carries a `state` bound to that
  person, so a link someone else started can't attach their installation. No webhook or URL ever names a record.
- **Organization installs read only what the member can see.** A member's link reads only the repos GitHub says
  their sign-in can see there, checked again on every daily sweep. A repo they gain arrives at the next sweep, one
  they lose stops updating, and a refused sign-in (revoked, or six months unused) reads nothing. A webhook reaches
  a member's link only for repos their sign-in last saw. How the kept sign-in is sealed is in
  [Security](./07_security.md).
- **A repo is its `repo_id`.** GitHub's node id survives renames and transfers, so those change the block, never
  which note it belongs to. A deleted repo keeps its last block, marked `archived: true`.
- **Privacy follows the repo.** A private repo's project is proposed sensitive. A repo that turns private while its
  project is normal is not written into the block, which agents without the sensitive scope could read. The
  connector proposes making the project sensitive, once, and the block catches up when the person accepts.
- **Accepting catches up.** The latest block is kept for every repo, so a project accepted after its repo changed
  gets what GitHub said last, even if no later sweep reports the change again.

Source: [`connectors/github.ts`](../../apps/worker/src/connectors/github.ts),
[`github.ts`](../../packages/base/src/github.ts).

## DOI lookups

- **Weekly, and never in a loop.** A paper is looked up when its DOI was never looked up, a week after the last
  lookup, when its block was filled for another DOI, or when the linked ORCID iD changed since. A failed lookup
  waits a week like a successful one.
- **Only the DOI goes out.** Crossref answers for the paper and OpenAlex for its citation count. OpenAlex not
  knowing a DOI yet leaves the count out. Crossref not knowing it marks the block `missing`.
- **Authors' iDs are matched, never kept.** The registry's ORCID iDs for each author are compared with the linked
  iD and dropped.

Source: [`connectors/doi.ts`](../../apps/worker/src/connectors/doi.ts), [`papers.ts`](../../packages/base/src/papers.ts).

## ORCID

- **The iD comes only from ORCID's answer.** It is read from the ID token ORCID's token endpoint hands the server
  directly, checked to be ORCID's and for this client. Nothing the person or an agent typed can set it, and no tool
  links an iD. Off prod, the connector uses ORCID's sandbox.
- **Author position only on a unique iD match.** A paper's block gets `position` only when exactly one listed
  author carries the linked iD. A name never stands in for an iD: two people share names, and a wrong position on
  an application is worse than none. The person's own `position` field wins over the block.
- **Linking or unlinking looks every paper up again.** Positions follow the iD, so the change of iD makes every
  paper due at once.
- **A work is known by its put-code or its DOI.** Either one seen before means proposed before, so a work that
  gains a DOI after the person turned it down stays turned down.

Source: [`connectors/orcid.ts`](../../apps/worker/src/connectors/orcid.ts),
[`orcid.ts`](../../packages/base/src/orcid.ts).

## Company projects

A project a member keeps from a company ([contract §3](./01_contract.md#companies)) follows the connector rules, with
another record as its source.

- **Every member's record is told of a change, and only one that kept the project does anything.** So neither the
  company nor the shared database holds who kept what. The list of members is read when the change is sent, which is
  what ends it for someone who left.
- **One proposal at a time.** It holds what changed since the person last decided, in place of the one still waiting. A
  change they turned down isn't offered again with the next one.
- **The note has no `synced:` block.** That would be a write nobody accepted.
- **A revision is taken once, and an older one never,** since a change can be sent twice or out of order.

Source: [`kept.ts`](../../packages/base/src/kept.ts), `tell` in [`companies.ts`](../../apps/worker/src/companies.ts).

## Drift checks

- **Paid reads start only from the person.** A profile is read once at each link. After that only the person's
  Check now reads it, and a read under a day old answers again. A read that came back unchecked or unowned, or a
  Scholar read over different papers, is read again at once, since neither is a paid answer worth keeping. Agents
  can add profiles but have no way to ask for another read. Reads go through treg
  ([Services](../operations/01_services.md)).
- **Ownership codes before a profile counts.** For LinkedIn and X, the profile's text must contain `kipi-` and the
  end of the Profile note's id ([`ownershipCode`](../../packages/core/src/profiles.ts)). The code is tied to the
  note, so nobody can make someone else's profile count in their record. Nothing from an unowned read is kept, since
  it may be someone else's. Once the code has shown at a link, the profile stays owned there. Google Scholar needs no
  code: it is searched for the record's paper titles, not for a person.
- **Sensitive titles never leave, and stored titles are hashes.** Scholar is never searched for a sensitive paper.
  The Profile keeps a hash of each title searched, not the title, so a paper made sensitive later leaves nothing
  readable on a normal note. A paper made sensitive or deleted while the search was out drops out of the answer, and
  a paper retitled since is not judged by the old search.

Source: [`connectors/profiles.ts`](../../apps/worker/src/connectors/profiles.ts),
[`profiles.ts`](../../packages/base/src/profiles.ts), [`core/profiles.ts`](../../packages/core/src/profiles.ts).

## Saved links

- **A link is "gone" only on 404 or 410.** A refusal, a server error or no answer is `unchecked` with why, so a
  site that turns robots away is never called dead.
- **The first read pays, later reads are free.** The page's text and a PDF snapshot are taken only on the first read
  at an address. After that the weekly check reads only the status, never the body. A sensitive note's address never
  goes to treg, only to the server's own fetch and the headless browser that prints the snapshot.
- **The snapshot is the person's file, not the connector's claim.** It goes into file storage like an upload, with a
  sidecar that starts sensitive and unclassified with no `kind`: a kind set by anyone but the person would read as
  their confirmation of what the file is. The upload is rolled back if the link's mutation doesn't land.
- **Flags need an open application.** The `dead` check fires only when an open application relies on the link,
  through the link's `for` or a requirement that checks for a Link. Anything else is a bookmark.

Source: [`connectors/links.ts`](../../apps/worker/src/connectors/links.ts),
[`links.ts`](../../packages/base/src/links.ts).

See the [glossary](./00_glossary.md) for connector, synced block and proposal.
