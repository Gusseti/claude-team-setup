# Testdeck takes its gate scripts from a pinned tag (proposal)

Status: proposal only. Nothing in `toolboks-addons` was changed. Compared on 2026-11-24 against `toolboks-addons` at commit `3b01128` (testdeck 0.1.2).

## What differs today

Testdeck embeds six files with `include_str!` (`addons/testdeck/src/integration.rs`) and installs them into `~/.claude/gate` and `~/.claude/hooks`. Compared with the live files (line endings ignored):

| Testdeck copy | This repo | Difference |
|---|---|---|
| `testdeck-client.sh` | `core/gate/testdeck-client.sh` | identical |
| `gate/testdeck-sequencer.js` | `core/gate/testdeck-sequencer.js` | identical |
| `gate/hooks/test-queue-wrap.js` | `core/hooks/test-queue-wrap.js` | identical |
| `gate/jt.sh` | `core/gate/jt.sh` | one text line: the "no test file given" refusal message here also names `--roots . ../server/src` for `--findRelatedTests` (project specific, and newer) |
| `gate/heavy.sh` | `core/gate/heavy.sh` | here: one quoted argument with spaces runs through `bash -c` (the `"npx next build"` form), and the usage comment says so. Testdeck: plain `"$@"` |
| `gate/slots.sh` | `core/gate/slots.sh` | here: the release freeze (`_slot_frozen`, `FREEZE_FILE`, exit 4 in `slot_take`) that `freeze.sh` writes. Testdeck has no freeze |

So the add-on is behind on two features (freeze, one-string `heavy.sh`) and its `jt.sh` has no project-specific path. Every fix made here has to be copied by hand.

## Proposal

**One version field.** `addons/testdeck/gate-pin.json`:

```json
{ "repo": "<owner>/claude-team-setup", "tag": "v0.1.0", "files": {
    "gate/slots.sh": "sha256:...", "gate/jt.sh": "sha256:...", "gate/heavy.sh": "sha256:...",
    "gate/testdeck-client.sh": "sha256:...", "gate/testdeck-sequencer.js": "sha256:...",
    "hooks/test-queue-wrap.js": "sha256:..." } }
```

The tag is the only thing a person edits; the hashes are written by the sync script.

**Fetch or vendor.** `scripts/sync-gate.sh` (run by a maintainer, not by users):

1. Download the six files at `tag` (`gh api repos/<repo>/contents/<path>?ref=<tag>` or `git archive`), check them against `gate-pin.json`, and write them to `addons/testdeck/gate/` (vendored, committed).
2. `integration.rs` keeps using `include_str!` on those paths, so the built add-on is self-contained: **no network access at install or run time, and offline builds work** (the vendored copy is what ships). Only `sync-gate.sh` needs the network; offline it just says "cannot reach the repo, keeping the vendored copy of `<tag>`".
3. CI (or a test in `tests/`) fails when a vendored file's hash differs from `gate-pin.json`, so nobody edits a vendored copy by hand.

**Config.** The scripts now read `~/.claude/gate/team-setup.env` through `config.sh`. The six files above need none of it (they name no project), so Testdeck can install them without the env file. `gate.sh`, `rdb-lock.sh` and friends stay out of the pin.

**Bumping.** In this repo: change the script, `bash scripts/selftest.sh`, update `CHANGELOG.md` and `VERSION`, tag `vX.Y.Z`. In the add-on: edit `tag` in `gate-pin.json`, run `sync-gate.sh`, review the diff of the vendored files, run the add-on's tests (the queue tests in `addons/testdeck/tests`, plus one `jt.sh` run against a fake jest), release a new add-on version. The add-on version notes name the tag it carries.

**Compatibility.** Pin only on tags whose `slots.sh` still honours `TESTDECK_DISABLE`, the `td_*` function names and the exit codes 3 (cancelled) and 4 (freeze). Add a small contract test in this repo (`selftest.sh`) for those three before the first pinned tag.

## Open points

- Where `jt.sh`'s project-specific refusal text should live (a message from `team-setup.env`, or a generic text). Recommendation: generic text in the pinned file, project hint through an optional `TEAM_JT_HINT` key.
- Whether the repo is private. A private repo needs a token for `sync-gate.sh`; the vendored copy keeps users and CI token-free.
