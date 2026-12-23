# Diary

**Diary** on the site is a place to write when you want to. Nobody has to: your agents file most of what's in your record. Below your days, it shows what you and your agents did in your projects this month, from the [work diary](#work-diary).

## Write in it

Type what happened and press `Enter`. `Shift+Enter` starts a new line. Each line stays exactly as you wrote it, under the day you wrote it. **Edit** opens a day to change it.

Diary notes are sensitive, so only agents you let see sensitive notes can read them. A form or a CV never uses them directly.

## Let your agent take what matters

After a few days, or a few weeks, press **Give them to Claude**. Kipi copies what to ask and opens Claude. Your agent goes through the days it hasn't read yet and adds what matters to the notes it belongs in, such as a deadline, a test date or someone's answer. Then your own words show it: what it took is highlighted, with a link to where it went.

What you wrote never changes. Anything you write after that waits for the next time.

## Work diary

Keep a record of what you build without writing it down. The diary reads your git history on your own laptop and keeps one log for each project: what it is, what you did each month, what it's made with, and pictures from its README. A CV or a form can then name work you'd have forgotten.

It is off until you turn it on.

### Turn it on

You need `kipi` on your laptop, signed in ([Install Kipi](./install.md#command-line)).

```sh
kipi diary show ~/Work    # print what it would log. Nothing leaves the laptop
kipi diary on ~/Work      # turn it on for every repo in that folder
```

The first time, accept **Work diary** under **Proposals** on the site, unless this laptop is set to **Edit**. Your whole history goes in then. After that a project's log updates each time a Claude Code session in it ends, if you have the plugin, and whenever you run `kipi diary log`.

Then ask for what you need:

```text
Write the projects section of my CV for this job, from my Kipi record.
```

### What it logs

- **Your commits only**: The ones under the email git uses (`git config user.email`). A teammate's work never counts as yours.
- **The largest work first**: Features come before cleanups, and up to 12 lines a month. Commits like "bump deps" are counted and not listed.
- **No code**: Commit subjects, the README's first paragraph, and the names of languages and libraries.
- **No secrets**: Keys, passwords, emails and links in a commit message are taken out on the laptop, before anything is sent.
- **No AI**: Git and a few rules do all of it.

Agents add the work git can't see, such as a talk, a design or research. They add a line only while the diary is on.

### Keep something out

- **A client's repo**: Run `kipi diary skip` inside it. This laptop stops sending it at once.
- **One line**: Edit the log on the site or in your local copy. The diary rewrites only the newest month, so an older month stays as you left it.
- **A whole project**: Delete its log. It doesn't come back.
- **Everything**: `kipi diary off`. The logs stay until you delete them.

A log is sensitive, so only agents with sensitive access read it. The exception is a repo your [connected GitHub](./projects.md#connect-github) says is public. If a repo turns private on GitHub, its log closes with it.

### New GitHub repos

With the diary on and [GitHub connected](./projects.md#connect-github), a new repo of yours becomes a project at once, with its description and topics, instead of waiting in **Proposals**. A fork still waits for you.
