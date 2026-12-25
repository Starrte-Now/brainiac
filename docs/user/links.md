# Saved links

Save the pages your applications depend on, such as a scholarship's rules or a program's requirements. Kipi keeps a PDF snapshot of each page as you saved it, and tells you when a page an application relies on is gone.

## Save a link

Tell your Claude to save a page, or paste the link in chat. It files the page as a note in `links/` with its address, and names the application that relies on it in `for`, if one does. On a laptop, you can also add the note in your [local copy](./local-copy.md).

```text
Save https://www.daad.de/en/scholarships for my DAAD application.
```

## What Kipi keeps

The first time Kipi reads a page at an address, it keeps:

- The page's title and the start of its text. Kipi skips this for a sensitive note.
- A PDF snapshot, the evidence of what the page said when you saved it. The snapshot goes into your files like an upload. Its note starts sensitive with its kind unconfirmed, until you say what it is. See [Privacy and approvals](./privacy.md).

Changing the address reads the page again. A snapshot over 10 MB is left out, and the link is still checked.

## Gone links

After the first read, Kipi checks every week that the page is still there. Only a "not found" or "gone" answer from the site marks a page gone. A site that refuses the check, a server error, or no answer leaves the link unchecked with the reason, so a site that turns away automated visitors is never called dead.

When an open application relies on a gone page, the link is flagged **Looks wrong** on your [record](./review.md), naming the application:

```text
Gone (404) when checked 2026-11-22, and TUM MSc Informatics, Winter 2027 relies on it
```

An application relies on a link when the link's `for` names it, or when one of its requirements checks for a link. A link nothing open relies on is only a bookmark and is never flagged.

## Links in your notes

A web address in a note's fields opens the page. It shows the site's icon and where it goes, such as `nadiakarim/buskoi` for a GitHub project. Point at a link to see its full address and which other notes use it. If you saved the page, you also see its title and the start of its text. Kipi reads all of this from your record, so a site never learns that you looked at a link to it. To change an address, use the pencil beside it.

A web page or a chat you name as a source counts as one, even though it isn't a note in your record.

## Surfaces

- **Site and phone**: Flags on **Data**, and the snapshot in your files.
- **Laptop**: Links sync to your local copy like any note.
- **Agents**: Your Claude saves links, reads them and their text, and sees the flags.
- **Browser extension**: Doesn't save links yet.
