# Applications

Track each university, scholarship or job you apply to, check its requirements against your record, and take away the files its portal wants.

## Track an application

Each application is a note in `applications/` with its kind (university, scholarship or job), deadline, portal and status. The status moves through researching, preparing, submitted, interview and decision. Ask your Claude to set one up from the program's page, or add the note in your [local copy](./local-copy.md).

List what the application needs under `requirements`. Each requirement says in words what it needs, and a check that Kipi runs against your record:

```yaml
requirements:
  - need: "IELTS 6.5 or higher, valid on the deadline"
    check: { type: TestScore, test: ielts-academic, field: overall, gte: 6.5, valid_on: deadline }
  - need: "Two recommendation letters"
    check: { type: Letter, for: this, status: received, count_gte: 2 }
  - need: "Motivation for the specialization (portal question 4)"
    check: manual
```

The application's note pane shows the requirements as a checklist. A requirement is met only when its check passes on your current notes. A score below the bar, an expired document, or an older attempt you replaced doesn't count. Tick a `manual` requirement yourself in the checklist. Your Claude sees the same checklist, except that an agent limited to selected notes sees a requirement as unsure when it can't see the notes the check needs.

Once the status reaches decision, the application stops relying on anything, so its items stop being flagged for it.

## Documents and expiry

A document note keeps its issuer, its issue and expiry dates, and the fields it proves. An item that expires within **60 days** is flagged on the [overview](./review.md), on the item and on each open application that relies on it. An item that expires before an application's deadline is flagged on that application too.

Kipi emails you **60**, **30** and **7** days before an item expires, and on the day. The email names normal items and only counts sensitive ones, such as a passport. Turn these reminders off in **Settings → Emails**, separately from the weekly questions email. A laptop copy sends no email, but your Claude sees the same flags there. A company's documents remind [its owners](./companies.md#reminders-of-what-expires).

## CV and resume

Your Claude writes CVs, resumes, statements of purpose, cover letters and essays from your record. Each draft is a note in the application's folder that keeps, for every number, date and name in it, the note and field it came from. Your Claude checks the draft against your record whenever you ask, and Kipi checks it again each time you download it.

```text
Write a one-page resume for my TUM application from my record, then verify it.
```

- **Download**: Once every claim in a draft matches your record, your Claude gives you a link. Open it on the site, signed in, to download the PDF. A draft with a claim that no longer matches doesn't download until it's fixed.
- **Template**: One plain template. Drafts support headings, paragraphs, bullet lists, bold, italic and links.
- **Sensitive values**: A draft that quotes a sensitive note, such as a grade, must be sensitive itself. Your Claude is told to save it that way.
- **Frozen after you submit**: A draft for an application that is submitted or further along doesn't change. Your Claude writes a new version instead. Moving the application back to preparing unfreezes its drafts.
- **Your house rules**: Your Claude follows the rules in your agent settings note (names, tone, what never to claim). See [Customization](./customization.md).

Only you download PDFs. Your Claude writes and checks drafts but never gets the PDF.

## Packets

A packet is the set of files a portal wants, each under the name it asks for, in one zip. List them in the application's `packet`, in the portal's order:

```yaml
packet:
  - item: cv-v2.md
    name: Karim_Nadia_CV.pdf
  - item: ../../documents/transcript.md
    name: Karim_Nadia_Transcript.pdf
```

Each item is a draft, rendered to PDF, or a document with a stored file. Kipi leaves out anything it can't add and lists it in `MISSING.txt` inside the zip, with why:

- A vault document, or a file whose kind you haven't confirmed. Download it from the site with your passkey and add it yourself.
- A draft that doesn't match your record yet.
- A name that is missing or used twice.
- Files too large to fit in one zip with the rest.

> Note: The site has no packet button yet. To download the zip, open the application's note, then change `/n/<id>` in the address to `/api/applications/<id>/packet`.

## Letters, status only

Track each recommendation letter as a note with its referee, the application it's for, and its status: to-ask, requested, sent or received. Only received (the portal shows it arrived) meets a requirement. Until then, a letter an open application waits on is a [question](./questions.md) to you. The letter itself goes through the institution's own system. Kipi never stores or sends it.

## Fill a portal's form

Paste the form into a chat with your Claude, or have it open the page, and ask:

```text
Fill in this form from my Kipi record.
```

For a form about your company, see [Companies](./companies.md#fill-in-a-form-for-a-company).

It answers every field your record holds, in the format the form asks for, and lists what only you can say. To have it typed into the page, your Claude uses a browser agent you already have, such as Claude in Chrome, [OpenCode Browse](https://github.com/anomalyco/browse) or an agentic browser. With none, it asks once which you'd like, offers to set up OpenCode Browse, and remembers your choice.

- **Short forms**: It fills them through, then says what it typed.
- **Scholarships, visas and admissions**: It goes a section at a time. You see each answer and where it's from, and it types the section once you say it's right. Ask for this on any form.
- **What stays yours**: Signing in, captchas, passwords, ID numbers and **Submit**.
- **Forms that take weeks**: Your Claude keeps what's done, what's left and who you're waiting on in the application's note, so any agent can go on from there.

A browser agent can type something you didn't see, so read the page before you submit. The [Kipi extension](./extension.md) types only the values it shows you.
