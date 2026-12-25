# Profiles and drift checks

Kipi checks your LinkedIn, X, GitHub and Google Scholar profiles against your record and tells you where they disagree, with your record's text ready to paste.

## Add a profile

A profile is a note in `profiles/` that names the site (`linkedin`, `x`, `github` or `scholar`), the profile's link, and what it should say: `name`, `headline`, `about` and `location`. Ask your Claude to add one, or add the note in your [local copy](./local-copy.md).

Kipi reads a new profile once. After that, it reads again only when you change the link or click **Check now**, in the overview's Profile group or on the profile's page. A check costs money, so a profile read in the last day keeps that answer. A profile that couldn't be read, or isn't shown to be yours yet, is read again at once.

## Prove a profile is yours

For LinkedIn and X, Kipi compares nothing until the profile shows it's yours. Until then, the profile's page says "Not shown to be yours yet" with a code such as `kipi-3f8a2c1d`.

1. Copy the code. It's tied to that profile note.
2. Paste it anywhere in your LinkedIn about section or your X bio.
3. Click **Check now**.

Once the code has shown at that link, the profile stays yours there and you can remove the code. Google Scholar needs no code, since Kipi searches it for your papers, not for a person.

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

## Surfaces

- **Site and phone**: Flags on **Data** and the profile's page, **Check now**, and **Copy**.
- **Laptop**: Profiles sync to your local copy, and your Claude sees the same flags there from the last check.
- **Agents**: Your Claude sees each flag with the text to paste. It can add a profile, which Kipi reads once, but it can't ask for another check, since checks cost money.
- **Browser extension**: No part.
