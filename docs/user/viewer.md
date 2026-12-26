# Viewing and editing notes

Every note and file opens in one pane, with its fields beside its body. The site works the same in desktop and phone browsers.

## Find a note

- **Home** (site): Where you land, and where the Kipi mark takes you. It asks what you need, keeps the facts forms ask for ready to copy, and has everything else on a few [shelves](./review.md#read-your-record).
- **Files** (site): What just arrived comes first, then every file in piles of its own pages.
- **Find anything** (site): Press `⌘K` (`Ctrl+K` on Windows and Linux), or the magnifying glass beside the bar at the bottom of a phone. It lists notes with every word you type in their title, path, or uploaded file name, so "ielts" lists your IELTS notes, the score that counts first and one you replaced last. Under those come the lines inside your files and notes that say what you typed, and pressing one opens the file there. Files are searched once you've said what they are, and only while you're online. Scans, photos and vault documents aren't. A file only your passkey opens is searched once you press **Search private files too** and use your passkey. When nothing matches, it offers to type it in, or to look in **Passwords and IDs**, which Find never searches. `Enter` opens the note. **Copy** beside a score or grade copies it, ready for a form, and so does `⌘C` (`Ctrl+C`) on the highlighted note. Names work offline.
- **Folders** (site): **folders**, at the foot of **Home**, opens the folder tree, with a search box. Notes go by their titles. With more than 20 notes, only the top folders start open.
- **Laptop**: Your notes are markdown files in your folder. See [Local copy](./local-copy.md).
- **Agents**: Ask your Claude. It searches and cites notes by their stored values. See [Connect an agent](./connect-an-agent.md).

Answered questions stay in your record for your agents, but the tree and **Find anything** hide them. You answer questions on the **Questions** page ([Questions](./questions.md)).

## Keyboard shortcuts

Press `?` on any page to see them all. They work whenever you aren't typing, and **Single-key shortcuts** there turns them off.

| Key             | Action                                                                             |
| --------------- | ---------------------------------------------------------------------------------- |
| `1` `2` `3` `4` | Goes to **Home**, **Needs you**, **Files** or **Diary**.                           |
| `/` or `⌘K`     | Opens **Find anything**.                                                           |
| `b`             | Opens **Folders**.                                                                 |
| `j` `k`         | Moves to the next or previous item in a list. `Enter` opens it.                    |
| `←` `→`         | Moves between tabs, or between files when one is open.                             |
| `Esc`           | Goes back from a note or file, or closes what's open.                              |
| `a`             | Opens **Add**.                                                                     |
| `e`             | Edits the note's text, answers the question, or starts writing in the diary.       |
| `y` `x`         | Accepts or approves, or rejects. With several on the page, it's the one you're on. |
| `s`             | Puts it off for later.                                                             |

[Review](./review.md) has a few of its own.

## Edit a note

A note shows a form for the fields its type defines, with the page it came from beside them, and then its text. Press anything to change it: the title, a value, one section's score, or the text itself, which is markdown. **Edit the text** does the same from the keyboard. Edits save as you type and reach your other open tabs and devices right away.

- **Fields**: Each field gets the input its type asks for. Invalid input is never sent. A date saves when you leave the field or press `Enter`, so a half-typed year never lands. A yes or no field is a switch and saves when you flip it. A tick shows beside a field once its change is saved.
- **Body**: Kipi saves your text exactly as you typed it. It never rewrites the rest of the file. A link to another note, such as `[Profile](../facts/profile.md)`, opens it. Point at a link to see what it goes to. A link with a line to itself shows as a card: a note's score, a file's first page, or a [saved link's](./links.md) title and first words. Kipi asks no site for any of this, so a page you never saved shows only its address. A picture on another site shows its description instead, since loading it would tell that site you opened the note.
- **Checked values**: Changing a value you marked correct in review asks for your passkey. The edit waits in the field until you approve it, and the new value is unchecked until you mark it correct. See [Privacy and approvals](./privacy.md).
- **Missing from search**: If Kipi can't index a note, the note says so and offers **Retry**. **Home** lists the ones search can't find at all. The note is saved and still opens. Search finds it again once the retry finishes.
- **Sensitive notes offline**: A sensitive note saves only online. Offline, you can read it but not edit it.
- **Changes from elsewhere**: An edit from another tab, your phone, your laptop or an agent appears at once. It doesn't move your cursor or drop what you are typing. If two devices change the same field, Kipi keeps both values and asks you to choose in **Needs you**.

**Add**, in the bar on every page, takes **Files** or **Type it in**. For something typed, pick what it is, such as a test score, a degree or a job, and fill in the few details it asks for. Its page opens with the rest, which can wait. It needs you to be online, because scores and grades are never kept on the device.

Once you say a file is a transcript or a test report, Kipi looks for the few facts forms ask for and asks **Did Kipi read this right?** **Yes, keep it** saves them as their own note, with the page they came from. When it can't read some of it, such as a scan, it asks you to fill in the rest beside the page. No model does this: it finds the words printed beside each value.

While your record has little in it, **Home** keeps an empty place for what forms ask for most: a grade, a test score, a passport and a deadline. Press one to add it.

Add files with **Add → Files**, or drop them anywhere on the site. One file opens at once. Several, or a whole folder, wait on [Files](#add-many-files). New notes also come from your Claude, an [import](./import.md), or a file you add to your [local copy](./local-copy.md). **Move**, **Privacy** and **Delete** are at the end of a note. A deleted note stays in **Recently deleted** for **30 days**.

## Add many files

**Files** shows each file as it arrives, with its picture and how far along it is.

- **Give them to Claude**: Kipi shows how many files your agent will read, and which stay with you. Then it copies what to ask and opens Claude. Your agent names each file, moves it where it belongs and adds the facts it proves. Each page leaves **Just arrived** once its note has moved. If your agent only [suggests changes](./connect-an-agent.md#levels), they wait for you at the top of **Files** first.
- **What stays with you**: Photos, scans, and anything that looks like a passport, an ID, a visa or a bank statement. Giving files to your agent never includes them.
- **Say what they are yourself**: Kipi guesses from the name. Press the guess, such as **Passport?**, if it's right, or drag the page onto a pile. To answer for several at once, press **Choose several**, pick them, then **They are…**.
- **Go through them**: Each file opens beside its name, issuer and dates, so you can check and fix them. Move with **Next** and **Previous**, or the arrow keys.
- **Not added**: A file that didn't make it stays listed with the reason, such as being empty or over **25 MB**. **Try again** sends it again.
- **Connection lost**: The rest wait and go on by themselves once you're back. Keep the tab open until they're in.
- **Added twice**: Kipi keeps one copy of a file and says it was already there.

## Look through your piles

Press a pile to spread it out where it lies. **Gather by** sorts the same files another way:

- **Kind**: Transcripts, letters, certificates and so on.
- **Month**: When each file came in.
- **What it's for**: The application whose packet names the file, or whose folder holds it.

## Open a file

Uploaded files open in the browser. Nothing you open runs code on the site.

| Kind                    | How it opens                                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------- |
| PDF                     | Page by page, with selectable text.                                                                            |
| Word, Excel, PowerPoint | Laid out in the browser. Macros never run.                                                                     |
| CSV and TSV             | A scrolling table.                                                                                             |
| Images                  | As images. An iPhone's HEIC photo opens in every browser. A photo of you says which passport photo size it is. |
| Audio and video         | In the browser's own player.                                                                                   |
| HTML and SVG            | In a sandbox with scripts off.                                                                                 |
| Markdown                | Formatted, with its links to your notes and files opening them. Pictures show only their descriptions.         |
| Other text              | As plain text. Code, JSON and YAML have no highlighting yet.                                                   |
| Anything else           | Not shown. You can download it.                                                                                |

PDFs, Word files, markdown and other text open beside the note's values, and scroll on their own:

- **See where a value is printed**: Press a value. If the file prints it exactly once, that line lights up, even when the page writes it another way, such as 3.90 for 3.9 or 14 June 2019 for 2019-06-14. If it's printed twice or not at all, nothing lights up.
- **Find in this file**: Type a word above the page, or press `⌘F` (`Ctrl+F`) with the file in focus. `Enter` goes to the next place and `Shift+Enter` to the one before. Accents and capitals don't matter. A scan has no text to find.
- **See its text**: **Text** shows a PDF or Word file as Kipi read it, which is what your agents are given of it, with **Copy as markdown**. If the text is missing, it says why.
- **Make it larger**: Use the plus and minus beside it. On a phone, use two fingers.
- **A PDF with a password**: Kipi asks for it and opens the file on your device. The password is never stored or sent.

Files load only while you are online. A vault document, or a file whose kind you haven't confirmed yet, opens after a passkey check. That check lasts **10 minutes**. A file you just added opens without one for **10 minutes** in the same tab, straight from your device. See [Privacy and approvals](./privacy.md) for what decides a file's class.

## Troubleshooting

- **"Go online to load this file"**: Files aren't kept on the device. Reconnect and open it again.
- **A field won't save**: The value doesn't fit the field's type, or the note is sensitive and you are offline.
- **"A change to it waits for your answer"**: An agent suggested a change to this note. Accept or reject it in **Needs you**.

## Change the background

The site is black, or cream like paper, following your device. To choose one yourself, pick **Black** or **Cream** under **Background** in **Settings**, where they are three round samples. **Like my device** follows your device again. This browser remembers your choice, on every page.
