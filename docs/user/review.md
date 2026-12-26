# Needs you, Home and review

**Needs you** counts everything waiting for your answer, on every page, and takes you through it one at a time. **Home** lists everything you've kept, marked with how far you can trust it. Review walks you through the items that need you, worst first.

## Needs you

Approvals, proposals and questions come first, because someone is waiting on them. Then comes review. Each screen says how many more there are.

- **Later** puts one off. It comes back with **Show what you put off**, and the next time you open Kipi.
- The number beside **Needs you** counts what can't go on without you: approvals, proposals, questions, edits your record turned down, company invites, and decisions waiting for you as a company's owner. It changes as things arrive.
- Files to sort and values to check aren't counted, because they can always wait. With nothing waiting, the page says **Nothing needs you.**
- The links along the top open one kind at a time, such as all your **Proposals**. **Values to check** lists them all, worst first, each with everything its circle vouches for. Press the circle when the line is right, and again to take it back. Press the name for its card, with the proof beside it. What looks wrong has **Look** instead of a circle, because it needs its card. **Home** shows the first thing waiting, and **Files** shows it with the same links.

## Read your record

**Home** asks what you need. Press the question, or `⌘K`, to find anything.

- **Ready to copy**: Up to three facts sit under it, each with **Copy**. The numbers your open applications ask for come first, then your other scores and grades, newest first, and your next deadline. One you've replaced is never offered.
- **The shelves**: Your record is on up to five: **Applying to**, **Study**, **Work**, **You** and **Everything else**. Press one to see a few of its items, anything that looks wrong first. The kinds under them each open a page with every item of that kind. The shelf you opened last stays open.
- **Timeline**: At the foot of **Home**, **a timeline** lays your record out in years: a bar for each degree or role, a point for each test, paper or award, and a flag for each deadline ahead. A role with no end date shows only as its first day, unless its note says it's current. It's offered once two items have dates. On a phone it shows one year at a time: swipe or use the arrows for another, and press **Name all** to list its papers, awards and tests.
- **Folders**: Beside it, **folders** shows the same notes as your files are kept.

On a kind's page and the timeline, press an item and it opens beside the list, where you can read and change it. Press another to see that one, or use `j` and `k` to go through them. `Esc` or Back closes it, and **Open full page** gives it the whole window. On a phone, and from a shelf, it opens as its own page.

On a wide screen, the page that proves an item shows beside a kind's list as you point at it. An item with no page shows what its note says.

Each line is the item's name, its details and its value. A long name is cut to one line: point at it to read the whole of it. Only what needs you has a mark. When a kind has nothing left to check, its page says **all checked**.

| Mark                                          | Meaning                                                        |
| --------------------------------------------- | -------------------------------------------------------------- |
| **No mark**                                   | You marked the shown values correct at this version.           |
| **Looks wrong**                               | A check found something that disagrees. It names the evidence. |
| **Not checked or not proven**                 | Nobody checked it yet, or nothing in your record backs it.     |
| **Checked over a year ago, or expiring soon** | Check it again.                                                |
| **Conflicts with another note**               | Two notes about the same item say different things.            |

When something looks wrong or two notes disagree, a line on **Home** says so and leads to it.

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

Open **Needs you**: **One at a time** for the cards, or **values to check** for the list. Review shows conflicts and items that look wrong first, then items an open application uses, then the rest. Items you already checked, and older versions another note replaced, stay out.

| Key | Action            | Effect                                          |
| --- | ----------------- | ----------------------------------------------- |
| `y` | **Correct**       | Marks what is shown as checked at this version. |
| `e` | **Edit**          | Opens the note to change it.                    |
| `f` | **Apply the fix** | Sets the value the check suggests.              |
| `n` | **Not sure**      | Comes back to it later.                         |
| `s` | **Skip**          | Next item, nothing saved.                       |
| `u` | **Undo**          | Puts the last step back.                        |

To fix the large value where it stands, press it, type the right one and press `Enter`. **Undo** puts it back.

On a phone, swipe right for **Correct** and left for **Skip**.

When a value has a page behind it, such as a PDF of your transcript, the page opens beside the value and the value is highlighted. Kipi highlights only a value the page prints once, so check the line yourself when there's no highlight. A vault document never opens by itself.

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
