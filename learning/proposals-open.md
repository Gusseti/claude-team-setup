# Open SETUP proposals

Learning points that change this repository (rule files, agents, skills, gate scripts, hooks, installer) and have NOT been applied. The owner decides; nothing here is applied without the owner's word. Procedure: `learning/README.md`. Each learn step appends its new SETUP proposals here (or to `setup-proposals-open.md` in the project's reports folder when `TEAM_SETUP_REPO` is unset). A row leaves this file only when it is applied (it moves to `learning/applied.md` with the commit) or rejected (it moves to the "Rejected" section there).

Size limits to keep in mind: `core/commands/orchestrate.md` at most 28672 bytes and `core/skills/master-dispatch/SKILL.md` at most 16384 bytes (`wc -c`); a new line in either must shorten another one.

Migrated on 2026-11-24 from the first project's local list: rows R1 to R18 and G1 to G11 that were open. Project names, issue numbers and project file paths are reworded; the batch ids and the evidence are kept. R3, R6, R9 and the guards G1, G2, G4 to G8 and G10 are PROJECT proposals and went to that project. R19 and R20 were applied (see `learning/applied.md`).

## Rules (text changes)

| # | From | Target | Proposal | Master's view |
|---|---|---|---|---|
| R23 | B275 (loose end of its learn report) | `core/gate/jt.sh` | `bash ~/.claude/gate/jt.sh --rdb <file> -t <test name>` reports the whole suite as skipped. Fix the name filter in `jt.sh` before the next builder uses `-t`. | Apply (script fix; prove it with a temporary test file) |
| R73 | B322 | builder self-check in `commands/orchestrate.md` | Duplicated logic has no builder check although the nit ledger shows it in 22 batches. Proposal: before the report, grep the touched files and their test folder for a second copy of a predicate, a query text or a helper the change edits; one shared copy, or say why two. B322: one guard query was copied into 8 test files, so one hint change had to touch all 8. | SMALL (one line; check the file size against its cap first) |

## Guards (a test or check in this repository that would catch the mistake by itself)

| # | From | Guard |
|---|---|---|
| G3 | B272 | A `backlog.sh` check that refuses a nits-issue brief whose cited `path:line` no longer matches the integration branch. |
| G11 | S23, also S24 (the 3 leftover items S24 cleared were untagged nits items; same cost as R12) | A check in the nits-comment step (the sweep or batch poster, or `backlog.sh`) that refuses a checkbox line without a `[reason: other-batch \| risky \| big]` tag. Would have stopped S23's three untagged items before posting; the rule already exists (`orchestrate.md`, "Fix nits in scope first"), so this makes it mechanical. S33: 7 leftovers were tagged `big` although the brief said a larger leftover becomes a real issue; the check sees that a tag is present, not that the tag is allowed for the item. The dispatcher turned 6 of them into one issue. |
| G16 | B301 | `hooks/merge-guard.js`: read the latest verdict of each reviewer, not the first verdict line of a comment, and refuse the merge when a reviewer's latest verdict asks for changes, unless the comment states the fix-loop exception of `orchestrate.md` step 6 (the orchestrator ruled the open points below the blocking bar after round 2, with a final strong-model approval). In B301 a PR merged on the strong-model approval while the second reviewer's last verdict asked for changes; the rule allowed it, the hook did not check it. Depends on the owner's answer to the project question (which text gives: the project merge rule or step 6). Second case, B304: one comment held two verdicts (approve, then request changes) and the hook read only the first; the later head passed on one reviewer's delta approval. Third case, B305: the head passed on one reviewer's delta approval alone. B312, consistent with the proposal: a second-reviewer request for changes was followed by the same reviewer's approval of the fix before the merge; a latest-verdict-per-reviewer check passes that PR. B322: the hook accepts any approving verdict on the head, so a tests-only fix PR merged on the second reviewer alone, with no strong-model verdict, against the rule "strong model on every PR". Owner question: must the hook require the strong-model verdict on the head (with the stated exception for type-only PRs)? |

## Rejected

Rejected rows move to the "Rejected" section of `learning/applied.md`.
