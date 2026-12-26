# Projects

Keep each project as a note with your role, a summary and its sources. Record what you personally did as separate claims, each with the note that backs it. Connect GitHub to bring in your repos and keep their stars and activity current.

## Write down a project

A project note in `facts/projects/` holds your role ("Lead developer (team of 3)"), a summary, and its sources. Keep decisions and the reasons for them in the note's `## Progress` section. Review compares those decisions across projects with the same title ([Competing decisions](./review.md#competing-decisions)).

Changes an agent makes to a project arrive as proposals for you to accept or reject. See [Privacy and approvals](./privacy.md).

## Record what you did

Record each contribution or result as one claim in `facts/projects/claims/`. A claim links to its project and to the dated note behind it.

- "The team shipped BusKoi" belongs in the project's summary.
- "I built the map view" is a personal claim.
- The team's figure for March is a separate claim with team attribution.

For a number, include the unit and the period. For a percentage, say what it is a percentage of. Leave the source empty when you have none, and set attribution to unknown when you aren't sure whose work it was. Review flags both, so neither is passed off as proven.

On the site, pick the project and the source in the claim's form. Links survive moving or renaming either note, and a private source's file name never shows on the claim. A link alone doesn't prove a claim. **It's right** in **Needs you** checks just that claim, and changing its evidence or values later needs your approval again.

## Connect GitHub

1. Open **Account → GitHub** and click **Connect GitHub repos**.
2. Pick the repos on GitHub's own page.
3. Each repo arrives in **Needs you** as a project for you to accept. With the [work diary](./diary.md#work-diary) on, your own new repos skip that step.

Kipi links the installation to your record only after your GitHub sign-in shows you can reach it.

- **What it brings**: The repo's name and link, description, topics, homepage, stars, language, whether it's archived or private, and the date of the last push. Everything else on the project stays yours.
- **Staying current**: Changes to your repos arrive as they happen, and a daily check catches anything missed. Only what changed is written.
- **Private repos**: A private repo's project is sensitive, so only agents you granted sensitive access see it. If a repo turns private later, its project stops updating, and a proposal asks to make the project sensitive.
- **Renamed, moved or deleted repos**: A rename or transfer updates the project. A deleted repo keeps its last snapshot and is marked archived.
- **Saying no**: A repo whose proposal you reject, or whose project you delete, is never proposed again.
- **Values you checked**: A change from GitHub to a value you marked correct waits for your approval.

### Your GitHub profile and merged pull requests

Once a day, Kipi also reads the connected account's public profile and the pull requests you got merged in public repos that aren't your own.

- **Your profile**: A note in `profiles/` keeps your follower count. Add a `name`, `about` or `location` to it, and Kipi flags where GitHub says something else ([Profiles](./profiles.md)).
- **Merged pull requests**: Each repo becomes one project, such as "Contributions to transit-tools/timetables", with how many were merged and the newest **30**. Kipi reads the **20** repos where you have the most. If you already have a project that links one of those pull requests, the proposal adds them to that note.

Both arrive in **Needs you** the first time and keep themselves current after that. An organization's installation brings neither, because it isn't your account.

### Organization repos

On an organization's installation, Kipi reads only the repos your own GitHub account can see there. **Account → GitHub** lists them. The daily check looks again, so a repo you gain access to arrives the next day, and one you lose stops updating and keeps its last state.

### Disconnect

Click **Disconnect** under **Account → GitHub**. Kipi stops reading, and your projects stay. The app stays installed on GitHub until you remove it there.

## Surfaces

- **Site and phone**: Connect, accept proposals and disconnect.
- **Laptop**: Projects sync to your local copy like any note.
- **Agents**: Your Claude reads and searches projects and claims, and sees review's flags. Agents can't connect GitHub.
- **Browser extension**: No part.

## Troubleshooting

- **"Your organization's owner has to approve the app on GitHub first"**: Ask an owner to approve it, then click **Connect GitHub repos** again.
- **"Your GitHub sign-in ran out"**: You revoked the app, or it went six months unused. Nothing is read until you click **Connect again**.
- **"You can see none of its repos on GitHub"**: Your GitHub account has no access to the organization's repos in that installation.
- **"That didn't connect"**: Start again from **Connect GitHub repos**, signed in to GitHub as the account that has the repos.
