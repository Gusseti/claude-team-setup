# Open SETUP proposals

Learning points that change this repository (rule files, agents, skills, gate scripts, hooks, installer) and have NOT been applied. The owner decides; nothing here is applied without the owner's word. Procedure: `learning/README.md`. Each learn step appends its new SETUP proposals here (or to `setup-proposals-open.md` in the project's reports folder when `TEAM_SETUP_REPO` is unset). A row leaves this file only when it is applied (it moves to `learning/applied.md` with the commit) or rejected (it moves to the "Rejected" section there).

Size limits to keep in mind: `core/commands/orchestrate.md` at most 36864 bytes (raised from 28672 to 32768 and then to 36864 on 2026-11-24, owner) and `core/skills/master-dispatch/SKILL.md` at most 16384 bytes (`wc -c`); a new line in either must shorten another one.

Migrated on 2026-11-24 from the first project's local list: rows R1 to R18 and G1 to G11 that were open. Project names, issue numbers and project file paths are reworded; the batch ids and the evidence are kept. R3, R6, R9 and the guards G1, G2, G4 to G8 and G10 are PROJECT proposals and went to that project. R19 and R20 were applied (see `learning/applied.md`).

## Rules (text changes)

| # | From | Target | Proposal | Master's view |
|---|---|---|---|---|
| R79 | B324, S34, S35 | evidence for applied rows R40, R41, R42, R48, R69 (no text change asked) | R69: the dead files a sweep left were removed by a later batch in 7 review rounds and 55 minutes. R40: a sweep posted the delta and the final verdicts of both reviewers as one combined comment each although the brief asked for one comment per reviewer. R41: a sweep dropped one line as "conditional"; the Master posted it at intake. R42 and R48: a 2-file doc PR took 5 review rounds; all 3 round-1 blockers were qualifiers lost in cut or rewritten rule sentences, so the sentence check must also cover cut sentences. | Evidence only; R42/R48: consider adding "cut sentences too" to the claim-table line |
| R82 | B327 | evidence for applied rows R26 and R31 (no text change asked) | R26: the race tests named each interleaving per case and ran red on the unfixed code first. R31: 2 weak-assert nits on new race tests in one batch (see also R78). | Evidence only |
| R88 | B326 | evidence for applied rows R31 and R40 (no text change asked) | R31: one weak-assert nit (two `objectContaining({ message })` checks); the category is still missing from the nit-ledger category list. R40: the final delta and the merge-head verdicts were again posted as one combined comment for both reviewers (third thread in one afternoon, see R79): the brief line does not hold, a check in `hooks/merge-guard.js` (one approving comment per reviewer on the head) would. | Evidence; R40: consider the hook check (see G16) |
| R92 | B328 | evidence for R85 (no text change asked) | 6 stale comment or doc nits in one batch: old exit codes, counts and names in file headers and docs after each fix round. | Evidence only |

## Guards (a test or check in this repository that would catch the mistake by itself)

| # | From | Guard |
|---|---|---|
| G37 | project nits issue, comments 7052936586, 7108998684, 7126576975; B250 | `core/gate/testdeck-client.sh` (`td_cache_key`) and `jt.sh`: the result cache printed a stale pass in three reports. (a) The key holds only the environment variables of its own list (`TEST_*`, `CUSTOM_*`, `REAL_DB_*`, `RDB_*`, `CI`, `NODE_*`, `JEST_*`), so two runs that differ only by another variable (a project's seed variables for a randomised or replay run) are one key. (b) A repeat call with the same arguments returned the cached result after the code under test had changed (B250). (c) A failure proof printed "cached 31s ago" as green after a deliberate break of a source folder. The key hashes HEAD, `git diff HEAD` and every untracked file from the top level, so (b) and (c) should have missed: the cause is not visible by reading. Candidates to test on a throwaway repository: an edit in a git-ignored or linked folder, a run started from another worktree than the edit, a same-size edit inside the time resolution of the git index. Proposed: a key that lists extra variable name patterns for the cache key; a reproduction of (c) and a fix of its cause; a selftest case that edits a tracked file between two identical runs and expects a miss. Not started. |
| G42 | B335; project nits issue, comment 7139707053 | `core/gate/clean-worktrees.ps1`: after the rename to `<name>.deleting`, a file handle held inside a descendant folder leaves a half-deleted folder (reported as PARTLY DELETED, finished by hand). Proposed: probe for a held handle in the descendants before any delete, or delete in an order that can be undone, with a case in `core/gate/clean-worktrees.selftest.js`. Seen once; build when it is seen a second time. | Proposal |

## Rejected

Rejected rows move to the "Rejected" section of `learning/applied.md`.
