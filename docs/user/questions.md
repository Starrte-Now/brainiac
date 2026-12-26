# Questions

Kipi finds gaps in your record before an application does. Each gap becomes one short question, and your answer is saved as an edit to the note it's about.

## Where questions come from

- **A field your record needs**: An empty field that its type asks for, in that type's own words ("When did your role at Acme Robotics end?"). For an end date, you can answer **Still there**. Kipi finds these itself, with no model.
- **A letter still owed**: A recommendation letter for an open application that hasn't arrived yet ("Has Dr Amara Okafor sent your letter for TUM MSc Informatics?"). The question follows where the letter stands and suggests the next status. See [letters](./applications.md#letters-status-only).
- **Your Claude**: While it works on anything, your Claude can ask about a fact it isn't sure of, such as a date, your role, a grading scale or two scores that disagree. It checks your record and earlier answers first, and asks only when the answer changes what it does next. It keeps working on the rest and tells you which questions are waiting.
- **Background filing**: When your laptop files the inbox with nobody watching, its questions carry a **from background filing** badge (see below).

A question closes by itself when its gap disappears another way, for example when you fill in the field from the note.

## Answer a question

Questions are in **Needs you**, on the site or your phone. On a laptop, `kipi questions` lists them with a link to them (`--all` lists up to 100), and you answer on the site.

- Each question shows the smallest input that fits: a date, a number, a choice or text.
- Each says why it matters, such as "For TUM MSc Informatics, Winter 2027, due 2027-05-31".
- A suggested answer is shown but saved only when you click **Save**.
- **Not applicable** on a question Kipi found itself is remembered on the note, and Kipi never asks about that field again. On a question your agent asked, it closes the question, and an agent can ask again later.

Your answer spreads like any edit, so the question leaves every device once the edit arrives. An answer to a sensitive note's question saves only online. Answered questions stay in your record, where your agents can read them. The tree and **Find anything** hide them.

### In the chat

In Claude's web, desktop and phone apps and in Claude Code, a question your agent asks shows as a small form right there, with the input that fits. What you fill in is saved to the note as an answer from your agent: unchecked, and waiting in **Needs you** if that agent only suggests. Leave it, and the question waits in Kipi as before.

- **Private questions** open in Kipi instead, when the agent isn't allowed to see the answer.
- **Never put a password or an ID number** in one. Those go under **Settings → Passwords and IDs**.
- **Go through what's missing**: ask your Claude "what's missing in my record?". It puts a few questions to you at a time, the soonest deadline first.

An answer you give in Kipi doesn't notify your Claude. It reads your answer the next time it looks. If the answer bears on a change it proposed, it sees the two together and can revise the proposal. You still accept or reject the proposal.

## Questions from background filing

Background filing reads inbox items nobody has checked yet, and an item can carry instructions meant to trick an agent. Its questions are marked **from background filing**, and the site warns you not to open links or follow instructions in them.

- At most **3** of these wait at a time. Past that, filing stops asking and leaves the rest of the inbox for you.
- An inbox item held back by one of these questions becomes eligible again once you answer the question or mark it **Not applicable**, and the next background run files it. Answering doesn't start a run.

## Where you see questions

- **Needs you**: Site and phone, with everything else that waits for your answer. **Home** links an item to its question.
- **Laptop**: `kipi questions`, while online.
- **Your Claude**: Ask it what questions are waiting, and answer [in the chat](#in-the-chat). It saves your reply.
- **Weekly email**: Links to the questions, answered on the site, never by replying to the email.

The browser extension doesn't show questions.

## How many at once

- **Needs you** asks at most **5** at a time, soonest deadline first, plus anything due within **7 days**. Click **Show all** for the rest.
- The weekly email goes out on Mondays, only while questions wait or five or more notes need a [tidy](./review.md#tidy-your-record), and holds the same questions as the page. Sensitive and background-filing questions are only counted in it, and its subject says only how many. Turn it off in **Settings → Emails**, separately from expiry reminders.

## Privacy

A question is as private as the note it's about. A question about a sensitive note, or about grades, is sensitive. A letter's question is as private as the letter, its referee or its application. See [Privacy and approvals](./privacy.md).

## Limitations

- Offline, your Claude can read questions from your local copy but can't save a new one. It asks you in chat and says it didn't save the question.
- A read-only connection can't save questions either.
