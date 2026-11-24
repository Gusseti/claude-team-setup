# Applied SETUP proposals

Every proposal that changed this repository, with the commit that carries it. A SETUP proposal is applied only on the owner's word (`learning/README.md`). Rejected proposals are listed at the end with the date.

## Applied through a learn commit

| # | From | What | Commit |
|---|---|---|---|
| R19 | B278 | Batch size: count the files (grep) before building or grouping; a group over about 15 files is one batch per issue, also for one issue alone, and a builder over the cap reports to the Master to split instead of building. B278 ran 89 files against the 15-file cap and took 90 minutes. Rules: `orchestrate.md` PR sizing, `SKILL.md` batch building. | ac10d1e |
| R20 | B278 | Staging reds: a staging red gets its own small fix PR at once, never an item in another batch, also when a batch caused or found it. A staging red sat over 2 hours inside a large batch in B278. Rules: `orchestrate.md` PR sizing, `SKILL.md` learn rule (1). | ac10d1e |

## Applied on 2026-11-24, second round (owner: "Apply all, with briefs.md" and "All as recommended")

The full text and evidence of each row is in the history of `learning/proposals-open.md` (last version with all rows: commit bc5b981). Rows that were one edit share a commit. `briefs.md` is the new file `core/skills/master-dispatch/briefs.md` (commit 4636957), read when a brief is written and outside the `SKILL.md` size cap.

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R1, R8, R25, R28, R34 | B273, B274, B287, B288, B293 | One proof set: related tests of each changed source file, importers on a changed signature, SQL or runtime behaviour (a new export pulls none), suites that assert a changed output, a rerun on the final head, and the PR body lists what ran and what did not. Over the related-tests limit the batch runs the touched area and the importers it names (owner decision). | `orchestrate.md` step 4, `SKILL.md` batch template | 85216bb |
| R2, R44, R46 | B272, B309, B307 | Old names are grepped across the whole repository, also for removed and moved content; a grep stands behind every "only", "all", "every", "no" or count claim and every number or identifier a comment names; reviewers grep their own claims. | `orchestrate.md` self-check (3), `reviewer.md` | cf3d651 |
| R26, R30, R31, R47, R65 | B287, B291, B292, B308, B319 | A test fails when one fix hunk alone is reverted; the PR body names the test per hunk and per interleaving and any branch without one; a moved test keeps the exact assertion, role and record state. | `orchestrate.md` self-check (6), `briefs.md` (test moves) | 81d801b |
| R4, R12, R17, R53, R61 | S20, S23, B285, B313, B317 | The Master checks the premise before a brief (each item's own grep, counts from grep output, a behaviour claim against its test, paste text, the shared callee before "N call sites"); a nit's suggested fix is a hint; a named bug shape is fixed across the folder; a tool the batch builds runs on its own leftovers. | `briefs.md`, `orchestrate.md` nits rule and self-check (15) | ae5622c |
| R40, R51 | B304, B312 | Each reviewer's verdict is its own PR comment, posted when the review ends, with the head SHA; the orchestrator's ruling is a separate comment; a late commit needs a delta verdict from every reviewer that ran. | `orchestrate.md` Reviews | 1e9e6c1 |
| R41, R55 | B305, B314 | The batch counts the open lines of its tracking comment against its report; the Master does the same count at intake and posts what a report calls dropped; the brief says nothing is dropped as low value. | `orchestrate.md`, `SKILL.md` Incoming reports, `briefs.md` | 176b463 |
| R42, R48, R57 | S25, S26, S27 | A rewritten doc paragraph is proven sentence by sentence (a row per sentence, the proof is the code line, greps cover the whole repository); the reviewer checks what a sentence says and a false statement is blocking. | `reviewer.md`, `briefs.md` | c0ea39f |
| R24 | B284 | A nit with a wrong premise is fixed only as far as the premise holds (owner decision: yes). | `orchestrate.md` nits rule | 108dfb0 |
| R43 | B306 | A review point that offers two fixes takes the smaller one; unasked code is a nits line. | `orchestrate.md` nits rule | b873027 |
| R33 | B289 | A changed list query carries a timing run on about 10,000 rows. | `orchestrate.md` self-check (16) | 972058d |
| R59 | B315 | A new checker gets edge-case fixtures, a planted negative and one run over the tree. | `orchestrate.md` self-check (9) | 385d7c5 |
| R63 | B316 | Read a shared sink before changing what it receives. | `orchestrate.md` self-check (17) | a2f05e6 |
| R58 | B315 | Text-only fixes use up no fix round; a leftover takes a reason tag of the brief. | `orchestrate.md` step 6 | 1b1478a |
| R56 | B314 | Leftover lines in the PR's own files go back to the builder before the merge (owner decision: option a). | `orchestrate.md` step 6 | 05956dd |
| R50 | B310 | A bug fix states its cause as proven or not proven; not proven leaves one tracked line (owner decision: option b). | `orchestrate.md` Lessons | e16e31d |
| R71 | S32 | A thread ticks a tracked line another thread left for it, with the PR number. | `orchestrate.md` sweep lane | f043dc7 |
| R62 | B316 | A batch never touches the labels or status of a rolling shared issue. | `orchestrate.md` Tracker | ec540d2 |
| R21 | B286 | A contract step is ready only when the release that adds its reader is live on production. | `orchestrate.md` schema work | 4c251ad |
| R11 | S22 | The sweep pre-launch count moves an item that touches more than about 3 files. | `SKILL.md` | 884c758 |
| R68 | B320 | A read-only check answers an owner question before it is passed on. | `SKILL.md` Incoming reports | 9c40dee |
| R38 | B302 | The full gate runs after 10 merged PRs or 2 hours, with threads alive; it waits for both queue slots (owner decision: option c with the trigger of b). A project whose own rules say "gate only when no builder is testing" must change that line too. | `SKILL.md` Status file | c89cdb2 |
| R45 | B307 | A reproduced bug in a file the PR changes is blocking and fixed in the PR (owner decision: option a). | `reviewer.md` | fd544c3 |
| R60 | S28 | No more sentence-by-sentence doc sweeps; a doc line is fixed when a guard or a reader reports it (owner decision: option c). | `briefs.md` | 857534c |
| R10 | B279 | An optional brief item is left out when its files overlap a red or a live batch. | `briefs.md` | 11fbf62 |
| R16 | B282 | A nits item deferred twice gets its own batch or is closed. | `briefs.md` | dfab558 |
| R29 | B288 | A one-line nit in a barred folder joins the next brief for that area (owner decision: option c). | `briefs.md` | ef05a6d |
| R18 | B285 | An item whose proof needs staging credentials is ticked after the proof is run. | `briefs.md` | df71a47 |
| R13 | B281 | Dependabot minor and patch bumps go as one combined batch PR. | `briefs.md` | ce5eab7 |
| R14 | B281 | A merged dependency bump is logged as `DEPS STALE` until the shared install is refreshed. | `briefs.md` | 4060ce0 |
| R15 | B281 | One staging smoke after a merged runtime dependency bump (owner decision: option a). | `briefs.md` | 1a09365 |
| R36 | B296 | A test-move batch names 8 to 10 files and about 50 reads. | `briefs.md` | c29e488 |
| R66 | B318 | A batch on a shared recorded file merges early, and only one such batch runs. | `briefs.md` | dcc67f8 |
| R69 | S33 | A dead-file sweep lists every candidate first. | `briefs.md` | 7cc86f6 |

Guards applied in the same round:

| # | From | Guard | Commit |
|---|---|---|---|
| G3, G11 | B272, S23 | `core/gate/nits-lint.sh`: a read-only check of the open lines of the rolling nits issue. It prints a line without a reason tag (G11) and a line whose cited file is gone from the integration branch or whose cited line is past the end (G3). Tested by the selftest on seven sample lines; not yet run against a real issue. It does not check that a tag is the right one for the item. | 5ecaa79 |

## Applied before this repository tracked proposals (2026-11-24)

Tools built on 2026-11-24 (owner: "build the tools"); details in `core/gate/README.md`, "Master tools":

| # | Tool | Where | Tested how | Not tested |
|---|---|---|---|---|
| T1 | Regenerate both shared ORM clients | `core/gate/regen-prisma-clients.sh` (`--check` is read-only) | check mode on both clients, the missing-token case, the no-op run, the trap chain | the generate step itself (batches were running tests and both clients were current); first real run is the next migration merge |
| T2 | Template warm-up before the gate | `core/gate/gate.sh` (`warm` mode; `full-jest` and `scoped-jest` call it first) | `gate.sh warm` on lane A: template ready in 19 s, 4 harness tests pass | inside a full gate run (none had run yet) |
| T3 | Freeze guard | `core/gate/freeze.sh`, the check in `slots.sh` `slot_take` | against a scratch freeze file: a frozen run exits 4 (also through `heavy.sh`), the override, a nested gate run, an expired file | a real freeze during a release |
| T4 | Release preflight gate | in the project repository: its release script and a migration preflight (merged 2026-11-24) | 75 tests (release script, preflight CLI on throwaway repositories), dry run prints the summary; one Opus review and 5 Terra rounds | a real `--write` with a migration that needs review (unit-tested only; filed as a nit) |
| T5 | Ratchet lane cost | `core/gate/learn-metrics.mjs` (`ratchetLaneRuns`, `ratchetLaneMin`) | pattern cases; B272 8 runs 13 min, B269 9 runs 5 min, B273 2 runs under 1 min, S20 1 run 1 min (upper bound) | none |
| G9 | Merge guard | `core/hooks/merge-guard.js`, a PreToolUse hook on Bash and the T3 merge tool | self-check (10 real comment shapes, a throwaway git repository), 11 real PRs through `--check`, 5 piped hook payloads, and one live refused `gh pr merge` | a refusal of the T3 merge tool in a live thread (piped only) |

Rule changes applied on 2026-11-24 (owner: apply the pending proposals; they are in the rule files and tagged `(learn ...)`): the ratchet lane per PR, verdicts posted as PR comments, the delta review for late commits, the 8 Master learn rules in `SKILL.md`, a reviewer nit must cite a diff line. G9 is the merge guard above: it refuses a merge in a guarded repository when no review verdict comment approves the PR head; a clean merge of the base on top of an approved commit passes; the waiver comment is `No-review (head <sha>): <reason>`.

## Rejected

| # | From | Proposal | Rejected | Reason |
|---|---|---|---|---|
| R5 | B272, B275 | Follow-up fixes steered into an open PR run only the suites the fix names. | 2026-11-24 | Already covered: `orchestrate.md` step 4 says "do not rerun passing suites" and "rerun only failed files and the type check". |
| R7 | B269 | The third proposal of the B269 learn step. | 2026-11-24 | No text exists to apply; it is only in one project's learning ledger. |
| R27 | B290 | `issue-ledger.sh` skips umbrella issues the Master holds. | 2026-11-24 | Already covered: `orchestrate.md` Tracker says a parent whose sub-issues carry the work gets status `backlog`; the Master sets it with `issue-status.sh backlog <n>`. No script change. |
| R32 | B295 | A lighter review for test-only PRs. | 2026-11-24 | The evidence (B294, B297, B300, B308, S25, B309) supports today's rule: both reviewers on every PR. |
