# Profiles and drift checks

Kipi checks your profiles, and any web page about you, against your record. It tells you where they disagree, with your record's text ready to paste.

## Add a profile

A profile is a note in `profiles/` that names the site, the profile's link, and what it should say: `name`, `headline`, `about` and `location`.

| `site`                                                                             | What it is                                                    | What Kipi compares                                    |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------- |
| `linkedin`                                                                         | LinkedIn                                                      | Name, headline, about, location                       |
| `x`                                                                                | X                                                             | Name and bio                                          |
| `github`                                                                           | GitHub                                                        | Name, bio, location                                   |
| `orcid`                                                                            | ORCID                                                         | Name, biography, and your papers                      |
| `scholar`                                                                          | Google Scholar                                                | Your papers                                           |
| `page`                                                                             | Any public page: your website, a team page, a hosted CV       | Whether the page shows each value                     |
| `other`                                                                            | A site that blocks programs, like ResearchGate or IEEE Xplore | Nothing: you compare it, and Kipi reminds you when to |
| Ask your Claude to add one, or add the note in your [local copy](./local-copy.md). |

Kipi reads a new profile once. After that, it reads again only when you change the link or click **Check now**, in the overview's Profile group or on the profile's page. LinkedIn, X and Google Scholar checks cost money, so a profile read in the last day keeps that answer. A profile that couldn't be read, or isn't shown to be yours yet, is read again at once.

## Prove a profile is yours

For LinkedIn, X and ORCID, Kipi compares nothing until the profile shows it's yours. Until then, the profile's page says "Not shown to be yours yet" with a code such as `kipi-3f8a2c1d`.

1. Copy the code. It's tied to that profile note.
2. Paste it anywhere in your LinkedIn about section, your X bio or your ORCID biography.
3. Click **Check now**.

Once the code has shown at that link, the profile stays yours there and you can remove the code. An ORCID iD you linked on your account page needs no code. Google Scholar needs none either, since Kipi searches it for your papers, not for a person.

## Read the results

Each field that differs is a **Looks wrong** flag on your [record](./review.md) and the profile's page. It names the field and what the site says, with your record's text and a **Copy** button:

```text
headline: LinkedIn says "BSc student at Northvale"   Paste: MSc Informatics applicant · ...
```

A profile Kipi couldn't read (blocked, not found, or checks not set up) says why. Nothing from that read is compared, so a failed read never shows as drift.

## GitHub

Kipi reads your GitHub profile from the account you [connect](./projects.md#connect-github), so it needs no code. It's free and read once a day, so **Check now** leaves it out. Your follower count is kept with the profile.

## Google Scholar

A Google Scholar profile checks up to **20** of your papers by title. Sensitive papers are never searched. A paper listed with a different year ("Google Scholar says 2025; the record says 2026"), or not listed at all, is flagged, with the year or the citation to paste.

## ORCID

An ORCID profile is also checked for every paper in your record except sensitive ones. A paper it doesn't list is flagged with its DOI to paste, which ORCID uses to bring it in.

## Any page about you

Use `page` for your own website, your page on a company's site, or a CV hosted somewhere public. Kipi looks for each value in the page's text, whatever its spacing or punctuation, and flags the ones the page doesn't show. Give it only values that should be there word for word.

Kipi also flags a page that says something your [`never` list](./customization.md#words-never-to-write-about-you) rules out, such as an old certification claim.

A page that is empty until its scripts run can't be read, and says so. Nothing is flagged as wrong from it.

## Sites Kipi can't read

ResearchGate, IEEE Xplore and some others refuse to be read by a program. Add those with `site: other` and a title. The note asks you to open the site, compare it, and press **It's right** on the note. It asks again after **90 days**.

## Surfaces

- **Site and phone**: Flags on **Home** and the profile's page, **Check now**, and **Copy**.
- **Laptop**: Profiles sync to your local copy, and your Claude sees the same flags there from the last check.
- **Agents**: Your Claude sees each flag with the text to paste. It can add a profile, which Kipi reads once, but it can't ask for another check, since checks cost money.
- **Browser extension**: No part.
