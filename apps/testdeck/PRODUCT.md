# Product

<!-- impeccable:product-schema 1 -->

## Platform

A native Windows program (egui 0.37 in a winit window, drawn without the graphics card, with a tray icon). Every screen is built from egui panels, labels, buttons, flat rectangles, lines and text.

## Users

One owner on one Windows PC (a PC with many cores and a lot of RAM). The owner runs a team of AI coding agents in parallel worktrees; the agents start jest runs, type checks, builds and full check "gates" through scripts (`jt.sh`, `heavy.sh`, `gate.sh`, `rdb-lock.sh`). The owner glances at Slipway while working on the same PC, mostly to answer: is the PC busy with tests, why is a job waiting, and is something stuck.

## Product Purpose

Slipway is the one program the agents use to test, check and land their work, so they have to remember less. Its core is the machine-wide test queue. Every heavy test job on the PC asks its broker (HTTP on 127.0.0.1:47123) for a turn; Slipway decides how many jobs run at once and how many jest workers each gets, so the PC stays usable and tests finish fast. Success: the CPU is used when the PC is free, the owner's own work stays smooth, and any waiting or stuck job explains itself.

## Positioning

It schedules by the real load of one PC across many agents' worktrees, and it knows the four local MySQL test lanes (A to D) that real-database jest runs need.

## Operating Context

- A standalone app: its own window with a top bar, the packed font Onest (Segoe UI as the fallback, Consolas for commands) and the colour tokens of `src/style.rs`, light and dark.
- Jobs have a kind (`jest`, `tsc`, `build`, `gate`), a requester (an agent worktree name such as `wB470`), a command, a ticket number and, for real-database runs, a lane.
- Real-database lanes A to D each run their own mysqld on fixed ports; lanes start on demand and stop when idle.
- Agents also read `/status`, so any reason shown in the UI must be plain text the broker can send too.

## Capabilities and Constraints

- Five pages: Jobs, Workflows (the running workflows of Claude Code and their agents, read-only), Databases, Cleanup (leftovers, orphans, git worktrees, jest folders), Settings (with AI setup). The old History and Agents pages were not used and are gone.
- The scripts agents run belong to the claude-team-setup repository. Slipway writes nothing under `~/.claude`.
- Keep a thin ribbon of recently finished jobs; drop the slot timeline.
- Leftover processes after a job: shown, killed only on request; automatic kill is an opt-in setting.
- Keep the result cache and show its hit rate.
- `jt-*` run folders older than one day are cleaned automatically.
- Finished git worktrees, old browser profiles and caches of deleted worktrees go automatically when the owner's switch is on. Work that is not merged or not saved goes only by a button that asks once more. Everything removed has a line in `removed.log`.
- Lanes start on demand and are pre-warmed when a real-database job is queued.
- Repaint only on change; no spinners or animation that redraws every frame (Slipway's own CPU must stay under 2% of one core).

## Product Principles

1. Every number explains a decision: show cores and GB, never a percent of 32 threads.
2. A waiting or idle job always says why, in words an agent can also read.
3. The owner's PC comes first; tests use what is free.
4. Calm and plain: a sentence first, everyday words ("Database tests", not `jt.sh --rdb`), the exact command one click away.
5. Never a number the app does not know: a job without a usual time shows no fill and no time left.

## Accessibility & Inclusion

No product-specific requirement established. State is never shown by colour alone: every coloured state also has a word.
