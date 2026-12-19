# Questions

Gaps get found before an application finds them. Each gap becomes one short, typed question, asked where you are,
and the answer is written back with its source. Kipi finds schema gaps deterministically and runs no model.
The person's agent asks about any other material uncertainty, including optional facts the schema never asks for.

| Gap                        | Example                                                                   | Answer input                                            | Status               |
| -------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------- | -------------------- |
| A field its type asks for  | "When did your role at Acme Robotics end?"                                | The field's own input, or "still there" for an end date | Shipped              |
| An agent's question        | "Which day did the Acme internship end?" (`request_info`)                 | The field's input, or text                              | Shipped              |
| A letter still owed        | "Has Dr Amara Okafor sent your letter for TUM MSc Informatics?"           | The letter's status, with the next step suggested       | Shipped              |
| Requirement check failing  | "TUM needs an APS certificate. Do you have one?"                          | Upload, "applied" or "not yet"                          | M2, with the tracker |
| Claim without proof        | "Where does '1,800 daily users' come from?"                               | Upload, link, or "estimate"                             | Later                |
| A form needs something new | "The Schengen form asks for your father's full name."                     | Text, stored sensitive                                  | M3, with form fill   |
| Extraction unsure          | "Your transcript shows 3.71 and 3.74 on different pages. Which is final?" | Choice, both pages shown                                | Later                |
| Stale                      | "Are you still a TA at Northvale?"                                        | Yes or no, plus an end date                             | Later                |

## Where questions come from

- **The schema** (`packages/core/src/questions.ts`): an empty field whose manifest spec has
  `ask: "When did your role at {org} end?"` (or `required: true`) is one question in those words. A type that
  declares `current` offers "still there" for its `end`, which sets `current: true`. Superseded notes aren't
  asked about. Nothing stores whether a found question is open, so it closes when the gap disappears any other
  way.
- **Letters still owed**: a `Letter` that isn't `received`, for an open application, is one question about its
  `status`. The wording follows where the letter stands (asked, sent, shown on the portal) and suggests the next
  status. It names the referee only from a note the reader can see.
- **Agents**: `request_info` writes a `Question` note in `questions/` (`about`, `field`, `was`, `suggested`,
  `why`, `status`). Asking about a field that already has an open question returns that one. The question closes
  when answered, when marked not applicable, or once its field changes from `was`, the value it held when asked.
- **Background filing**: a run with nobody there may be reading an inbox item that carries an injection, so its
  questions are marked `from: filer`. The site badges them and says not to open links or follow instructions in
  them. At most 3 filer questions wait at once across every run. A question past that is refused, which releases
  every remaining leased item and ends the pass. An item held back by a filer's question is handed out again once
  the question is answered or marked not applicable.

## Proactive clarification

The person's agent asks follow-ups in any task, as the `request_info` tool description says
(`packages/base/src/tools.ts`). It first checks authorized sources and existing questions and answers, then asks a few relevant ones.
It asks only about uncertainty that changes correctness or the next action: dates, role and ownership,
conflicting scores, unsupported claims, CGPA and grading scale (including unclear extraction). It keeps
supported partial work, leaves unknowns unset, respects not-applicable answers, continues independent work, and
tells the person which questions wait on the Questions page. For a partial inbox item, it proposes the supported
fields, asks against the visible source, and releases the item while the answer waits.

Schema defaults and existing manifests don't change. Optional facts are judged in the context of the task, not
made required everywhere.

A proposed note is not a stored fact. A question about one names a visible source note, or omits `note` and
`field`, names the degree or event in its text, and identifies the proposal in `why`. The answer is stored on the
Question, not installed into the proposal, so the agent reads the Question note for context. The agent reconciles it through the tools, and the person still decides the proposal.

## Answers are edits

- **Smallest input** that fits. Suggested answers are pre-filled and applied only on your tap. Each question says
  why, such as `For TUM MSc Informatics, Winter 2027, due 2027-05-31` when an open application relies on the note.
- **Same path as the form**: answering sets the field through the note form's path (the sync queue, or online
  only for a sensitive note). It spreads like any edit, and the question leaves the pending list on every device
  once the edit arrives. An edit the record refuses leaves the question open. A reply that keeps the current
  value, or one to a question about no field, records `answer` and `status: answered` on the Question note.
- **Stored, not deleted**: an answered `Question` note stays stored and synced, and authorized agents can read
  and search it. The site's record tree and command palette hide it.
- **Agents find out by reading**: no agent is told of an answer. It reads it the next time it asks, and the
  Questions page says so once an answer is saved.
- **Waiting proposals**: an answer bearing on a waiting proposal shows in `query {"type": "Work"}` as the agent's
  to reconcile. A proposal bears on it when the question's `why` names it, or when it changes the note the
  question is about. The entry stays until the proposal is decided or replaced by one made after the answer.
- **Privacy**: a Question note is as private as the note it's about. It starts sensitive with that note and turns
  sensitive when that note does. A question whose `why` names a sensitive application is sensitive too, and
  questions about grades stay sensitive even without a note link. A letter's question is as private as the
  letter, its referee or its application.

## Modes and surfaces

- Remote MCP and online laptop stdio share the tools and prompts. The CLI plugin and `/skill.md` share the skill.
- Offline, the agent can read questions from the permitted local copy, but `request_info` can't queue a write.
  Read-only connections can't either. The agent explains the refusal and asks in chat, without claiming it saved
  a question.
- The extension stays a form-fill and save-link surface. The connected agent and the site handle clarification.

You see questions in:

- the overview: a count in the health line, and a link on each item that has one
- `/questions` on the site and phone
- `kipi questions`
- your Claude, which lists them with `query {"type": "Question"}` and records replies with `update`
- a weekly email of links, answered on the site, never by email reply

## Not a nag

- At most 5 are asked at a time, soonest deadline first, plus anything due within 7 days. The rest wait for those,
  or for "Show all".
- "Not applicable" is remembered on the note (`not_applicable: [field]`).
- The weekly email goes out on Mondays only while questions wait, and holds the same 5. You can turn it off on
  `/emails`, separately from expiry reminders. Sensitive and filer questions are only counted in it, and its
  subject says only how many.
