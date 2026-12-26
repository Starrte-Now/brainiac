# Privacy and approvals

Your record is yours alone. Kipi sorts every note into a privacy class, checks each agent's access on every request, and asks for your passkey before anything risky happens.

## Privacy classes

| Class         | Examples                                                                 | Who sees it                                                                                                                                |
| ------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Normal**    | Roles, projects, papers, awards                                          | You, and agents you share it with.                                                                                                         |
| **Sensitive** | Grades, test scores, passport details, health, finance, family           | You, and an agent only after you grant it sensitive access with your passkey. Never in emails or notification previews.                    |
| **Secret**    | Passport and national ID numbers, portal passwords, bank account numbers | Kept in the secrets vault, never searched. An agent reads a value only with sensitive access plus a separately approved direct-read grant. |

The rules are the same on the site, on a laptop, and for every agent.

> Note: A test score, or any new note in a sensitive folder such as `facts/tests/`, starts sensitive no matter who creates it. If you move a normal note into such a folder, it stays normal until you make it sensitive.

### Make a note sensitive or normal

Open the note, press **More** (the three dots under its name), then **Privacy**, and choose **Make sensitive** or **Make normal**. The line under the name says who can see it, **Only you can see it** or **Sensitive**, and pressing that opens the same thing. Making a note normal loosens privacy, so it needs your passkey. You can make a note normal on its own. Sensitive notes that quote it stay sensitive until you loosen them too. Changing privacy needs the site online.

### Secrets

Save portal logins and numbers under **Settings → Passwords and IDs**, which never shows a value. Notes refer to a secret by name. A value leaves the vault only into a form on its saved domain when you press **Fill** in the [browser extension](./extension.md), or, for an ID number saved without a domain, into a site your passkey approves, or into an agent's answer when you allowed direct reads for that agent ([Connect an agent](./connect-an-agent.md#sensitive-notes-and-direct-reads)). An identity number that an ID document note names shows only its last 3 characters, and each read is logged by name.

### Files and scans

- **Every upload starts unclassified**: No agent sees its text, and your agent gets only "unclassified document, waiting for you".
- **Tables in a PDF stay in rows**: Your agent reads each page as it's laid out, so a grade stays beside its course. Kipi reads every PDF twice. If the second reading lacks any letter or number the first one found, your agent gets the first. The second reading happens inside Kipi, not at another company.
- **Word files (.docx) are read whole**: Your agent gets what the document prints: headings, tables in rows, links, notes, headers and footers. The checks read the rest too, such as comments, deleted text and hidden text. This happens inside Kipi, not at another company.
- **It clears when you confirm its kind** and Kipi's checks find no ID, passport, or account numbers. Anything the checks detect stays in the vault, whatever kind you chose. So does anything you call a passport, an ID, a residence permit, a driving licence, a visa or a bank statement, in whatever words.
- **Files from your laptop can skip that step**: Under **Account**, your laptop's connection says **Files it adds wait for you**. Press **wait for you** and choose **They open by themselves**, with your passkey. Agents you let see sensitive notes can then read what that laptop adds from then on, before you've looked at it. Photos, scans, PDFs and Word files with pictures, and anything that looks like an ID, a visa or a bank statement still wait. The checks can miss something, so choose it only for a laptop where you trust what gets added. Going back to **They wait for you** needs no passkey, and doesn't close files that already opened.
- **A PDF with a picture or a form** (a CV with a headshot, a transcript with a crest) never clears, because nothing reads its picture. If the checks read all its text and found nothing, confirming its kind makes that text searchable as sensitive while the file stays unclassified. Confirming it needs your passkey.
- **A Word file that holds more than it prints** is treated the same way: one with a picture, a chart, a comment, a change you haven't accepted, hidden text, a macro or an attached file. Accept the changes and delete the comments in Word, then add it again, and it can clear.
- **Vault documents** (passports, national IDs, visas, bank statements) are stored encrypted and never searched. Agents get a redacted summary. A passport's name, nationality, and dates go to its note, and its number goes to the vault. You view the original on the site after a passkey check.
- **Photos and scans** are never cleared, because Kipi can't vouch it read all of them. Your agent sees one only if you open it on the site and let your Claude see it, with your passkey, and only if the agent has sensitive access. Turning that off takes effect at once and needs no passkey.

## What needs your passkey

One Kipi passkey signs you in and approves changes. An agent's change that touches one of these arrives as a proposal, and you sign it with your passkey when you accept it in **Needs you**. Nothing changes until you do, and an approval covers only that change.

- Changing, clearing, or deleting a value you verified, or marking a value verified, however the change arrives (an edit, a delete, an undo, a move, or a schema change).
- Deleting more than 5 notes, or an update matching more than 20.
- Loosening privacy: making a sensitive note normal, or turning **Help improve search** back on.
- Giving a connection more access: more notes, a higher level, sensitive access, or direct reads of secrets.
- Filling with a secret set to **Ask for my passkey each time**, or letting a secret fill without asking on a new domain.
- Every organize run, and any change to your types or top-level folders, including undoing one.

Agents, tokens, settings notes, and chat clients can only link you to the approval page. No agent can approve.

### Passkeys

- Manage passkeys in **Account → Passkeys**. If you have none, your first approval creates one in the same prompt.
- A new passkey signs in and approves at once. Kipi emails you when one is added.
- Removing a passkey needs a check with one of yours.
- Signing in by email, or with a passkey made before Kipi passkeys, works but approves nothing. If you lose every passkey, sign in by email and add a new one.

## Several accounts on one browser

Your initial in the corner says whose record is open. Press it for **Add another account**, **Settings** and **Sign out**. With two or more, your name shows beside it.

- **Switching** opens the other record right away. Your other Kipi tabs move to it too, so none saves to the wrong one.
- **Changes that weren't sent yet** stay on this device and go out when you switch back.
- **Private files** need each account's own passkey check.
- **Signing out** leaves only the open account and deletes only its copy from this device. Signing out of the last one deletes every copy.
- **Connecting an agent** shows whose record it gets, above everything else, with a way to use another account.

## How long Kipi keeps things

- **Deleted notes**: Kept in **Recently deleted** for **30 days**, then removed for good. You can restore them until then.
- **Undo**: Works on changes from the last **30 days**.
- **Deleted files**: Removed **30 days** after the last note that could restore them is gone.
- **Search samples**: Kept **30 days**. Turning **Help improve search** off deletes them at once.
- **Usage events and your messages to the team**: Kept **90 days**. Turning **Help improve Kipi** off deletes them at once.

## Back up and restore

**Backup**, in **Settings**, downloads your whole record as one zip. It asks for your passkey each time.

- **Inside**: Every note as markdown, the versions Kipi still has of each (the last **30 days**), what's in Recently deleted, your types and settings, what you checked, and every file as you uploaded it, passports and scans included.
- **Not inside**: The values of saved passwords and ID numbers (their names are listed), what your agents and laptops may do, and suggestions still waiting in **Needs you**. A file Kipi can't find in its storage is named in `README.txt`.
- **It isn't encrypted**: Anyone who has the file can read all of it. Keep it somewhere private.
- **Keeping every version**: Kipi removes versions older than 30 days. Take a backup at least once a month and keep each file, and you have them all.

To restore, open **Backup** in a Kipi that holds nothing yet and choose the zip:

1. Kipi reads it on your device and shows what's inside, and anything missing. Nothing has been sent yet.
2. Choose **Restore with your passkey**. The files go first. If you stop or lose the connection, nothing shows in your record. Choose the same backup again within a day to go on from there.
3. Your notes, versions and files appear together. Connect your agents and laptops again, and save your passwords again.

Kipi seals each backup. If the file was changed since, it still restores, but your notes come back unchecked and sensitive, and its files wait for you to say what they are. Restoring into a Kipi that already holds notes isn't possible.

## Deletion

Kipi has no account deletion yet. A [local copy](./local-copy.md) keeps your normal notes as plain markdown files on your laptop, with the [files it may keep](./local-copy.md#files), and those stay yours if you stop using Kipi.

## Help improve search

**Help improve search** is on by default. After each search or ask your agent runs in the cloud, the Kipi team gets a redacted sample:

- The question, with emails, links, logins, long numbers, and IDs removed.
- Each normal note found, by its type and redacted title. Sensitive notes appear by type only.
- The notes your agent opened that search hadn't shown, the same way, and how search ranked each one.

A sample never holds a file, a note's text or field values, a secret, or anything from a laptop offline. Turn it off in **Account → Shared with the Kipi team → Improve search**. That needs no passkey, takes effect from the next search, and deletes every kept sample. Turning it back on needs your passkey.

## Help improve Kipi

**Help improve Kipi** is on by default. It shows the Kipi team where you and your agent get stuck:

- The pages you open, the buttons you press, and the ones that did nothing.
- Errors you were shown, forms you left half done, and the field you stopped at, by its name.
- How long things took, and which setup steps you finished.
- Each tool your agent called, whether it worked, and why it failed, with the values it sent left out. Also how long the call and the answer were, how many notes came back, how long it waited, and whether it asked the same thing twice.
- How sync is going on your laptops: how many notes and files wait, were noticed late or aren't synced, and why, as a few fixed words like "name taken". Never a file's or note's name.
- What your agent tells the team when Kipi fails it. Emails, links, logins, long numbers, and IDs are removed.

Your agent is asked to leave what your record says out of that. Nothing else shared holds what you type, what a note says, its title, or what your agent searched for. Turn it off in **Account → Shared with the Kipi team → Improve Kipi**. That deletes everything kept, and you can turn it back on whenever you like.

**Something off?** in the top bar sends the team a message in your own words. It's sent as you wrote it, even with **Help improve Kipi** off, so leave out passwords and ID numbers.

## What Kipi can't stop

- Your Claude can pass anything it reads through Kipi to its other connectors. Sensitive access and direct reads start off for that reason.
- On a laptop, sensitive access binds only Kipi's tools. Other programs that read files can read the folder.
- An agent with an unrestricted shell can write the vault folder directly. Those edits sync without the 3-day hold, but the approval list still applies. If you let agents loose on the folder, use the cloud only.
