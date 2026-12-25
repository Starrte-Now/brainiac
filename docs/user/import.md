# Import your record

Bring in what you already have: a LinkedIn export, an OKF vault, or a CV. Notes you import arrive as proposals you review, whatever your agent's level. Text that needs filing goes straight to your inbox.

## Upload on the site

Drop a file on the site, or choose one. It lands in **Unorganized** as a sensitive document note, not in your inbox, so "file my inbox" doesn't pick it up. An agent with sensitive access can read a cleared file's text, propose notes from it, and move the document where it belongs. The site doesn't unpack a LinkedIn zip: import those from a laptop.

Every upload starts unclassified, and no agent sees its text until you confirm what kind of file it is. Photos and scans reach your agent only when you let it see them ([Privacy and approvals](./privacy.md#files-and-scans)).

## Scan and import from a laptop

`kipi scan` reads files on your laptop and prints what each one becomes. Nothing leaves the laptop. `kipi import` then reads the files the last scan named again and sends them, so a file you changed since the preview sends its new contents.

```sh
kipi scan ~/CV.pdf ~/linkedin-export.zip   # preview only
kipi import                                # send the files the scan named
kipi import --vault ~/notes                # import an OKF vault folder
```

- **Duplicates are skipped**: A note the record already has is left out. Kipi matches the type's key first (a role's org, title, and start) and the title only when the type has no key. Importing twice changes nothing.
- **Disagreements are named**: When a skipped copy differs from the record (a CGPA of 3.71 in one file and 3.74 in another), the import names the fields that differ and picks neither.
- **Inbox text isn't taken twice**: Text your agent already filed from the inbox is skipped for **30 days**.
- **Size limit**: A note or CV longer than 200,000 characters is left out with that reason. The rest is imported.
- **IDs stay off the import**: Text that prints an ID or account number in a form the checks recognize (a passport's machine-readable zone, an IBAN, a labeled ID number) is never sent. Upload that file on the site, where it goes into the vault. An unlabeled number can slip past the checks.
- **Your synced folder is refused**: The folder this laptop keeps in sync is already your record.

`kipi import` needs `kipi login` first ([Install Kipi](./install.md#command-line)), on a connection with record-wide access. A laptop limited to selected notes can't import.

## Accept an import

**Proposals** lists what waits by where it came from, one line each. Press a line to see all of it and accept or reject it alone. **Accept all** takes in everything from that one place, and nothing another agent suggested. **Undo** then takes all of it back with one press, as long as nothing changed since. It deletes at most 5 notes, so a larger import stays. A line that moves a note says where from and where to.

Some changes stay on the page with the reason, for you to decide alone:

- A change to a value you verified, which needs your passkey.
- A change that deletes a note.
- A change to a note that has moved on since. It becomes a conflict for you to pick.
- Changes to notes you already have, past the first **20**. Look at what changed, then accept the rest.

## Import a LinkedIn export

Pass the export's zip or its unzipped folder.

- **Positions** become Roles, and **schools** become Education notes. Education holds grades, so it is sensitive, and importing schools needs a connection with sensitive access.
- **Dates**: They stay as exact as LinkedIn gives them. `Jul 2025` becomes `2025-07`, and a year alone stays a year. The values are unverified until you check them.
- **Missing start**: A position with no start date at all goes to your inbox, and your agent asks you when it began.
- **Everything else you wrote**: Skills, certifications, projects, publications, honors, languages, courses, volunteering, and test scores go to your inbox as text for your agent to file.
- **Never imported or sent**: Connections, messages, and anything else about other people or about LinkedIn itself.

## Import an OKF vault

Pass the folder with `--vault`. Your files stay untouched.

- Each note with a `type` arrives at its own path with its own ID, minus any `verified` mark. Only you verify a value in Kipi. A note whose ID or path is taken or invalid gets a new one.
- Notes in the vault's sensitive areas, and notes holding grades (every Education note, or anything with a CGPA or a grade), arrive sensitive. Without sensitive access they are left out with that reason.
- Notes without a type, files that aren't notes, and anything in `identity/` or `finance/` stay on disk. Upload those on the site.
- Each note is checked against your record's types. Every record starts with Education, Role, and TestScore. A note that doesn't fit comes back with that reason.
- **Other names for the same thing** are read as Kipi's own: a role's `company` is also kept as its `org`, `end: present` becomes `current: true`, a CGPA of `"3.90/4.00"` becomes `3.9` on a scale of `4`, and a Profile that names no site is taken as a note about you.
- While your record has no types of its own, a note of a type it doesn't have (your vault's Decision or Signal) is taken as it is. The site shows it has no schema until your agent gives it one ([Customization](./customization.md)).

## Import a CV

Pass a `.pdf`, `.txt`, or `.md` file. Its text goes to your inbox, and your agent files it when you say "file my inbox" (or run `kipi filing now`). Kipi runs no generative model, so it never guesses roles from your CV's prose.
