# Customization

Your preferences live as notes in your record, so they sync, keep their history and travel with an export. You or your Claude edit them like any note.

## Settings notes

Each settings note sits in `settings/` and has a kind:

| Note          | What it holds                                                               |
| ------------- | --------------------------------------------------------------------------- |
| `agents.md`   | House rules for every agent: names, tone, what never to claim.              |
| `glossary.md` | Your words, such as "CGPA = GPA" or "NTU = Northvale Technical University". |
| `views.md`    | How you want the overview grouped, saved filters, collections, pins.        |
| `review.md`   | Review cadence, which checks matter to you, how many questions at once.     |
| `outputs.md`  | CV template, spelling, date style, page limits, photo by country.           |

Your Claude reads all of them when it starts and follows them. Kipi itself applies only the glossary, to search. The others are instructions for your agents.

Settings never grant access. What an agent may see or change is set in **Account** and changes only with your approval. See [Connect an agent](./connect-an-agent.md).

## Teach Kipi your words

Put your words in the glossary's `terms`. Each maps a word to what it also means, as one value or a list:

```yaml
terms:
  NTU: Northvale Technical University
  GPA: [CGPA]
```

Search reads each pair both ways, so a search for "CGPA" also finds notes that say "GPA".

## Describe yourself

`me.md` is who you are in your own words. Kipi never writes it. When your Claude reads it, Kipi puts a short summary of your record before it: your current items of each type and your open applications, each linking to its note. The summary is built fresh each time from what that connection may see, so it never goes stale. A connection without sensitive access never sees your scores there.

## Organize your record

> Note: Organize needs an agent at **write** level with access to your whole record, and the site has no control yet to raise a connection to **write**. Until it does, Kipi refuses organize runs.

Kipi runs no generative model, so your Claude makes the plan. Ask it to organize your record, and it proposes the types to add or change and the notes to convert or move:

```text
Get my record ready for backend jobs in Berlin, and organize the projects.
```

Kipi checks the plan and shows it to you as one approval. Approve it with your passkey, and Kipi applies it as one run. Moved notes keep every link that points to them. Views, glossary words and collections are settings notes, which your Claude edits directly.

After the run, Kipi tests search on what changed: for each note the run placed or retyped, up to **20**, it searches for the note's type and title and expects that note in the first 8 results. Your Claude tells you about any miss and offers to undo the run.

Background filing can't organize, since nobody is there to approve the plan.

## Undo a run

Ask your Claude to undo the run by its id (the run's answer names it, such as `r_311`). Undo needs an agent with access to your whole record, not one limited to selected notes. Kipi reverses each change in the run, type changes included. A field someone changed since the run becomes a conflict for you to choose, instead of being overwritten. Your other edits stay. Undoing an organize run asks for your passkey.

## Surfaces

- **Site and phone**: Settings notes open and edit like any note. Approvals for organize and undo open on the site.
- **Laptop**: Settings notes sync to your local copy as files you can edit.
- **Agents**: Your Claude reads the settings, plans organize runs and undoes them.
- **Browser extension**: No part.
