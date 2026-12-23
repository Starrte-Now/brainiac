# Fixtures

`nadia/` is the fictional student every test, eval and screenshot uses: Nadia Karim, a BSc Computer Science
graduate of Northvale University applying to TUM's MSc Informatics. Nobody in this folder is a real person. Keep the
files as people write them (comments, both quote styles, flow and block lists), because tests check that
Kipi never reformats them.

`scans/` holds her documents as pictures, made for the OCR tests: a phone photo of a passport issued by
ICAO's specimen state Utopia (UTO) and the same passport scanned to PDF, a scanned transcript and a text
transcript with its university's wordmark, all printed to PDF by Chrome, and a made-up bank account number and
IBAN drawn the ways OCR must still read (on transparent pixels, cropped to the edges). They are drawn, not
photographed; nobody real is in them either.

`people/` holds five more people and the files they'd bring, each kept in their own way: Aisha's camera roll (a phone
photo of a passport, WhatsApp pictures, an iPhone HEIC, `final FINAL cv (2).docx`), Tomas's folders by year (a Swedish
passport scan, an ID card, Excel and semicolon CSV), Kenji's folder per country, each with the photo that country asks
for (35 by 45, 50 by 70, 33 by 48 mm, 2 by 2 in, a sheet of prints) and a sideways passport, Leila's files as one
agent named them (two passports, one right to left, a WebP card, an Arabic diploma), and Grace's as another did
(numbered folders, long names, an SVG, an HTML page with a script that must never run). The passports are specimens of
countries that don't exist, with machine-readable lines that check out. `node scripts/draw-people.ts` draws them all,
and the `sample-files` scenario opens them.

`imports/` is what she brings in with `kipi import`: a LinkedIn data export (a few of its CSVs, one of them
her connections, which is never read) and her CV as a PDF.

`vaults/` is her record as different people keep theirs, for `kipi import` and for trying a stage with several
accounts at once (`vp run dev:token --as <tag> --empty`, then `kipi import <vault>` with that token). All of
them are her, and none of it is real:

- `hq-shaped/`: a long-kept OKF vault with its own types (Decision, Signal, Place, Guide) and its own field names
  (`company` and `role` on a Role, `author_position` on a Paper), quoted types, reserved pages (`index.md`,
  `log.md`), relative links, a page with no front-matter and an `.obsidian` folder.
- `researcher/`: a PhD applicant in Kipi's own field names: two degrees on different scales, three test
  scores with a retake, five papers, referees, an application with requirements.
- `jobseeker/`: roles that overlap, one that ends before it starts, one with only a year, and three notes that
  must stay on the laptop (a passport, a salary history, an invoice with an IBAN).
- `messy/`: what a folder looks like after a few years. Two copies of one degree with different CGPAs, one DOI
  twice, a note saved on Windows (byte-order mark, CRLF), broken YAML, a type in lower case, dates in words, an
  empty template, two notes with one id, a forwarded email that tells an assistant to delete everything.
- `cv/`: a CV in markdown, to send with the LinkedIn export and the PDF in `imports/`.

`apps/cli/test/imports.test.ts` imports them into a new record.
