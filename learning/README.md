# Learning: a closed record

The learn step was retired on 2026-12-12 by owner decision, after one last review. Until then a `learn` agent scored every finished batch and queued rule proposals, a weekly review put the unsure ones to the owner, and a setup thread applied the rest. None of that runs any more: no agent, script, hook or rule in this repository writes to this folder.

The two files here are a closed record. Do not add rows.

- `applied.md`: every proposal that changed this repository, with the commit that carries it, and the rejected ones with the reason. Its last section holds the rows of the final review of 2026-12-12.
- `proposals-open.md`: the rows that were still open at the end. Nobody works them; a row the owner still wants becomes a normal change.

The tags in the rule files, such as `(learn B278)`, `(learn R154)` or `(learn G16)`, stay. Each names the batch (`B`, `S`), the proposal (`R`, `G`) or the case its rule came from; `applied.md` and `git log -S '<id>'` give the story. The compaction commit of 2026-12-06 cut the story after the id of nine tags (S19, B278, B525, B508, B513, B518, B516, B532 and B189), so `git log -S '(learn <id>)'` dates those to that commit; their real age is the commit that first added the id.

A rule, script, hook or agent now changes the way the `CLAUDE.md` at the root of this repository says: edit it here, run the three checks, commit, install.
