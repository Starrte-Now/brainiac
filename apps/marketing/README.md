# @kipi/marketing

The public site (#52): one page that shows what Kipi does and gets people to start a record. An Astro site, deployed
as a Worker's static assets by `alchemy.run.ts`.

- **One dot.** A single amber dot runs down the page: the headline's full stop, the highlighter on a transcript, a
  decimal point, a text cursor, the privacy divider's handle and the last hole in the logo. `[data-stop]` elements
  mark where it rests, and [`apps/marketing/src/scripts/story.ts`](src/scripts/story.ts) moves it as you scroll.
- **The story** is one pinned scene. [`apps/marketing/src/scripts/poses.ts`](src/scripts/poses.ts) holds where each paper is at each
  moment, and nothing moves unless the page is scrolled.
- **The papers** ([`apps/marketing/src/components/papers`](src/components/papers)) are the fictional fixture student's.
- **Reduced motion** shows the scene's last moment, and a page without JavaScript shows its captions as a list.
- **Black and white.** The page follows the device's setting, and the header's button remembers another choice.
- **The copy** has to match [`docs/user`](../../docs/user/README.md), above all what an agent can see
  ([Privacy and approvals](../../docs/user/privacy.md)).

`apps/marketing/public/og.png` is a 1200 by 630 capture of the first screen.
