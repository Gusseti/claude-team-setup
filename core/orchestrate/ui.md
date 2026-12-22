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

- **When and where.** A PR whose expected results are visible in the UI: on the final PR head, on a local stack, before the merge. The project overlay names the command that starts the stack, its test login and its database. This check takes the place of the staging check; it is not a second one. When the overlay names no local stack, the check runs on staging after the merge, and the report says `Live check: on staging after the merge (no local stack named)`. What a local stack cannot show (the deploy itself, a connected service) is still proven on staging. A PR of the no-test lane has no live check before the merge (`lanes.md`).
- **On staging** it starts only when the web app, not only the version endpoint of the API, serves the merge commit. The project's `CLAUDE.md` names the URL, the test accounts and their files under `~/.claude/secrets/` (password on line 2 after `password=`). Type a staging password into the STAGING login form only, never production, never a local stack, never printed or committed; fill by element reference.
- **Account and company.** Name the account and a company whose modules and work mode match the batch, check that the account has no forced password change, and claim the login on the batch's dispatch-ledger line until its DONE line (one thread per login).
- **What to look at.** As an ADMIN and as a USER, at desktop and phone width, light and dark; a screenshot goes into the report.
  - A page one role cannot open is still opened as that role: it is refused with no content, and the PASS line says so.
  - An element that sits on every page (header, top bar, floating button, shared layout) makes each of those pages a changed page: also open the one with the longest title at 390 px.
  - A title or chip the brief names that a finding breaks is FAIL, never PASS.
- **A write check** picks its fixture from the list endpoint first (unique code, task nobody holds).
- **A finding** is checked against the screen's source before an issue is filed. Found before the merge, it is fixed in the same PR; found on staging, it goes back as a fix PR before the issue closes.
- **A screenshot in the PR**, when an expected result wants one: `gh pr comment <n> --attach '<file>#<what it shows>'` (demo data only), before the batch reports done.

## A disposable test company (owner)

When the test companies on staging lack a module or work mode the batch needs, the batch may create one disposable test company there with those modules and that work mode, and deletes it at close. The cleanup selects by company id, never by name or pattern, and prints the ids before it deletes. The project overlay names the tag such a company carries.
