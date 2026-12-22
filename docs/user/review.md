# Overview and review

The overview shows one line for every item in your record, marked with how far you can trust it. Review mode walks you through the items that need you, one at a time, worst first.

## Read the overview

The overview groups items by type. Each line is the item's headline (for example "BSc CSE · Northvale · CGPA 3.71") with a mark:

| Mark                                          | Meaning                                                        |
| --------------------------------------------- | -------------------------------------------------------------- |
| **Checked**                                   | You marked the shown values correct at this version.           |
| **Looks wrong**                               | A check found something that disagrees. It names the evidence. |
| **Not checked or not proven**                 | Nobody checked it yet, or nothing in your record backs it.     |
| **Checked over a year ago, or expiring soon** | Check it again.                                                |
| **Conflicts with another note**               | Two notes about the same item say different things.            |

The header counts each mark and lists what is waiting for you: approvals, proposals and questions.

Kipi runs these checks itself, with no model, and each flag names the stored values it compared:

- A note against its own document (the transcript says 3.71, the note says 3.74), another note, or one of your [profiles](./profiles.md).
- Impossible values: an end date before its start, or a score above the test's maximum.
- Missing proof, duplicates, and one name spelled two ways.
- A note saved as a plain Fact that looks like a role, paper, degree or another type.
- An item that expires within **60 days**, or before an open application needs it ([documents and expiry](./applications.md#documents-and-expiry)).
- A saved [link](./links.md) that an open application relies on and that is gone.
- A value you checked more than a year ago.

Where your record itself says what a value should be, the flag offers that fix.

## Review items

Click **Review, worst first** on the overview. Review shows conflicts and items that look wrong first, then items an open application uses, then the rest. Items you already checked, and older versions another note replaced, stay out.

| Key | Action            | Effect                                          |
| --- | ----------------- | ----------------------------------------------- |
| `y` | **Correct**       | Marks what is shown as checked at this version. |
| `e` | **Edit**          | Opens the note to change it.                    |
| `f` | **Apply the fix** | Sets the value the check suggests.              |
| `?` | **Not sure**      | Comes back to it later.                         |
| `s` | **Skip**          | Next item, nothing saved.                       |
| `u` | **Undo**          | Puts the last step back.                        |

On a phone, swipe right for **Correct** and left for **Skip**.

Review asks for your passkey on the first change you make. That one check covers your key presses on the next **50** items for **10 minutes**, and Review asks again when either runs out. Review needs a connection, so it opens only while you are online.

From your Claude, ask it to review your record with you. It shows the same items and gives you an approval link instead of a passkey prompt.

## What Correct checks

**Correct** marks the values the item shows, at the note's current version. A later change to one of them needs your approval.

- **Prose notes**: A note with no value fields shows its body, and **Correct** checks the body. From then on, a change to the body needs your approval too.
- **Fields and body**: A note with a checked body that later gains a value field shows both, and **Correct** checks both.
- **Empty notes**: A note with no value fields and no body isn't offered **Correct**. Kipi doesn't check titles.
- **What a connector saw**: The part of a note that GitHub, a DOI lookup or a profile check filled in isn't shown for **Correct**. You can't vouch for another site.
- **Profiles that couldn't be read**: A profile Kipi couldn't read keeps that flag after you mark it correct. You checked what your record says, not what the site shows.

## Competing decisions

Review compares the decisions written in your project notes. A `Decision:` line, or the `## Progress` section, that differs between two projects with the same title asks for your review. Review doesn't decide which statement is true. Projects linked to different GitHub repos are never compared.

- **Open** the other note to compare the two.
- **Edit** to correct the one in front of you.
- **Not sure** to come back later.
- **Keep this one and mark the other superseded** keeps the other note as history. **Undo** takes that decision back.

A matching open question shows **Answer existing question**, and a pending change to either note links to **Proposals**. A settings or preference note dated over a year ago that nobody checked is flagged with "Is it still current?".

## Tidy your record

Over months, agents save notes in the wrong place. A paper saved as a plain Fact is missing when you ask for all your papers.

1. Kipi flags these notes as it goes. When five or more are misfiled or saved twice, the weekly email says how many.
2. Ask your Claude to **"Tidy my record"**. It reads each flagged note and shows you one plan.
3. Approve the plan with your passkey. Nothing moves before that.
4. Kipi then asks itself questions about the moved notes, before and after, and your Claude tells you if any got harder to find. One **undo** puts everything back.

If a flagged note really is a plain Fact, mark it **Correct** in Review and the flag goes away.

## Laptop and offline

Kipi runs the same checks everywhere, so the site, your Claude and your laptop copy flag the same items. On a laptop, your Claude reads the checks from the [local copy](./local-copy.md), offline too. Offline, it sees only what that copy holds, and proposals wait until you reconnect.
