# Applications

## M2

- **Application tracker**: target, deadline, portal and status
  (`researching → preparing → submitted → interview → decision`). Requirement checks are described in
  [Record format](../../internals/record-format.md). Missing items become questions.
- **CV and resume**: an academic CV, a one-page resume and a Europass, built from facts and rendered with Typst.
  Your Claude writes it with `draft` and saves it as a Draft note with a claim for each value. You download the
  PDF on the site once every claim matches the record. A draft for a submitted application is frozen.
- **Documents and expiry**: issuer, issue and expiry dates, and the fields each document proves. An item
  expiring within 60 days is flagged on the item and on each open application relying on it. It is emailed at
  60, 30, 7 and 0 days (per-DO alarms) until the person turns reminders off on `/emails`.
- **Packets**: the files a portal wants, named its way, as a zip. The application's `packet` lists each draft or
  document and its name. A vault or unclassified document is left out and listed in the zip for you to add.
- **Letters, status only**: Referee and Letter notes (to-ask, requested, sent, received). A letter still owed is
  a question to you. The letter itself goes through the institution's own system.

## M3

- **Writing from facts**: SOPs, cover letters and essays, with every claim cited and decisions respected.

## Later

- **Sealed letters** stored by Kipi and delivered to institutions. This needs delivery integrations and a
  legal review of access rights.
- **Photos to spec** (passport 35x45 mm, US visa 2x2 in), with background removal.
