# Projects, profiles and links

Projects come in from GitHub, profiles are checked for drift, and useful links are saved with snapshots.
Connectors propose new notes. The only thing a connector writes directly is its own `synced:` block.

| Phase | Source                                                                  | How                                                                                                                       | Brings in                                                  |
| ----- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| M2    | GitHub                                                                  | Our GitHub App on the repos you pick, with webhooks and a daily ETag sweep                                                | Repos, stars, language, archived, last push                |
| M2    | DOIs                                                                    | Crossref and OpenAlex (free, no key), looked up again weekly                                                              | Title, venue, date, authors, citations                     |
| M2    | ORCID                                                                   | ORCID sign-in (OpenID Connect), once                                                                                      | A verified iD, your works, your author position            |
| M1    | LinkedIn                                                                | Your data export zip, through `kipi import` ([Onboarding](../onboarding.md#what-scan-and-import-do))                      | Positions, education, skills, certifications               |
| M3    | Drift checks                                                            | Through treg: `linkedin.user.profile`, `x.user.profile`, `google.serp.scholar` (your own public profiles, started by you) | "LinkedIn says 2025, record says 2026", with text to paste |
| later | Kaggle, LeetCode, Hugging Face, npm, app stores, Credly, Devpost, blogs | Public APIs or treg                                                                                                       | Ranks, packages, apps, certificates, talks                 |

```
# facts/projects/library-seat-finder.md (excerpt)
role: "Lead developer (team of 3)"            # yours; connectors never touch these
summary: "Cut time spent looking for a seat from 14 to 6 minutes."
sources: [{id: analytics, resource: ../../documents/seat-analytics-2025.md, fields: [summary]}]
synced: {repo_id: R_kgDOJx..., repo: nadia-karim/library-seat-finder, url: "https://github.com/nadia-karim/library-seat-finder", stars: 214, language: TypeScript, archived: false, private: false, pushed: 2026-11-14}
```

## Personal contributions and results

Keep decisions and reasons in the Project's `## Progress`. Record each contribution or outcome as one held
`ProjectClaim` in `facts/projects/claims/`. Its `project` links to the Project and its `source` to the dated note
behind the claim. Both store note IDs, so a move keeps the link and a private filename stays private. On the site,
choose the notes by path. In Markdown, use their IDs. An agent can use `link` on create, query ProjectClaim by
project ID, then get the claim and its source. A link alone does not verify a claim.

"The team shipped BusKoi" belongs in the summary. "I built the map view" is a personal claim. The team's March
figure is a separate claim, cited as `<claim-id>#value@<rev>`. Include the unit and period, and for a percentage,
what it is a percentage of. Leave a missing source empty, and use `unknown` when attribution is unclear. Review
flags both gaps. Correct checks just that claim. Changing its evidence or values retires its check through the
usual approval flow.

## Connectors

For every connector below, laptops get the notes through sync and show the same checks from their copy. The
extension has no part. Agents read and
query the notes like any note, and see flags through `query` with `type: "Check"`. `Project` and `Paper` are
built-in types, unless your manifest has its own.

### GitHub

`apps/worker/src/connectors/github.ts` reads GitHub. `packages/base/src/github.ts` decides.

- **Install** the App from the account page and pick repos on GitHub's own page. The installation links to your
  record only after your GitHub sign-in shows you can reach it.
- **Reach**: an installation on your own account reads in whole. On an organization's, your link reads only the
  repos GitHub says your sign-in can see, and the account page lists them. The daily sweep renews that sign-in
  and checks again, so a repo you gain arrives the next day and one you lose stops updating. If GitHub refuses the
  sign-in (you revoked the App, or six months unused), the link reads nothing and the account page asks you to
  connect again.
- **Proposals**: each repo is proposed once as a `Project`. A private repo's project is sensitive, so agents see
  it only with the sensitive scope. If a repo turns private
  later, its block stops updating and a proposal asks to make the project sensitive. A rejected proposal or a
  deleted project is never proposed again.
- **Updates**: once you accept, Repository and Star webhooks and a daily sweep at 03:00 UTC keep `synced:`
  current. The sweep sends each page's ETag, so an unchanged installation costs no rate limit. Only changed keys
  are written, so a quiet day writes nothing. A project accepted after its repo changed catches up to what GitHub
  said last. Repos match by `repo_id`, so a rename or transfer updates the block. A deleted repo keeps its
  snapshot with `archived: true`.
- **Disconnect** on the account page stops the reading. Your projects stay.

### Papers

A Paper note with a `doi` gets a `synced:` block: title,
venue, published, authors, citations and checked. It refreshes weekly. A DOI no registry knows says
`missing: true`. Which author you are is your own `position` field, asked until it is set. If your ORCID iD
answers it, the block has `position` too, and the headline shows it until you set your own.

### ORCID

`apps/worker/src/connectors/orcid.ts` signs in and reads works. `packages/base/src/orcid.ts` decides.

- **Link your ORCID iD** on the account page signs you in to ORCID (the sandbox, off prod), asking only who you
  are. The iD comes from ORCID's own answer, never from what you or an agent typed. The record keeps it.
- **Author position**: a paper's block gets `position` only when exactly one of the authors Crossref lists
  carries that iD (`author[].ORCID`). A name never stands in for the iD, so without an iD match the position
  stays empty. Linking or unlinking looks every paper up again at once.
- **Proposals**: each public work that is a paper (articles, conference papers and posters, preprints, books and
  chapters, theses, reports) and that the record doesn't have is proposed once as a Paper with its title and
  DOI. "Doesn't have" means no paper with its DOI, or for a work without a DOI, none with its title. The DOI
  lookup fills the rest after you accept. A work you turn down, or whose paper you delete, is never proposed
  again.
- **Link again** reads works added since. **Unlink** forgets the iD and keeps the papers.
- Agents can't link an iD.

### Drift checks

`packages/core/src/profiles.ts` compares. `packages/base/src/profiles.ts` decides when to read.
`apps/worker/src/connectors/profiles.ts` reads through treg.

- **Profile notes**: a `Profile` note in `profiles/` names a site (`linkedin`, `x` or `scholar`), its `url`, and
  what it should say (`name`, `headline`, `about`, `location`).
- **When it reads**: a new profile, or a new link, is read once. After that only **Check now** reads again, on
  the overview's Profile group or the profile's page. A profile read less than a day ago keeps its answer.
- **What it reports**: what the site showed goes in the note's `synced:` block, written as `connector:profiles`.
  Each field that differs is a "looks wrong" check naming the field, what the site says, and the record's text to
  paste (`LinkedIn says "BSc student at Northvale"`, paste `MSc Informatics applicant · ...`).
- **Google Scholar** is searched for up to 20 of your papers' titles, never a sensitive paper's. A different year
  (`Google Scholar says 2025; the record says 2026`) or a missing paper is drift, with the year or the citation to
  paste.
- **Failed reads** (blocked, not found, no treg token) say `unchecked` and why, and nothing from them is
  compared.
- **Agents** get `paste` on each drift check and can add profiles, but never start a paid re-check.
- **Ownership is verified** before a profile counts, by a sign-in (GitHub and ORCID) or a code in your bio (LinkedIn and X). Not built yet: a `rel="me"` link. For
  LinkedIn and X the code is `kipi-` plus the end of the note's
  id, anywhere in the profile's text. Until it shows up, nothing the profile says is kept, since the profile may
  be someone else's. Once the code has shown at a link, the profile stays yours there and the code can come out.
  Google Scholar needs no code, since it is searched for your papers, not for a person.

### Links

`packages/base/src/links.ts` decides when to read. `apps/worker/src/connectors/links.ts` reads.

- **Link notes**: a `Link` note in `links/` names a page's `url`, and in `for` the application that relies on it,
  if one does. An agent files one from what you saved (the extension, the phone, the CLI or MCP `add`), or adds
  one itself.
- **First read**: the first read at an address takes the page's title and the start of its text through treg
  `web.extract` (never for a sensitive note). It also takes a PDF snapshot through Browser Rendering, the evidence
  of what the page said when you saved it. The snapshot goes into the vault like any upload, with a sidecar note in
  `documents/` that starts sensitive and unclassified until you say what it is. The link's `synced:` block names
  that note.
- **Weekly check**: after that the page is only checked for being there, weekly, at no cost. Only a 404 or a 410
  says it is gone. A refusal, a server error or no answer says `unchecked` and why, so a site that turns robots
  away is never called dead.
- **Flags**: when an open application relies on a gone link (by the link's own `for`, or a requirement
  `check: {type: Link}`), the link is flagged "looks wrong" with the application named
  (`Gone (404) when checked 2026-11-22, and TUM MSc Informatics, Winter 2027 relies on it`). A link that couldn't
  be checked says so. A link nothing open relies on is only your bookmark and is never flagged.
