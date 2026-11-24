# Applied SETUP proposals

Every proposal that changed this repository, with the commit that carries it. A SETUP proposal is applied only on the owner's word (`learning/README.md`). Rejected proposals are listed at the end with the date.

## Applied through a learn commit

| # | From | What | Commit |
|---|---|---|---|
| R19 | B278 | Batch size: count the files (grep) before building or grouping; a group over about 15 files is one batch per issue, also for one issue alone, and a builder over the cap reports to the Master to split instead of building. B278 ran 89 files against the 15-file cap and took 90 minutes. Rules: `orchestrate.md` PR sizing, `SKILL.md` batch building. | ac10d1e |
| R20 | B278 | Staging reds: a staging red gets its own small fix PR at once, never an item in another batch, also when a batch caused or found it. A staging red sat over 2 hours inside a large batch in B278. Rules: `orchestrate.md` PR sizing, `SKILL.md` learn rule (1). | ac10d1e |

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

(none yet)
