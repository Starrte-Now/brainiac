# Connect an agent

Connect Claude, Codex, or any MCP client to your record so it can answer from your facts, file your inbox, and propose changes. Setup needs an internet connection.

## Quick setup

Press your initial in the corner, open **Settings → AI access** and find **Connect an agent**. Pick your agent, and authorize Kipi in the browser.

- **Claude (web, desktop, or phone)**: **Open Claude** opens Claude's connector form, prefilled. Confirm it, choose OAuth sign-in with **Claude's OAuth client (CIMD)**, and authorize Kipi. Turn the connector on in your chat. Your organization may need to allow custom connectors first.
- **Codex**: **Open Codex** opens a setup prompt in the desktop app for you to review and send.
- **Antigravity**: **Copy command** copies a terminal command. Run it, then open `/mcp` in the Antigravity CLI, choose **kipi**, choose **Authenticate**, and paste the code Kipi shows back into Antigravity. Remote Agents can't sign in to Kipi, so use Antigravity on your own computer.
- **Grok**: **Copy and open Grok** copies the URL and opens Grok's connectors. Add a custom connector named Kipi and paste the URL.
- **Any other client**: Under **Another AI**, copy the **Remote MCP URL** (`https://<domain>/mcp`) and add it with Streamable HTTP and OAuth. Kipi needs a client that identifies itself with a client metadata URL (CIMD). Copying the URL does not authorize anything.

Claude also gets Kipi's skill with the connection, which teaches it how to work with your record. There's nothing to install. It can take a day to show in a connection you made before.

### Command line clients

- **Claude Code**:
  ```sh
  claude mcp add --transport http kipi https://<domain>/mcp
  # then open /mcp in Claude Code and authenticate Kipi in the browser
  ```
- **Codex**:
  ```sh
  codex mcp add kipi --url https://<domain>/mcp
  codex mcp login kipi
  ```
  Start a new Codex session after the browser sign-in.

### Local stdio server

For a client that launches local commands (Claude Code, Codex, or T3 Code), or one that can't do OAuth with a client metadata URL, use the CLI ([Install Kipi](./install.md#command-line)):

```sh
kipi login --server https://<domain>
```

Then set the client's MCP server command to `kipi` with the arguments `mcp serve`. Online, the tools, answers, and access are the same as remote MCP. Offline, it answers reads from your local copy and refuses writes ([Local copy and offline use](./local-copy.md#offline-answers)).

## What a new agent can do

Every new agent starts at the floor:

- **Proposes changes**: Each change to your notes waits for you in **Needs you**. Inbox items it adds and questions it asks appear at once.
- **Sees no notes**: A new remote agent sees nothing until you choose notes for it in **Account**. A laptop sees the notes you chose when you ran `kipi login`, and an agent using `kipi mcp serve` on that laptop shares them.
- **No sensitive notes**: Sensitive notes (grades, IDs, health, money, family) stay hidden until you allow them with your passkey.
- **Needs your passkey**: For anything on the approval list ([Privacy and approvals](./privacy.md#what-needs-your-passkey)). No agent can approve. In a chat that can open links, such as Claude's web, desktop and phone apps and Claude Code, Kipi asks right there: open the link, approve, then continue, and the agent goes on by itself. Anywhere else the agent gives you the link, and you tell it once you've approved.

An agent you connected before keeps the access you gave it when it reconnects.

### Levels

| Level       | What the agent can do                                                                                                                                 |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **read**    | Look up, search, and get notes it may see, answer with citations, and gather material for drafts.                                                     |
| **propose** | Read, plus add to your inbox, ask you questions, and suggest changes, which wait for you. It can withdraw its own suggestions.                        |
| **write**   | Propose, plus change notes directly. A change to an existing fact waits (**3 days** unless you change it) before it applies, or until you approve it. |

Every agent connects at **propose**. To change it:

1. Open **Account** and find the agent. A sentence says what it can do, and the words in a box with a small arrow are what you can change. Press one to see its other answers.
2. Press the first underlined words, such as **suggests changes to**, then pick **Read**, **Suggest** (propose) or **Edit** (write).
3. For **Edit**, pick how long a changed fact waits: 1 to 30 days.
4. Choose **Save**. When it gives more access, the button says **Save with your passkey**.

- **More access** (a higher level or a shorter wait) needs your passkey. **Less access** takes effect at once without one.
- After you lower an agent from **Edit**, changes it left waiting no longer apply on their own. They stay in **Needs you** for you.
- A laptop set to **Read** also stops syncing your own edits to its folder. `kipi doctor` lists the ones it held back.

## Choose which notes an agent sees

1. Open **Account** and find the agent.
2. Press the notes in its sentence, such as **no notes yet** or **all your notes**, and keep **Selected notes only** on.
3. Pick notes by name, or open **Folders and note types** to share a whole folder or type. Selecting **Project** shares every current and future project.
4. Choose **Save access** and confirm with your passkey.

- **Narrowing** takes effect at once and needs no passkey. **Widening** needs your passkey.
- A shared note follows its ID across renames and moves. Creating, moving, or retyping a note can bring it into or out of a folder or type rule.
- A link inside a shared note doesn't share its target. The target needs its own match.
- A connection limited to selected notes never gets saved secrets, unrelated settings, history, or form fills. It also can't import, take inbox items to file, undo, or organize: those need record-wide access. Moving notes and changing a note's privacy happen on the site.
- A laptop picks its notes on the **Connect a laptop** page when you run `kipi login`.

### Sensitive notes and direct reads

- "Grades, scores and IDs are **hidden**" is sensitive access. Press it and pick **Shown** to grant it, with your passkey. You can also grant it from a file's page. **Hidden** takes effect at once.
- "It **can't read** your saved passwords" is direct reads, shown once an agent has sensitive access. **Yes** lets an agent with sensitive access and record-wide access read saved secret values in its answers, after a separate passkey check. An identity number that an ID document note names shows only its last 3 characters, and secrets set to **Never fill** stay withheld. Stopping sensitive access also stops direct reads.

### Files your laptop adds

**Files it adds open to your agents** is a choice on a laptop's connection. It lets an agent add a document from a project and put it away in one go, without you naming it first. It's off until you turn it on with your passkey. [Files and scans](./privacy.md#files-and-scans) says what still waits for you.

### Your companies

Once you belong to a [company](./companies.md), each agent's sentence says whether it works in your companies. **Yes** lets it work in all of them, as you and within your role, and needs your passkey. **No** takes effect at once.

## Check activity and disconnect

- **When it was last used**, beside an agent's name, opens its last 50 calls, including direct-read decisions and secrets read by name. Background filing is marked.
- **Disconnect** is under those calls. It ends a remote agent's access at once and keeps it out until you choose **Allow again**. Then it starts over at the floor.
- **Disconnect laptop** ends a laptop's connection. On the laptop itself, `kipi logout` does the same.
- A disconnected laptop still answers from its last sync and shows that time. Kipi can't recall earlier chat messages, copies, or downloads.

## Get your first cited answer

After connecting, ask your agent "what is my current role and since when?" To try the save-and-cite flow:

1. Ask your agent to run Kipi `describe`.
2. In **Account**, choose notes for the agent and select **Project** under **Folders and note types**. Save access with your passkey.
3. Ask your agent to save a real project with one decision. For example: "Use Kipi to create a Project titled BusKoi with the summary: I chose offline timetables for tunnels."
4. Accept its proposal in **Needs you**, then open the project and press **It's right**.
5. In a fresh chat, ask for the decision and its citation.

Under **Settings → AI access**, the time beside the agent opens its last 50 calls, so you can see that it read the project back. Only you can confirm the citation.

## Troubleshooting

- **The agent sees nothing**: A new agent has an empty selection. Choose notes for it in **Account**.
- **The agent can't find grades or scores**: They are sensitive. In **Account**, change **hidden** to **Shown** for that agent.
- **A cloud agent can't reach your site**: Cloud agents can't reach `localhost`. Use your deployed Kipi address.
- **Your client can't sign in**: It may not support a client metadata URL. Use the [local stdio server](#local-stdio-server).
