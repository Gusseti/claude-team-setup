# Working as a developer on somebody else's project

Read this when `~/.claude/gate/team-setup.env` does not say `TEAM_ROLE="owner"`. The owner chooses the work, approves risky changes and releases. `orchestrate.md` holds, with these lines on top (owner).

- **Your work is what is assigned to you:** `gh issue list --assignee "@me" --state open`. A task your person gives you follows step 1 of `orchestrate.md`: create its issue or take an unassigned one, with `"@me"`. Do not pick up unassigned work by yourself, and leave an issue that somebody else has. A side problem you find becomes a new issue without an assignee, not extra work in your PR.
- **Branches** are `batch/<login>-<issue>-<slug>` from the integration branch. Never push to that branch or to `main`.
- **There is no Master on your computer:** no `master-dispatch`, no batch threads. "Report to the Master" means a comment on the issue. After a merged schema change run `bash ~/.claude/gate/regen-prisma-clients.sh` yourself.
- **Merging.** You merge your own PR into the integration branch by `orchestrate.md`. Files that `.github/CODEOWNERS` gives to the owner need their approval on GitHub first: finish the review, then `gh pr edit <n> --add-reviewer <owner>` with a comment on what the risky part does and how it was tested. A later change of those files needs a new approval.
- **Never:** `main`, a release, a tag, a production deploy, production data or settings, Railway commands that name production. A production problem goes to the owner at once.
- **Questions** go in a comment on the issue with the project's label for owner decisions. Do not guess.
- When a guard refuses something you think is right, ask the owner. Never work around it, switch it off or set `TEAM_ROLE` to `owner`.
