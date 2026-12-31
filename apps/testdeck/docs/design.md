# Slipway design

How the Slipway pages look and behave. Product context is in `../PRODUCT.md`. The owner approved this look as a mock on
2026-12-19, and the compact sizes on 2026-12-23: as much as possible fits without scrolling.

## Platform

egui 0.37 in a winit window, drawn by the processor (`src/raster.rs`): panels, labels, buttons, flat rectangles and text. The font is Onest
(`assets/Onest.ttf`, a variable font; `assets/README.md`), with Segoe UI and egui's own fonts as the fallback; commands
are in Consolas. No spinner and no animation.

## Tokens

Colours, text sizes and weights are in `src/style.rs` (a light and a dark palette) and reach the pages through
`src/ui/theme.rs`. A page never writes a hex value. The palette follows Windows unless Settings says light or dark.

- Text: ink for names and values, muted for what explains them.
- Categories (`naming::Cat`): Tests green, Checks blue, Builds purple, Browser checks pink, Scripts teal, Release gate and test work
  without a ticket orange, other programs grey. Each has a strong tone (squares, dots) and a pale one (the fill of a row).
- Sizes: text 13, small lines 12, the name of a group 14, the sentence of a page 17. A row of a job is 28 px high, one
  line. What can be pressed is `PRESS` (28 px) high, a name in the machine box and a switch 24 px.
- Red is for failed and destructive only. Every coloured state also has a word.
- The digits of the font all have the same width, so a running clock does not move the text beside it.

## Names

`src/naming.rs` gives every job its name and its category from its kind and command: "Tests for this change", "Database
tests", "Lint, client". A command it does not know keeps its own name under the category of its kind. The test beside it
holds real commands of the history.

## Pages

Jobs, Workflows, Databases, Cleanup, Settings (`crate::PAGES`, the top bar of `src/app.rs`). The bar holds the controls of the Jobs page
at its right end: "I am using the PC" and "Pause queue". Each page starts with one line: a sentence and muted words
(`theme::head`).

- Jobs: the machine box, Changes, notes (stalled job, stopped lane, leftovers, broker), the running rows in the
  order of the categories, Waiting, Just finished, Other programs, Last 30 minutes. From `theme::NARROW` up a column of 250 px beside the list holds
  Teams, or the details of the picked job with Back; under it Teams comes after Changes, and the details take the place of
  the list, with Back. Nothing is picked by itself.
- Changes (`changes.rs`, `steps.rs`, `ui/landings.rs`): one row per worktree with work in it, over the steps Start, Build,
  Test, Review, Check, Turn, Merge, Live; only when there is one, stopped first, then the furthest, then by age. The row
  says in plain words what goes on. Red is only for a landing that stopped; the script's own words are in its hover text.
  The steps before Check are read from git and the jobs and are a guess: a red test is Build again, and Review means the
  quick checks passed and no file changed since. The heading with the names of the steps stays at the top while the
  changes scroll. From `landings::WIDE` (680 px) the steps stand beside the words, else under them. A worktree in which nothing happened for 45 minutes, or since its team reported that it is done, is not shown.
- Teams: each team with a job or a change, what runs and waits by category, and for an hour a team that was started and
  has neither ("Reading the issues"). A press shows only that team, a second press
  or All shows all again, and a line says which team is shown.
- The line under the title says what holds the queue back (`hold.rs`), for a person who is no programmer.
- Machine box: one square per whole core, rounded so that squares and numbers agree; outlined squares are the cores kept
  for the owner. The memory bar has the same colours. The names below are the key and the filter.
- Workflows (`workflows.rs`, `ui/workflows.rs`): one group per run, named after the workflow, with the project and
  "running" or "finished". One row per agent: a mark, its name, its phase and model, the time it used, its tokens and
  "running", "finished" or "stopped" (the run ended without its answer, or its step started again as another agent). Running runs first, then the runs that cannot
  be read ("Cannot read this run"), then the finished ones. Nothing an agent wrote is shown.
- Databases: one row per database, then Last 30 minutes.
- Cleanup: a row per thing to clean with what it holds and its button; the lists open in place.
- Settings: groups of rows in two columns, one in a narrow window. No Apply button: a change applies when the pointer is
  let go, a typed number when the entry ends.

## Patterns

- Group: a title with a muted remark, then one white box with rows between thin lines.
- Job row: a square in the colour of its category, name and who asked, how far it is, cores, time. The pale fill behind a row is its progress: test
  files done of the files expected, or the time so far against the usual time of the same command. Without either there
  is no fill and no "left".
- Waiting row: the real order of the queue and the reason in plain words (`jobs::plain_why`); the broker's own sentence is
  in the details.
- Change row: number and title with the team, the sentence under it, the steps as bars (done green, now blue, stopped
  red), the time so far or how long ago it stopped.
- Setting: name, muted help line, control at the right edge, labelled by the name.
- A figure that was not measured is left out or shows `-`, never zero.
- Clocks read `0:05`, `12:00`, `1:12:40`. Time left reads "about 4 min" or "under a minute".
- A destructive action on a running job asks once more.

## Repaint

A frame is asked for on a state change and after a click, once a second while a job runs or waits, a landing is listed, a
lane starts or a background read is pending, every 5 s (the lane poll) on an idle Jobs or Databases page, and on an idle Cleanup
page when its next scan is due, and every 5 s on the Workflows page. A draw call reads only bounded lists: no database query, no file scan and no work that
grows with history. Scans and sums run on their own thread; the page draws the finished result.
