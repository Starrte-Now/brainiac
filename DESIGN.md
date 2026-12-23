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

- On **Today** the dot sits on the thing itself: the decimal point of the value being checked (`Figure.tsx`), or above a
  question or a change.
- On every other page it is the logo's ninth hole (`Mark.tsx`), and only while something waits.
- When nothing waits, there is no dot anywhere, and Today says so.
- Never use amber for a warning, a badge, a hover or decoration.

## Colors

- **Ground**: `bg` black. `bg-raised` for a hovered or chosen row, `bg-input` for fields and quiet buttons.
- **Text**: `fg` for values and titles, `fg-muted` for what explains them, `fg-faint` for paths. All of them pass 4.5:1.
- **Primary**: a white button with black text. One per screen.
- **Meaning**: `ok` for checked, `danger` for wrong or conflicting. A value nobody checked gets an empty circle.
- **Paper**: documents keep their own white page, on black too.
- **Cream** is the light theme, warm paper with a fine grain (`[data-theme="white"]`). It follows the device until someone picks one in Find, which this
  browser keeps
  (`theme.ts`; `public/theme.js` applies it before the first paint).

## Typography

Funnel Display for titles and values, Funnel Sans for everything else, both served from `apps/web/public/fonts`. No
uppercase labels and no monospace outside code. A value people look up is at least 27px in a list and as large as the
screen allows in review.

## Layout

- **Bar**: the logo, Today, Record, Folders, Find, account. On a phone the places move to a bar at the bottom.
- **Today** (`Today.tsx`) is one queue: approvals, proposals and questions first, then review, worst first. It shows one
  card, says how many come after it, and lets the person put a card off.
- **Review**: the page that proves a value on the left, on the pile of what's left, and the value on the right. The
  answer buttons stay in one place from card to card.
- **Record** is a plain list grouped by kind: a name, a detail, its value, and whether it was checked.
- **A note** puts its fields beside its page. Its text is for reading until **Edit the text**. Moving, privacy and
  deleting fold away under one line.
- **Folders** is a drawer with the file tree, for people who think in files.
- **Find** (⌘K) takes the whole screen. Enter copies a value, ⌘Enter opens its note.
- The pages for all proposals, questions, approvals and secrets still exist at their own addresses, for links from
  email and agents.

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
- Show a file path where a name will do.
- Put a card, a border or an icon around something that reads fine without it.
- Invent numbers the record doesn't store.
