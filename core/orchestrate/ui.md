# Orchestrate: UI work

Read this file before you write the brief of a UI job, build a screen or run a live check.

## Building a screen

- The brief of a job that changes layout, components, styling or behaviour names this file and says "load the `impeccable` skill and apply it to this task" (a copy or typo fix follows the triage).
- `docs/design.md` is the only source of truth for layout, components, tokens, spacing, colour, type, behaviour and names. Read it first, follow it, and update it in the same change when a pattern is new or changed. A project without one gets a short one from what the existing screens do.
- Accessibility is part of the job: semantic elements, labels, keyboard, focus.
- Use `impeccable` to raise the craft of the work you were asked for, not to redesign, unless the brief asks for a new look.
- **No second design file.** `impeccable` likes to write `PRODUCT.md` and `DESIGN.md` with its `init` and `document` commands: do not run them. When it wants product or design context, read `docs/design.md` (and the README) and feed that in; skip its `context.mjs` step. A design-system change it proposes goes into `docs/design.md`. A finding of its design hook or closing review is fixed or skipped with a short reason; never stop to ask the user.

## The live check (owner)

Each changed page is live-checked once per PR, in a browser (T3 `preview_*` or the built-in one), by you and not by a builder.

- **When and where.** A PR whose expected results are visible in the UI: on a local stack, before the merge, at the same time as the review and the full check. The project overlay names the command that starts the stack, its test login and its database. This check takes the place of the staging check; it is not a second one. When the overlay names no local stack, the check runs on staging after the merge, and the report says `Live check: on staging after the merge (no local stack named)`. What a local stack cannot show (the deploy itself, a connected service) is still proven on staging. A PR of the no-test lane has no live check before the merge (`lanes.md`).
- **A worktree of its own.** The full check builds in the PR's worktree, and a stack that serves from the same build folder breaks. Start the stack in a second one: `bash ~/.claude/gate/new-worktree.sh <batch>-live live/<batch> <PR branch>`; `clean-worktrees.sh` removes it after the merge. A batch that changes the database schema has a client of its own in its worktree: there the live check runs after the check, in that worktree.
- **A script that drives a browser** (Playwright, headless Chrome) starts as `bash ~/.claude/gate/heavy.sh node <script>`, so Testdeck sees it and gives it its share. One script does all the steps of one look and closes its browser at the end, also after an error.
- **After the fix round** (owner) look again only at the pages whose files, or a shared component they import, the fix changed: `git merge --ff-only <PR branch>` in the live worktree, start the stack again with a new build. The PASS line names the head of each look. No fix on a screen: no second look.
- **On staging** it starts only when the web app, not only the version endpoint of the API, serves the merge commit. The project's `CLAUDE.md` names the URL, the test accounts and their files under `~/.claude/secrets/` (password on line 2 after `password=`). Type a staging password into the STAGING login form only, never production, never a local stack, never printed or committed; fill by element reference.
- **Account and company.** Name the account and a company whose modules and work mode match the batch, check that the account has no forced password change, and claim the login until your DONE line: append `<UTC time> LOGIN B<n> <account>` to the ledger, `<main root>/.claude/reports/dispatch-ledger.md` (the only one; one thread per login, so read its last LOGIN lines first).
- **What to look at.** As an ADMIN and as a USER, at desktop and phone width, light and dark; a screenshot goes into the report.
  - A page one role cannot open is still opened as that role: it is refused with no content, and the PASS line says so.
  - An element that sits on every page (header, top bar, floating button, shared layout) makes each of those pages a changed page: also open the one with the longest title at 390 px.
  - A title or chip the brief names that a finding breaks is FAIL, never PASS.
- **A write check** picks its fixture from the list endpoint first (unique code, task nobody holds).
- **A finding** is checked against the screen's source before an issue is filed. Found before the merge, it is fixed in the same PR; found on staging, it goes back as a fix PR before the issue closes.
- **A screenshot in the PR**, when an expected result wants one: `gh pr comment <n> --attach '<file>#<what it shows>'` (demo data only), before the batch reports done.

## A disposable test company (owner)

When the test companies on staging lack a module or work mode the batch needs, the batch may create one disposable test company there with those modules and that work mode, and deletes it at close. The cleanup selects by company id, never by name or pattern, and prints the ids before it deletes. The project overlay names the tag such a company carries.
