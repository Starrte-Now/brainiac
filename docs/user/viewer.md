# Viewing and editing notes

Every note and file opens in one pane, with its fields beside its body. The site works the same in desktop and phone browsers.

## Find a note

- **Tree** (site): The folder tree lists your notes, with a search box. On a phone, open it with **Your notes**.
- **Go to a note** (site): Press `⌘K` (`Ctrl+K` on Windows and Linux) to jump to any note, or to a page such as **Account**. Every word you type must appear in the note's title, path, or uploaded file name, so "ielts" lists your IELTS notes. It works offline.
- **Laptop**: Your notes are markdown files in your folder. See [Local copy](./local-copy.md).
- **Agents**: Ask your Claude. It searches and cites notes by their stored values. See [Connect an agent](./connect-an-agent.md).

Answered questions stay in your record for your agents, but the tree and **Go to a note** hide them. You answer questions on the **Questions** page ([Questions](./questions.md)).

## Edit a note

The note pane shows a form for the fields its type defines and the body as markdown source with a preview beside it. Edits save as you type and reach your other open tabs and devices right away.

- **Fields**: Each field gets the input its type asks for. Invalid input is never sent. A date saves when you leave the field or press `Enter`, so a half-typed year never lands. A yes or no field is a switch and saves when you flip it.
- **Body**: Kipi saves your text exactly as you typed it. It never rewrites the rest of the file.
- **Checked values**: Changing a value you marked correct in review asks for your passkey. The edit waits in the field until you approve it, and the new value is unchecked until you mark it correct. See [Privacy and approvals](./privacy.md).
- **Checked values**: Changing a value you marked correct in review asks for your passkey. The edit waits in the field until you approve it. See [Privacy and approvals](./privacy.md).
- **Missing from search**: If Kipi can't index a note, the note says so and offers **Retry**. The overview lists the ones search can't find at all. The note is saved and still opens. Search finds it again once the retry finishes.
- **Sensitive notes offline**: A sensitive note saves only online. Offline, you can read it but not edit it.
- **Changes from elsewhere**: An edit from another tab, your phone, your laptop or an agent appears at once. It doesn't move your cursor or drop what you are typing. If two devices change the same field, Kipi keeps both values and asks you to choose in **Proposals**.

The site doesn't create notes. New notes come from your Claude, an [import](./import.md), or a file you add to your [local copy](./local-copy.md). The note pane can move a note to another folder and delete it. A deleted note stays in **Recently deleted** for **30 days**.

## Open a file

Uploaded files open in the browser. Nothing you open runs code on the site.

| Kind                    | How it opens                                                        |
| ----------------------- | ------------------------------------------------------------------- |
| PDF                     | Page by page, with selectable text.                                 |
| Word, Excel, PowerPoint | Laid out in the browser. Macros never run.                          |
| CSV and TSV             | A scrolling table.                                                  |
| Images                  | As images.                                                          |
| Audio and video         | In the browser's own player.                                        |
| HTML and SVG            | In a sandbox with scripts off.                                      |
| Other text              | As plain text. Code, JSON and YAML have no highlighting yet.        |
| Anything else           | Not shown. The pane says there is no viewer for that file type yet. |

Files load only while you are online. A vault document, or a file whose kind you haven't confirmed yet, opens after a passkey check. That check lasts **10 minutes**. See [Privacy and approvals](./privacy.md) for what decides a file's class.

## Troubleshooting

- **"Go online to load this file"**: Files aren't kept on the device. Reconnect and open it again.
- **A field won't save**: The value doesn't fit the field's type, or the note is sensitive and you are offline.
- **"A change to it waits in Proposals"**: An agent proposed a change to this note. Accept or reject it in **Proposals**.
