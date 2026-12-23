# Companies

A company gets a Kipi record of its own: its profile, projects, goals, numbers, shared email addresses and documents. People join it with the Kipi account they already have, and their agents can work in it too, most usefully to fill in startup, grant and vendor forms.

Your own record stays yours. The company never sees it.

## Start a company

1. Open **Folders** and choose **Start a company**.
2. Give its name, your name there, and your work email.

It opens with a profile to fill in and one group for each kind of fact. Each fact has one place, so you and your agents update it once.

## Invite people

1. Open the company, then **People**.
2. Under **Invite someone**, give their email and what they can do.
3. Choose **Invite with your passkey**. Kipi emails them when it can, and always gives you the same link to send yourself.

The link works once and runs out in 7 days. They join with any Kipi account, and give their name and work email. An invite sent to the address they sign in with also shows in their **Folders**. A company you are in is in the bar at the top, beside your record, and in **Folders**.

| Role       | What they can do                                                                          |
| ---------- | ----------------------------------------------------------------------------------------- |
| **Owner**  | Everything: who is in, goals, funding, the original files, and anything needing a passkey |
| **Editor** | Adds and changes facts. A goal, or a change to `settings/`, waits for an owner            |
| **Viewer** | Reads                                                                                     |

- **Only owners see** funding (`finance/`) and other notes marked **owners only**, and uploaded files. A file an editor adds goes to the owners.
- **Your own team note is yours.** Only you and the owners change your name, position and work email there.
- **Giving more** (an invite, a higher role) takes an owner's passkey. Taking away takes effect at once.
- **Leaving or being removed** ends access at once. What the person added stays. A company always keeps an owner.

## Fill in a form for a company

First let your agent in: on **Account**, under **What your connections can see and do**, choose **Let it work in your companies** and confirm with your passkey. Then paste the form, or its link, and ask:

```text
Fill in this form for Acme Robotics from Kipi.
```

**Which email it uses:**

- A question about you, a founder or a contact person takes that person's work email from the team.
- A question about the company takes the address under **Emails for forms** whose use fits, like `applications`, or else the one for `general`.
- It never uses the address you sign in with, unless you saved the same one as your work email. If nothing fits, it leaves the field empty and asks you.

For a founder's studies or past jobs, the agent reads your own record too, and says which record each answer came from.

The agent gives you the answers in the chat. To have it type them into the page with the [browser extension](./extension.md), it also needs **Edit** and your whole record, not selected notes, in **Account**. You press **Fill**, and you submit.

## What your agent can do there

- It acts as you. It can do no more than your role allows, and no more than you let it do in your own record.
- A fact it changes waits for an owner when the agent's changes to facts are set to wait.
- It sees the company even if you limited it to selected notes in your own record. Those limits still hold in your record.
- To check a document, an owner uploads it under **Documents**, opens its note and confirms what it is. Then the owner's agent, if it may see sensitive notes, can compare the document with the company's facts and suggest what to fix.

## Keep a project in your own record

For your CV, whatever your role in the company:

1. Open the project in the company. Under **Your record**, choose **Add to my record**.
2. Say what your part was, and from when to when. Kipi fills in your part when the company's notes say it.
3. It waits for you in **Today**, like any other proposal. Accept it, and it is a project in your own record.

- **What goes with it:** the project's name, its summary, and what you typed. Files, notes, the lead and anything for owners only stay in the company.
- **Names stay too.** A summary with a teammate's name or an email address in it is left out, and a project whose own name has one can't be added. Kipi knows the names on the company's team, not a customer's or a supplier's, so read the proposal before you accept it.
- **Later changes** to the name or summary come to you as proposals. Your part and dates stay as you wrote them.
- **The company isn't told** that you added it, nor what you wrote.
- **If you leave,** you keep what is in your record and hear of no more changes.

## Reminders of what expires

Kipi emails every owner **60**, **30** and **7** days before one of the company's documents expires, and on the day. The email names normal items and only counts the ones for owners only. It goes to the address each owner signs in with. Editors and viewers get none.

Any owner can turn these reminders off on the company's page. That turns them off for every owner, and changes nothing about the reminders for your own record. There is no weekly questions email for a company.

## Not there yet

- A company has no folder on your laptop, and doesn't open offline.
- Someone can't be invited to a single project.
- Deleting a company.
