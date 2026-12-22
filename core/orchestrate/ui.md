# Screens and live checks

## Building a screen

- Load the `impeccable` skill for a change of layout, components, styling or behaviour. The project's `docs/design.md` decides how things look, are named and behave; read it first and update it when a pattern is new. Do not let the skill write a `PRODUCT.md` or `DESIGN.md`.
- Raise the craft of what was asked. No redesign unless the brief asks for one.
- Labels, keyboard, focus and semantic elements are part of the job.
- At 390 px nothing scrolls sideways. A design frame named in the brief is compared with your screenshot.

## The live check (owner)

Once per PR, for each changed page, by the lead, beside the review.

- **Where.** On a local stack in a second worktree of the PR branch (`new-worktree.sh <batch>-live live/<batch> <PR branch>`); the project's overlay has the command and the login. After a schema change run `own-prisma-client.sh` there first. When a local stack cannot show it, on staging after the merge, once the web app serves the merge commit.
- **How.** One script per look, started with `bash ~/.claude/gate/heavy.sh node <script>`, that closes its browser also after an error.
- **What.** As ADMIN and as USER, desktop and 390 px, light and dark, plus every write the change touches. A page a role may not see is opened as that role and must refuse. A shared part (header, layout) is checked on the page with the longest title too. What you did not look at is `not checked`, never PASS.
- **After a fix** run `git merge --ff-only <PR branch>` there, build again, and look only at the pages the fix changed.
- **Staging logins** come from the files the project's `CLAUDE.md` names. Type a staging password only into the staging login form, never print or commit it. A new login ends the other session of the same account, so use only the account your batch message names. Write only in a test company, never in the owner's demo company, and remove what you made. Note a setting before you change it and put it back.
- **A test company of your own**, when no other has the module you need: make it through the app, delete it at the end by its id, never by a name pattern.
- A fault found before the merge is fixed in the same PR; one found on staging gets a fix PR before the issue closes.
