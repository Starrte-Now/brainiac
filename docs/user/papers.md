# Papers

Give a paper its DOI and Kipi fills in the title, venue, date, authors and citation count from the public registries. Link your ORCID iD to bring in your works and to show which author you are.

## Add a paper

A paper is a note in `facts/papers/` with a `doi`. Ask your Claude to add one, accept one that [ORCID](#link-your-orcid-id) proposed, or add the note in your [local copy](./local-copy.md). Any DOI form works: `10.5555/12345678`, `doi:10.5555/12345678`, or a doi.org link.

Kipi looks the DOI up and fills in what the registries say. It looks again every week, so the citation count stays current. Everything else on the note stays yours, and a value you marked correct changes only with your approval.

- **Unknown DOI**: A DOI no registry knows (a typo, or not registered yet) is marked missing. Fix the DOI and Kipi looks again at once.
- **Which author you are**: Your own `position` field (1 for the first author). Kipi asks for it until you set it. If your linked ORCID iD answers it, the paper's headline shows that position until you set your own.

## Link your ORCID iD

1. Open **Account → ORCID** and click **Link your ORCID iD**.
2. Sign in to ORCID and allow Kipi to know who you are. Kipi asks for nothing more.
3. Each of your public works that isn't in your record yet arrives in **Needs you** as a paper for you to accept.

Kipi takes your iD only from ORCID's own answer, never from something typed.

- **Which works**: Articles, conference papers and posters, preprints, books and chapters, theses and reports. Datasets, software and talks are left out.
- **Already in your record**: A work is skipped when a paper with its DOI exists, or, for a work with no DOI, a paper with its title.
- **Saying no**: A work you turn down, or whose paper you delete, is never proposed again.
- **Author position**: A paper shows which author you are only when exactly one of its listed authors carries your iD. Kipi never matches by name, since two people can share one.
- **New works**: Click **Link again to bring in new works**.
- **Unlink**: Kipi forgets the iD. Your papers stay, without the author positions the iD gave them.

## Surfaces

- **Site and phone**: Link and unlink ORCID, accept proposals.
- **Laptop**: Papers sync to your local copy like any note.
- **Agents**: Your Claude reads and searches papers like any note. Agents can't link an ORCID iD.
- **Browser extension**: No part.

Google Scholar checks for your papers are part of [Profiles](./profiles.md#google-scholar).

## Troubleshooting

- **"ORCID wasn't linked: you didn't allow it on ORCID"**: Start again and allow access on ORCID's page.
- **"That didn't link"**: Start again from **Link your ORCID iD**.
- **No author position**: The registry lists no ORCID iD for you on that paper. Set `position` yourself.
