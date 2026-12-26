# Needs you, Home and review

**Needs you** has everything waiting for your answer on one page, and its number is on every other. **Home** lists everything you've kept, marked with how far you can trust it.

## Needs you

The page is one list, in the order it matters:

1. **Waiting for your answer**: What can't go on without you. Suggestions are grouped by who sent them, each saying what it would add or change, with **Accept** and **Reject** beside it. Press one to see every value in it. **Accept all** takes everything one sender suggests, and **Undo** takes it back. Changes that need your passkey, questions, edits your record turned down, company invites and decisions waiting for you as a company's owner are here too.
2. **Just arrived**: Files nobody has said what they are.
3. **Used by your applications**: Values an open application relies on that nobody has checked. When something looks wrong, this part is **Worth a look** and says what. Press **It's right** when everything on the line is. **Undo** takes it back. Press the name to see the page that proves it. What looks wrong has **Look** instead, because it takes more than a line.
4. **Check the rest when you like**: Everything else nobody has checked, folded away. Nothing waits on it.

The number beside **Needs you** counts only the first part, and **Home** says the same number. With nothing waiting, the page says **Nothing needs you.** and keeps the last two parts under it. Something that arrives while you're on the page goes under what is there, so nothing moves as you press.

## Read your record

On a phone, **Home** opens with what is going on:

- **The dots**: One for each item you keep, with those of a kind together. Those an agent opened, quoted or changed in the last week are amber. Coming up in a list or a search doesn't count. Hold the disc and your kinds open under it: slide down to one, such as **Papers**, and let go to go there. Its dots stay lit, and the line beside them says how many of them your AI used. Slide back up and let go to stay on **Home**. A tap opens the same list to press. The first time you open **Home**, it shows you how once; touch anything to end that.
- **The sentences**: What is due and what runs out, your newest decision, your projects, work and study, and what your agents used. Kipi fills them in from your items' fields, without an AI, so they work offline. A thin amber line marks a name an agent used. Press a name to open it.

Then **Home** asks what you need. Press the question, or `⌘K`, to find anything.

- **Ready to copy**: Up to three facts sit under it, each with **Copy**. The numbers your open applications ask for come first, then your other scores and grades, newest first, and your next deadline. One you've replaced is never offered.
- **The shelves**: Your record is on up to five: **Applying to**, **Study**, **Work**, **You** and **Everything else**. Press one to see a few of its items, anything that looks wrong first. The kinds under them each open a page with every item of that kind. The shelf you opened last stays open.
- **Timeline**: At the foot of **Home**, **a timeline** lays your record out in years: a bar for each degree or role, a point for each test, paper or award, and a flag for each deadline ahead. A role with no end date shows only as its first day, unless its note says it's current. It's offered once two items have dates. On a phone it shows one year at a time: swipe or use the arrows for another, and press **Name all** to list its papers, awards and tests.
- **Folders**: Beside it, **folders** shows the same notes as your files are kept.

On a kind's page and the timeline, press an item and it opens beside the list, where you can read and change it. Press another to see that one, or use `j` and `k` to go through them. `Esc` or Back closes it, and **Open full page** gives it the whole window. On a phone, and from a shelf, it opens as its own page.

On a wide screen, the page that proves an item shows beside a kind's list as you point at it. An item with no page shows what its note says.

Each line is the item's name, its details and its value. A long name is cut to one line: point at it to read the whole of it. A kind's page says in words how much of it you've checked. Only a line with something to look into has a mark:

| Mark                                          | Meaning                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------ |
| **No mark**                                   | Nothing is wrong with it. The note itself says **Checked** or **Not checked**. |
| **Looks wrong**                               | A check found something that disagrees. It names the evidence.                 |
| **Checked over a year ago, or expiring soon** | Check it again.                                                                |
| **Conflicts with another note**               | Two notes about the same item say different things.                            |

Every note says under its name whether it's checked. When it isn't, **It's right** checks it there.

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

## Check one item at a time

Press an item's name in **Needs you** to open its card. The cards go on from there: conflicts and items that look wrong first, then items an open application uses, then the rest. Items you already checked, and older versions another note replaced, stay out.

| Key | Action            | Effect                                          |
| --- | ----------------- | ----------------------------------------------- |
| `y` | **It's right**    | Marks what is shown as checked at this version. |
| `e` | **Edit**          | Opens the note to change it.                    |
| `f` | **Apply the fix** | Sets the value the check suggests.              |
| `s` | **Later**         | On to the next one, nothing saved.              |
| `u` | **Undo**          | Puts the last step back.                        |

To fix the large value where it stands, press it, type the right one and press `Enter`. **Undo** puts it back.

On a phone, swipe right for **It's right** and left for **Later**.

When a value has a page behind it, such as a PDF of your transcript, the page opens beside the value and the value is highlighted. Kipi highlights only a value the page prints once, so check the line yourself when there's no highlight. A vault document never opens by itself.

Kipi asks for your passkey the first time you say something is right. That one check covers the next **50** items for **10 minutes**, and it asks again when either runs out. Checking needs a connection.

From your Claude, ask it to review your record with you. It shows the same items and gives you an approval link instead of a passkey prompt.

## What "It's right" checks

**It's right** marks the values the item shows, at the note's current version. A later change to one of them needs your approval.

- **Prose notes**: A note with no value fields shows its body, and **It's right** checks the body. From then on, a change to the body needs your approval too.
- **Fields and body**: A note with a checked body that later gains a value field shows both, and **It's right** checks both.
- **Empty notes**: A note with no value fields and no body can't be marked right. Kipi doesn't check titles.
- **What a connector saw**: The part of a note that GitHub, a DOI lookup or a profile check filled in isn't part of it. You can't vouch for another site.
- **Profiles that couldn't be read**: A profile Kipi couldn't read keeps that flag after you mark it correct. You checked what your record says, not what the site shows.

## Competing decisions

Review compares the decisions written in your project notes. A `Decision:` line, or the `## Progress` section, that differs between two projects with the same title asks for your review. Review doesn't decide which statement is true. Projects linked to different GitHub repos are never compared.

- **Open** the other note to compare the two.
- **Edit** to correct the one in front of you.
- **Later** to come back to it.
- **Keep this one and mark the other superseded** keeps the other note as history. **Undo** takes that decision back.

A matching open question shows **Answer existing question**, and a pending change to either note links to **Needs you**. A settings or preference note dated over a year ago that nobody checked is flagged with "Is it still current?".

## Tidy your record

Over months, agents save notes in the wrong place. A paper saved as a plain Fact is missing when you ask for all your papers.

1. Kipi flags these notes as it goes. When five or more are misfiled or saved twice, the weekly email says how many.
2. Ask your Claude to **"Tidy my record"**. It reads each flagged note and shows you one plan.
3. Approve the plan with your passkey. Nothing moves before that.
4. Kipi then asks itself questions about the moved notes, before and after, and your Claude tells you if any got harder to find. One **undo** puts everything back.

If a flagged note really is a plain Fact, press **It's right** on it and the flag goes away.

## Laptop and offline

Kipi runs the same checks everywhere, so the site, your Claude and your laptop copy flag the same items. On a laptop, your Claude reads the checks from the [local copy](./local-copy.md), offline too. Offline, it sees only what that copy holds, and proposals wait until you reconnect.
