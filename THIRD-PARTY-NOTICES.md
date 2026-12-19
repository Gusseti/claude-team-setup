# Third-party notices

This repository holds unmodified copies of third-party plugins and skills (and one modified copy, `apps/testdeck/`, marked in its row), so one `git clone` rebuilds the whole setup. Each copy keeps its own licence file inside its folder. The copies are not ours: never edit one by hand (see `CLAUDE.md`). Dates are the day the copy was taken from the machine the setup was packaged on.

## Copied

| Name | Version | Upstream | Licence | Copied | Where | Status | Size |
|---|---|---|---|---|---|---|---|
| caveman | 4.1.0 (commit c310c9d300df) | https://github.com/JuliusBrussee/caveman | Apache-2.0 (also `LICENSE-MIT`, `LICENSING.md`, `NOTICE` in the folder) | 2026-11-24 | `plugins/caveman/` | unmodified copy | 25.8 MB |
| ponytail | 5.3.3 (commit 96608e078b2d) | https://github.com/DietrichGebert/ponytail | MIT | 2026-11-24 | `plugins/ponytail/` | unmodified copy | 12.2 MB |
| superpowers | 7.0.2 (tag v7.0.2) | https://github.com/obra/superpowers | MIT | 2026-11-24 | `plugins/superpowers/` | unmodified copy | 2.0 MB |
| savvy-progress | 1.2.1 (commit c871c153ead5; upstream folder `plugins/savvy-progress`) | https://github.com/johnnyvizz/claude-kit | MIT (upstream repository licence; `LICENSE` added, see below) | 2026-11-24 | `plugins/savvy-progress/` | unmodified copy plus the added `LICENSE` | 0.1 MB |
| impeccable (skill) | 4.13.16 (tag skill-v4.13.16; upstream folder `.agents/skills/impeccable`) | https://github.com/pbakaus/impeccable | Apache-2.0 (`LICENSE` added, see below) | 2026-12-16 | `vendor/skills/impeccable/` | unmodified copy plus the added `LICENSE` | 2.3 MB |
| github-issues (skill) | no version; upstream folder `skills/github-issues` (last upstream change to it 2026-10-07, commit d277f399db) | https://github.com/github/awesome-copilot | MIT (`LICENSE` added, see below) | 2026-11-24 | `vendor/skills/github-issues/` | unmodified copy plus the added `LICENSE` | 0.1 MB |
| code-review-and-quality (skill) | no version; upstream folder `skills/code-review-and-quality` at commit 57d90c8b288b | https://github.com/addyosmani/agent-skills | MIT (`LICENSE` added, see below) | 2026-12-16 | `vendor/skills/code-review-and-quality/` | unmodified copy plus the added `LICENSE` | 0.05 MB |
| archify (skill) | 3.3.5 (release asset `archify.zip`, sha256 9bd02384334090925b39bd08475b08853969c123bd8d120e85eefcc11c903277) | https://github.com/tt-a1i/archify | Apache-2.0 (also `LICENSE-MIT`, `NOTICE` and `THIRD_PARTY_NOTICES.md` in the folder) | 2026-12-15 | `vendor/skills/archify/` | unmodified copy | 24 MB |
| security-audit (playbook) | no version; upstream files `security/security-ai-generated-code-auditor.md` and `security/security-appsec-engineer.md` at commit dca2ec4dfad6 | https://github.com/msitarzewski/agency-agents | MIT (`LICENSE`) | 2026-12-16 | `vendor/playbooks/security-audit/` | unmodified copy | 0.05 MB |
| codebase-onboarding (playbook) | no version; upstream file `engineering/engineering-codebase-onboarding-engineer.md` at commit dca2ec4dfad6 | https://github.com/msitarzewski/agency-agents | MIT (`LICENSE`) | 2026-12-16 | `vendor/playbooks/codebase-onboarding/` | unmodified copy | 0.01 MB |
| npm-supply-chain-check (playbook) | V22.5.0 (commit 2c1b87b3dadf; upstream folder `skills/npm-supply-chain-check`, author salemalem) | https://github.com/sickn33/agentic-awesome-skills | MIT for code, CC BY 4.0 for text (`LICENSE`, `LICENSE-CONTENT`) | 2026-12-16 | `vendor/playbooks/npm-supply-chain-check/` | unmodified copy | 0.01 MB |
| pre-release-review (playbook) | V22.5.0 (commit 2c1b87b3dadf; upstream folder `skills/pre-release-review`, author chaunsin, from https://github.com/chaunsin/agent-skills) | https://github.com/sickn33/agentic-awesome-skills | Apache-2.0 (`LICENSE` added, see below) | 2026-12-16 | `vendor/playbooks/pre-release-review/` | unmodified copy plus the added `LICENSE` | 0.03 MB |
| testdeck (app source) | 1.0.2 (tag `testdeck-v1.0.2` of the Toolboks add-ons repository, folder `addons/testdeck`) | the Toolboks add-ons repository (not published here) | MIT (`apps/testdeck/LICENSE`, copyright line kept as upstream wrote it) | 2026-12-18 | `apps/testdeck/` | modified: the Toolboks add-on runtime replaced by a window, a tray icon and a start with Windows; data folder, port check, first-start copy and queue admission changed (see `apps/testdeck/README.md`) | 0.6 MB |
| Onest (font, part of testdeck) | 2.001 | https://github.com/google/fonts (folder `ofl/onest`) | OFL-1.1 (`apps/testdeck/assets/OFL.txt`) | 2026-12-19 | `apps/testdeck/assets/Onest.ttf` | modified: the digits use the font's own tabular figures (`apps/testdeck/assets/README.md`) | 0.1 MB |

**Licence files.** `caveman`, `ponytail`, `superpowers` and `archify` shipped their own `LICENSE`. For `savvy-progress`, `impeccable`, `github-issues` and `code-review-and-quality` the copy had none, so the upstream licence text was added as `LICENSE` in the folder (fetched from the upstream repository's licence file through the GitHub API). That one file is the only addition to any copy. The playbooks are single files or folders out of larger repositories: the licence files of the repository they come from lie next to them (`pre-release-review` carries the one of its first author, whose licence it names).

**What was left out.** Only the `.in_use/` folders that Claude Code writes into a running plugin cache (one empty marker file per process; not in any upstream repository). Everything else that the machine's copy held is in the folder; each copy was compared with the upstream file tree at the version above and holds no file that upstream lacks, except the licence files named above and, for impeccable, five files under `agents/` (`impeccable_*.toml`, `openai.yaml`) that the upstream tag also holds under `.agents/skills/impeccable/agents/`.

**code-review-and-quality.** Taken from the upstream repository directly (the raw files at the commit in the table), not from a machine copy. Its text names three other skills of that repository that are not copied (`security-and-hardening`, `performance-optimization`, `constraint-driven-development`); `core/orchestrate/review.md` says which parts of the skill apply and where the house rules win.

Every plugin and skill that has a permissive upstream licence (MIT, Apache-2.0) is copied; none was refused.

## Refreshing a copy

Replace the whole folder with the new upstream version in one commit with the subject `vendor(<name>): <old> to <new>`, keep or re-add its licence file, and update the row above. Never edit inside a copy. See `README.md`.
