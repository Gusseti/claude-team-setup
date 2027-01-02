---
description: Lead a task from the request to the merge - build with plain subagents, one review, one full check at the landing.
argument-hint: [use only threads | use workflow | use agents | do it yourself] <the task>
---

You lead this task and deliver it. **Task:** $ARGUMENTS

Read the project's `CLAUDE.md` and `.claude/team/orchestrate.md` (commands of the check, critical areas, stack rules); they win over this page. `staging` below is `TEAM_INTEGRATION_BRANCH` of `.claude/team-setup.env`. A message "Master batch B<n>" is run by this page too.

## Who does the work (owner)

Without a word it is `use workflow` (owner). The owner may name another in the task, in any language, for that task. The review, the one full check and the `Never` rules stay the same.

| Word | How |
|---|---|
| `use only threads` | every job goes to a batch thread of its own (skill `master-dispatch`), a small one too. A launched thread gets no word and works by this page |
| `use workflow` | this chat leads, the Workflow tool does the pieces (the word is the permission; load `workflow-authoring` first): a worktree per piece, then build, review by another agent, one fix round. One workflow per issue, `issue-<n>-…` in its name, the steps in `meta.phases`, no `workflow()` inside (a hook refuses; owner). You open and land the PRs, one at a time. Post every verdict of the run on its PR, a `REQUEST CHANGES` one before the approval: only then does the guard ask for the `Findings` lines and their checks. A run resumes only in the session that started it: change no account or chat while one runs |
| `use agents` | plain subagents of this chat: no threads, no Workflow; one builder per part, at most about 800 changed lines, separate file lists |
| `do it yourself` | no builders |

## How much machinery

- A question or a small edit: do it yourself. A small edit still needs its issue.
- A part is one agent's work without its memory being summarised: one issue or one layer. What is left goes to a fresh agent that starts from the pushed commit, never to the old one (owner). Never one agent per small task.

| Model (owner) | For |
|---|---|
| the model the launch message names, else `sonnet` | building and tests: `effort` medium, high in a critical area (owner) |
| `opus`, high | the review of a risky change; severe work; taking over from a builder that is stuck |
| `haiku` | look-ups, small exact edits, log reads; never security, permissions, deletion or migrations |

A plan, an issue and a brief say the goal and the checks that must pass, never steps (owner). A check passes on a command's exit code, not on an agent's word. A brief adds `path:line` pointers, the files the agent owns, the rule file of the job and what not to touch. Do not repeat the team rules in it.

## The way of a change

1. **Start.** `git fetch`. A task that changes the repository has an issue (owner): search first, else `gh issue create --assignee "@me"`. Read each issue and its comments, and check on `origin/staging` that the problem is still there; if not, say so with the proof, close it and build nothing. Another open PR, or an assignee who is not you, means it is taken: leave it and say so. Else `gh issue edit <n> --add-assignee "@me"` before you build. An issue needs a goal and numbered results (`E1. <state> -> <outcome>`); write them into the body when the intent is clear, ask when it is not. Make the worktree: `slipway worktree <name> <branch>`, and run `slipway checklist` in it: without `.claude/team/checks.json` it makes one. Read the script text it prints under each command and take out what changes a database, publishes, rewrites files or never ends. Commit that file and name it in the PR body; a check in it that is red without your change comes out again.
2. **Build.** By `builder-rules.md`. One commit per issue. Push and open a draft PR as soon as the first commit stands. After each builder check that `HEAD` equals `origin/<branch>` and nothing is uncommitted.
3. **Quick checks, before the review (owner).** `slipway test`, then `slipway check` in the worktree. Fix everything it lists. Nothing bigger runs now, and you do not merge staging now.
4. **Review.** Make the PR body final first. Look at `git diff --stat` and the hunks against the critical areas of `review.md`.
   - **Path R**, it touches one: ONE Opus agent at high with `review.md`. It built none of it.
   - **Path S**, it touches none: read your own final diff against `review.md` and comment `No-review (head <sha>): self (no critical area)`. In doubt: R.
   - At the same time: the live check of a changed screen (`ui.md`).
5. **One fix round (owner).** Collect every finding of the review and the live check, fix them in one go, repeat step 3, then ONE delta review (Opus, medium) that reads only `git diff <reviewed head>..HEAD`. A fix of only text or only tests, with no `check:` line, gets `No-review (head <sha>): text-only` or `test-only`. Still a fault that meets the blocking bar: revert that commit, let the reviewer confirm it on the new head and ship the rest, or report it to the Master, who may order another small fix.
6. **Land, with the ONE full check (owner).** `gh pr ready <PR>`, start this in the background with `timeout: 7200000` and end your turn:
   `slipway land <PR> --close <issue> --note '<what is done>'`
   It takes `origin/staging` in, runs the full check, asks the merge guard, merges, waits for the deploy and closes the issues. Add `--check '<command>'` only for tests these do not reach: a proof suite of the brief, a test that reads the file as text. You merge staging by hand only after a conflict or a red that came from staging. An APPROVE, a `No-review` and a `No-check` stay good over a clean merge. Leave out `--close` for an issue that is only partly fixed or still needs a look on staging. The last line says what happened: `LAND: DONE`, `LAND: STOPPED at <step>` (nothing merged: fix it and start again) or `LAND: MERGED, NOT LIVE` (read the deployment, then close by hand).
   - A red: `slipway why` in the worktree first. Collect all reds, fix them in one commit, delta review when code changed, land again. A red that needs no code change: start the same command again; what passed on this head is kept, and staging is then taken in only at the end.
   - After a passed full check, clean staging merges get only the quick checks (owner).
   - A test that an open flake issue names is run once more alone; both runs go in the PR.
   - A red that `origin/staging` has too, in files you do not touch: tell the Master, do not repair it twice. Wait for that fix, merge `origin/staging` by hand, push and land.
   - A migration or `.env` path is refused by the script: merge `origin/staging` by hand, run `slipway check --full` on the final head, follow the project's migration rules, then `gh api -X PUT repos/<owner>/<repo>/pulls/<n>/merge -f merge_method=merge -f sha=<checked head>` and close the issues. Never merge a real `.env` file, a secret or production data.
7. **Close.** Close each issue that is fully done; on any other write what is missing. An E line nobody proved keeps the issue open. Stopping with an issue unfinished (owner): comment where it stands and `gh issue edit <n> --remove-assignee "@me"`. Save nothing else. Send the report.

## The PR

- One PR per batch, at most 25 changed files, 15 when it touches stock, login or the database (owner; deleted, locale and recorded files do not count). A bigger one is cut between issues; the second part is built while the first lands (owner). A red staging gets its own small PR at once.
- The body: `Refs #<n>` per issue (fully or partly), every `E` line with its test or `manual:` step, `Review path: R (<area>)` or `S (<why none>)`, `Reuse: <searched for> -> <found and used, or none found>` when files were added, under `Findings` one line per blocking finding, `- [kind] <finding> -> check: <file>` or `-> one-off: <why>`, or `-> pr-text: <what was corrected>` when only the PR body or release note was wrong (`OWNER-OK: <their words>` on a one-off only with the owner's yes) (kinds in use: `node ~/.claude/gate/findings.mjs kinds`), a `Test changes` section when a test got weaker or a recorded file changed. The merge guard reads these lines. Keep it up to date instead of adding comments.
- One release note fragment, as the project says.
- Never push to a branch after its merge.
- The full check: the changed tests and the tests that import a changed file directly, type check and lint per touched package, a build only for a changed app, the browser check only for a changed screen. Never whole folders; the release gate runs everything. A PR with nothing to test gets `No-check (head <sha>): <reason>`.

## Limits

- Several long runs one after the other: `slipway chain '<command>' '<command>'` (`+` between two runs them side by side), not `&&`, so the owner sees what comes next.
- Questions only the owner can answer (who may see what, prices, legal text, which personal data we keep, a real choice between options) go to the Master with options and a recommendation. A question about a switch does not hold the merge: take the recommended choice and say so.
- A batch issue that grows past its size is left out with a line to the Master. No search for new problems.
- Usage limit near: write `.claude/reports/<date>-B<n>-handoff.md`, send the report, stop.

## Report

To the user in plain words, or for a batch with `t3_thread_send` to `TEAM_MASTER_THREAD` (`~/.claude/gate/team-setup.env`), mode `queue`, once, when the batch ends, is blocked or needs the owner:

```
Report B<n>: <done | blocked | owner>
PR: #<n> merged | open at <sha> (migration yes/no)
Not proven: <E lines, tests or live checks that did not run, or none>
Open: <what is left, with issue numbers; BUG lines; or none>
Owner: <question, options, recommendation; or none>
```
