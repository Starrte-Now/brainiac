# Projects, profiles and links

Projects come in from GitHub, profiles are checked for drift, and useful links are saved with snapshots. Connectors propose new notes; they may refresh only their own `synced:` block directly.

| Phase | Source                                                                  | How                                                                                                                       | Brings in                                                  |
| ----- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| M2    | **GitHub**                                                              | Our GitHub App on the repos you pick; webhooks + a daily ETag sweep                                                       | Repos, stars, language, archived, last push                |
| M2    | **DOIs**                                                                | Crossref and OpenAlex (free, no key), looked up again weekly                                                              | Title, venue, date, authors, citations                     |
| M2    | **ORCID**                                                               | ORCID sign-in (OpenID Connect), once                                                                                      | A verified iD, your works, your author position            |
| M1    | **LinkedIn**                                                            | Your data export zip, through `brainiac import` (see [Onboarding](../onboarding.md#what-scan-and-import-do))              | Positions, education, skills, certifications               |
| M3    | **Drift checks**                                                        | Through treg: `linkedin.user.profile`, `x.user.profile`, `google.serp.scholar` (your own public profiles, started by you) | "LinkedIn says 2025, record says 2026", with text to paste |
| later | Kaggle, LeetCode, Hugging Face, npm, app stores, Credly, Devpost, blogs | Public APIs or treg                                                                                                       | Ranks, packages, apps, certificates, talks                 |

```
# facts/projects/library-seat-finder.md (excerpt)
role: "Lead developer (team of 3)"            # yours; connectors never touch these
summary: "Cut time spent looking for a seat from 14 to 6 minutes."
sources: [{id: analytics, resource: ../../documents/seat-analytics-2025.md, fields: [summary]}]
synced: {repo_id: R_kgDOJx..., repo: nadia-karim/library-seat-finder, url: "https://github.com/nadia-karim/library-seat-finder", stars: 214, language: TypeScript, archived: false, private: false, pushed: 2026-11-14}
```

### Personal contributions and results

Keep decisions and reasons in the Project's `## Progress`. For each contribution or outcome, use one
held `ProjectClaim` in `facts/projects/claims/`. Link `project` to that Project and `source` to the dated
note behind this claim. Both store note IDs so a move keeps the link and a private filename stays private.
On the site choose the notes by path. In Markdown use their IDs. An agent can use `link` on create and
query ProjectClaim by project ID, then get the claim and its source. A link alone does not verify a claim.

For example, “The team shipped BusKoi” belongs in the summary. “I built the map view” is a personal claim.
The team's March figure is a separate claim, cited as `<claim-id>#value@<rev>`. Include the unit and period
and, for a percentage, what it is a percentage of. Leave a missing source empty and use `unknown` when
attribution is unclear. Review flags both gaps. Correct checks just that claim. Changing its evidence or
values retires its check through the usual approval flow.

### Connectors

- **GitHub** (`apps/worker/src/connectors/github.ts` reads GitHub; `packages/base/src/github.ts` decides): you
  install the App from the account page and pick repos on GitHub's own page. The installation is linked to your
  record only after your GitHub sign-in shows you can reach it. One on your own account reads in whole. On an
  organization's, a member may not see every repo, so your link reads only the repos GitHub says your sign-in can
  see there; the sweep renews that sign-in and checks again each day, so a repo you're given arrives the next day
  and one you lose stops updating. If GitHub refuses the sign-in (you revoked the App, or six months unused), the
  link reads nothing and the account page asks you to connect again; it also lists the organization repos read
  in. Each repo is proposed once as a `Project` (the
  built-in type, unless your manifest has its own); a private repo's project is **sensitive**, so agents see it
  only with the sensitive scope. If the repo turns private later, the block stops updating and a proposal asks to make the project sensitive. Once you accept, the connector keeps `synced:` current from Repository and Star
  webhooks and a daily sweep that sends each page's ETag, so an unchanged installation costs no rate
  limit. It writes only keys that changed, so a quiet day writes nothing. A repo is matched by `repo_id`, so a
  rename or transfer updates the block; a deleted repo keeps its snapshot with `archived: true`. A project accepted
  after its repo changed catches up to what GitHub said last. A rejected
  proposal or a deleted project is never proposed again. Disconnecting on the account page stops the reading;
  your projects stay. Laptops get projects through sync; agents read and query them like any note; the
  extension has no part in it.
- **Papers**: a Paper note (a built-in type, unless your manifest has its own) with a `doi` gets a `synced:` block
  (title, venue, published, authors, citations, checked), refreshed weekly; a DOI no registry knows says
  `missing: true`. Which author you are is your own `position` field, asked until it is set, unless your ORCID iD
  answers it: then the block has `position` too, and the headline shows it until you set your own.
- **ORCID** (`apps/worker/src/connectors/orcid.ts` signs in and reads works; `packages/base/src/orcid.ts`
  decides): **Link your ORCID iD** on the account page signs you in to ORCID (the sandbox, off prod), asking only
  who you are. The iD is the one in ORCID's own answer, never one you or an agent typed, and the record keeps it.
  A paper's block gets `position` only when exactly one of the authors Crossref lists carries that iD
  (`author[].ORCID`); a name never stands in for it, so without an iD match the position stays empty. Linking or
  unlinking looks every paper up again at once. Each of your public works that is a paper (articles, conference
  papers and posters, preprints, books and chapters, theses, reports) and that the record doesn't have (no paper
  with its DOI, or for one without a DOI, its title) is proposed once as a Paper with its title and DOI, and the
  DOI lookup fills the rest after you accept. A work you turn down, or whose paper you delete, is never proposed
  again. **Link again** reads works added since; **Unlink** forgets the iD and keeps the papers. Laptops get papers
  through sync; agents see the proposals and the positions like any note, but can't link an iD; the extension has
  no part in it.
- **Drift checks** (`packages/core/src/profiles.ts` compares; `packages/base/src/profiles.ts` decides when to read;
  `apps/worker/src/connectors/profiles.ts` reads through treg): a `Profile` note in `profiles/` names a site
  (`linkedin`, `x` or `scholar`), its `url`, and what it should say (`name`, `headline`, `about`, `location`). A new
  profile, or a new link, is read once; after that only **Check now** (on the overview's Profile group or the
  profile's page) reads again, and a profile read less than a day ago keeps its answer. What the site showed goes in
  the note's `synced:` block, written as `connector:profiles`. Each field that differs is a "looks wrong" check
  naming the field, what the site says, and the record's text to paste (`LinkedIn says "BSc student at
  Northvale"`, paste `MSc Informatics applicant · ...`). Google Scholar is searched for your papers' titles, never a
  sensitive paper's (at most `SCHOLAR_PAPERS`): a different year (`Google Scholar says 2025; the record says 2026`) or a paper it
  doesn't list is drift, with the year or the citation to paste. A read that fails (blocked, not found, no treg
  token) says `unchecked` and why, and nothing from it is compared. Agents read drift through `query` with
  `type: "Check"` (each with `paste`) and can add profiles, but never start a paid re-check; the laptop shows the
  same checks from its copy; the extension has no part in it.
- **Ownership is verified** before a profile counts (a sign-in for GitHub and ORCID, a code in your bio for LinkedIn and X; not built yet: a `rel="me"` link), and private-repo projects default to private. For LinkedIn and X it is a code (`brainiac-` and the end of the note's id) anywhere in the profile's text: until it shows up, nothing the profile says is kept, since it may be someone else's. Once shown at a link, the profile stays yours there, so the code can come out. Google Scholar needs none: it is searched for your own papers, not for a person.
- **Links** (`packages/base/src/links.ts` decides when to read; `apps/worker/src/connectors/links.ts` reads): a
  `Link` note in `links/` names a page's `url`, and `for` the application that relies on it, if one does. An agent
  files one from what you saved (the extension, the phone, the CLI or MCP `add`), or adds it itself. The first read
  at an address takes the page's title and the start of its text through treg `web.extract` (never for a sensitive
  note), and a PDF snapshot through Browser Rendering, the evidence of what the page said when you saved it. The
  snapshot goes into the vault like any upload, with a sidecar note in `documents/` that starts sensitive and
  unclassified until you say what it is, and the link's `synced:` block names that note. After that the page is only
  checked for being there, weekly, which costs nothing: only a 404 or a 410 says it is gone; a refusal, a server
  error or no answer says `unchecked` and why, so a site that turns robots away is never called dead. When an open
  application relies on a link (its own `for`, or a requirement `check: {type: Link}`) that is gone, the link is
  flagged "looks wrong" with the application named (`Gone (404) when checked 2026-11-22, and TUM MSc Informatics,
  Winter 2027 relies on it`); one that couldn't be checked says so. A link nothing open relies on is only your
  bookmark, and is never flagged. Agents see the flag through `query` with `type: "Check"`; the laptop shows it
  from its copy; the extension has no part in the check.
