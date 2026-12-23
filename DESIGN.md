---
name: Kipi
description: One thing at a time on true black, with real paper as the only bright object and one amber dot that means "this needs you".
colors:
  bg: "#000000"
  bg-raised: "#131313"
  bg-input: "#1c1c1c"
  bg-hover: "#262626"
  border: "#262626"
  border-strong: "#3a3a3a"
  fg: "#ffffff"
  fg-prose: "#e4e4e4"
  fg-muted: "#a3a3a3"
  fg-faint: "#949494"
  accent: "#ffffff"
  accent-ink: "#000000"
  amber: "#ffb000"
  ok: "#86d9a8"
  warn: "#dcbf94"
  danger: "#ff9a8c"
  paper: "#fbfaf5"
typography:
  display:
    fontFamily: "Funnel Display Variable, sans-serif"
    fontWeight: 600
    letterSpacing: "-0.045em"
    lineHeight: 1
  body:
    fontFamily: "Funnel Sans Variable, system-ui, sans-serif"
    fontSize: "17px"
    lineHeight: 1.45
  small:
    fontFamily: "Funnel Sans Variable, system-ui, sans-serif"
    fontSize: "15px"
rounded:
  input: "10px"
  row: "14px"
  button: "99px"
motion:
  ease: "cubic-bezier(0.23, 1, 0.32, 1)"
  fast: "120ms"
  base: "160ms"
---

# Design System: Kipi

## Overview

Every screen asks for one thing. The background is true black, the type is large, and the brightest object is a page
of the person's own record. One amber dot runs through the product: the ninth hole of the logo. It means "this needs
you", and nothing else is amber except the highlighter on a page.

The public site (`apps/marketing`), the app (`apps/web`), the account and sign-in pages (`apps/worker/src/auth/pages.ts`)
and the browser extension share this look.

App tokens live on `:root` in `apps/web/src/styles.css`, exposed to Tailwind through `@theme inline`. The frame and the
one-at-a-time pages are in `apps/web/src/look.css`, which loads after it.

## The dot

- Where something is asked, the dot sits on the thing itself: beside what needs you or what just arrived on **Files**, on
  the decimal point of the value being checked (`Figure.tsx`), or above a question or a change on **Today**.
- On every other page it is the logo's ninth hole (`Mark.tsx`), and only while something waits.
- One dot at a time: on **Files**, what someone waits on takes it from what just arrived. When nothing waits there is none.
- Never use amber for a warning, a badge, a hover or decoration.

## Colors

- **Ground**: `bg` black. `bg-raised` for a hovered or chosen row, `bg-input` for fields and quiet buttons.
- **Text**: `fg` for values and titles, `fg-muted` for what explains them, `fg-faint` for paths. All of them pass 4.5:1.
- **Primary**: a white button with black text. One per screen.
- **Meaning**: `ok` for checked, `danger` for wrong or conflicting. A value nobody checked gets an empty circle.
- **Paper**: documents keep their own white page, on black too.
- **Cream** is the light theme, warm paper with a fine grain (`[data-theme="white"]`). The app follows the device until
  someone picks Black or Cream in Account, Folders or Find, which this browser keeps (`theme.ts`; `public/theme.js`
  applies it before the first paint).

## Typography

Funnel Display for titles and values, Funnel Sans for everything else, both served from `apps/web/public/fonts`. No
uppercase labels and no monospace outside code. A value people look up is at least 27px in a list and as large as the
screen allows in review.

## Layout

- **Bar**: the logo, Files, Data, Diary, Folders, Find, account. On a phone the places move to a bar at the bottom.
- **Today** (`Today.tsx`) is one queue, opened from Files: approvals, proposals and questions first, then review, worst first. It shows one
  card, says how many come after it, and lets the person put a card off.
- **Review**: the page that proves a value on the left, on the pile of what's left, and the value on the right. The
  answer buttons stay in one place from card to card.
- **Data** opens on the person's years (`Timeline.tsx`): bars for what lasted, points for what happened, a flag for a
  deadline ahead. Under it, a plain list grouped by kind (`groupRank` in `names.ts`): a name, a detail, its value, and
  whether it was checked. With room, the page behind the row under the pointer lies beside the list, or an index card
  when nothing proves it yet (`Peek.tsx`).
- **A note** puts its fields beside its page, the number people come for first and largest. Moving, privacy, deleting and
  its path fold away under one line.
- **Folders** is a drawer with the file tree. It shows names, never file names (`tree.ts`).
- **Files** (`FilesPage.tsx`) is home. The first thing that needs the person is one line at the top (`NeedsYou.tsx`). What
  just arrived lies on its own ground, with one button that gives it all to their agent (`HandOver.tsx`). Everything else
  is in piles of its own pages (`Piles.tsx`), gathered by kind, month or application. A pile spreads out where it lies.
- **A page keeps its identity.** It travels from the tray to its pile and from a pile to its spread (`FileSheet.tsx`), only
  when a person or their agent moved it. A page counts as put away once its note has left `unorganized/`, never sooner.
- **A file's own page** (`FilePage.tsx`) puts the document beside its name and dates, with the next one always in the same
  place.
- **Diary** (`DiaryPage.tsx`) is one line to write on, then the days. Someone's own words are never changed: the
  highlighter marks what their agent took, with where it went under them.
- **Account** (`auth/account.ts`) opens on who can read the record. Each agent is a sentence, and its underlined words are
  what the person can change, right under it. The rest is one line each.
- **Find** (⌘K) takes the whole screen. Enter copies a value, ⌘Enter opens its note.
- The pages for all proposals, questions, approvals and secrets still exist at their own addresses, for links from
  email and agents.

## Editing

- What's on the page is where it's changed: press a title, a value, a date, a section's score or the text itself. No
  separate edit screen, no form to open.
- A field grows with its value (`.grow`), so nothing is cut off. A date reads the way it's said until it has focus.
- A tick is drawn beside a field once the record has the change. A value that can't be saved says why, under itself.

## Nothing to show

- One drawing, one large line, one sentence, and what to press next if there is anything (`Clear.tsx`, `Art.tsx`). The
  drawings are Kipi's own things: a checked sheet, a sheet that's gone, a sealed envelope, an empty folder.
- While the record is still on its way (`arriving` in `record.ts`), never say something is missing or empty.

## Words

- Say what a person would: "Test report", "2 November 2026", "No transcript in your record yet". Codes, stored dates and
  paths stay in the record (`names.ts`, `wordsOf` in `fields.ts`, `gaps.ts`).

## Proof

`Proof.tsx` shows a page beside a value only when it opens without a passkey: a PDF or an image that isn't in the vault.
The highlighter marks a value only where the page prints it exactly once (`markValue` in `packages/render/src/pdf.tsx`).
Pointing at the wrong line is worse than pointing at none.

## Motion

- Everything answers something the person did, then stops. `scripts/motion.test.ts` fails on a loop.
- Keyboard actions don't animate: Find opens at once.
- `fast` for hover, `base` for enter and exit, both on `ease`. Springs only on what a hand moves: the review card.
- Page changes are view transitions, and a note's title carries over from the list to the note.
- Reduced motion drops movement everywhere.
- The public site has the one long scene (`apps/marketing/src/scripts/story.ts`). It moves only while the page scrolls.

## Libraries

| Job                                   | Library                         | Where                                  |
| ------------------------------------- | ------------------------------- | -------------------------------------- |
| Styling                               | Tailwind v4 (theme + utilities) | tokens via `@theme inline`             |
| Springs, gestures, layout, exit       | `motion`                        | review card, row hover, Find           |
| Primitives (dialogs, tooltips, menus) | Base UI (`@base-ui/react`)      | Find, tooltips, confirmations          |
| Command palette                       | `cmdk`                          | Find                                   |
| Drawer                                | `vaul`, with `handleOnly`       | Folders                                |
| Toasts                                | `ding`                          | review results, copied values          |
| Changing numbers and words            | NumberFlow, `torph`             | review's end, Saving to Saved          |
| Icons                                 | Phosphor, `regular`             | the bar, marks, files                  |
| List add, remove, reorder from sync   | `auto-animate`                  | record groups, files, proposals        |
| Loading skeletons                     | Skullet (`skullet/react`)       | record, review and files while waiting |

New primitives come from Base UI.

## Do's and Don'ts

### Do:

- Put the value first, and its page beside it.
- Make every decision one key, one tap or one throw, and undoable.
- Say nothing needs doing when nothing does.
- Check new screens at 1440px and 390px, on black and on white, with the fixture record.

### Don't:

- Add a second thing that asks for attention, a counter or a badge.
- Guess an end date or a missing year to make the timeline fuller.
- Show a file path where a name will do.
- Put a card, a border or an icon around something that reads fine without it.
- Invent numbers the record doesn't store.
