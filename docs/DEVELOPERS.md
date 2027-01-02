# Adding a developer

How a second or third person joins a project that uses this setup, what they can do, and what keeps the owner in control. Written for one owner and a few developers who all work with Claude Code or T3 Code.

## How the work flows

1. The owner writes or approves an issue with a goal and expected results, and **assigns** it to a developer.
2. The developer runs `/orchestrate #<issue>` on their own computer. The agents build, test and review there.
3. The pull request goes into the integration branch (here called `staging`). The developer merges it when the check and the review are green. If it changes a risky file, GitHub asks the owner, and the merge guard waits for their **Approve**. A pull request of the owner that changes risky files is merged by the owner, because GitHub lets nobody approve their own.
4. The owner releases from the integration branch to production, alone. Only the owner has a Master thread.

The assignee shows who has a piece of work. A session creates an issue when none covers its task, assigns its person before it builds, leaves an issue that somebody else has, and takes its person off, with a note, when it stops unfinished (owner).

Risky files are the ones that `.github/CODEOWNERS` of the project gives to the owner: typically migrations, login and permissions, money, stock or other core data, deployment files and the guards themselves. Keep that list short: a `*` line makes every pull request wait for the owner.

## What the owner does, once per person

- Give the person access to the repository on GitHub, and nothing more: no account on the hosting service, no production database, no secrets folder.
- Make them their own test account on staging. Two people on one account sign each other out.
- Before the first person joins, look at the repository's Actions secrets: anybody who can push a branch can write a workflow that reads them. Remove what is not used.
- Set `TEAM_ROLE="owner"` in `~/.claude/gate/team-setup.env` on the owner's own computer.

## What the developer does, once

Install Git, Node, the GitHub CLI (`gh auth login` with their own account) and Claude Code or T3 Code with their own subscription. Then:

```bash
git clone <this repository> && cd claude-team-setup
bash install.sh            # shows what it would write
bash install.sh --apply
```

Add the line `@CLAUDE.team.md` to `~/.claude/CLAUDE.md`, and fill in `~/.claude/gate/team-setup.env`:

```bash
TEAM_ROLE="developer"
TEAM_GH_REPO="<owner>/<project>"
TEAM_SETUP_REPO="$HOME/claude-team-setup"
```

The other keys are in the README table ("Config: two layers"). In the project folder, once: `git config core.hooksPath .githooks` (git then asks the role guard at every push), and the project's own install steps. Then restart Claude Code, or start a new T3 Code thread, and ask: "What does role-guard do on this computer?" The answer must say developer.

To update later: `git pull`, `bash install.sh`, `bash install.sh --apply`. Changes to the setup itself go through a pull request to this repository.

To get to know the code, ask for the onboarding guide: "Use the codebase-onboarding playbook and explain how <part> works."

## What stops a mistake, and what does not

| Guard | Where it runs | Stops |
|---|---|---|
| `role-guard.js` | Claude Code on the developer's computer, and git itself at every push, through the project's `.githooks/pre-push` or, when git's global `core.hooksPath` is `~/.claude/git-hooks`, through the `pre-push` there | a push to `main` or straight to the integration branch, a release, a version tag, production commands, the Master skill |
| `merge-guard.js` | Claude Code on the developer's computer | a merge without a check receipt and a review, a merge into `main`, and a merge of risky files without the owner's approval on GitHub |
| `CODEOWNERS` | GitHub | nothing by itself on a private repository of a free account: it only asks the owner for a review |

**These guards run on the developer's own computer. They stop accidents and agents, not a person who wants to get past them:** somebody with write access can press Merge on the GitHub page or push from a computer without this setup. Only a lock on a server is a real lock. One of these is enough:

- **Production does not deploy by itself.** Turn automatic deploys off for the production services at the hosting service, so that a push to `main` changes nothing until the owner starts the deploy. Free. The owner then checks that `main` is exactly the commit they released.
- **Developers cannot write to the repository.** Move it to a free GitHub organisation and give developers the Read role; they work in a fork and open pull requests, and only the owner can merge. Free, but the move touches every place that names the repository.
- **Branch protection on `main` and required approval by code owners.** The simplest to live with; on a private repository it needs a paid GitHub plan.

## When a person leaves

Remove their access on GitHub, and their staging account, and re-assign their issues.
