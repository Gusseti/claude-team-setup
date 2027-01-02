# Slipway

The one program the agents of a Windows PC use to test, check and land their work. Its first part is the queue for the
heavy jobs: jest runs, type checks, builds and release gates. Every such job asks Slipway for a turn (HTTP on `127.0.0.1:47123`, loopback only). Slipway decides how many jobs run at once and how
many jest workers each gets, from the cores and RAM that are free, and the window shows what runs, what waits and why.

The scripts of this repository (`core/gate/jt.sh`, `heavy.sh`, `slots.sh`, `testdeck-client.sh`) are its clients and
need no change. Without Slipway they use the file queue.

## The command `slipway`

`slipway <command>` works in Git Bash and in PowerShell 7; `slipway` alone lists the commands. `install.sh` puts it in
`~/.local/bin`; each command is a file `core/gate/slipway-<command>.sh` or `.mjs`. Exit codes: 0 good, 1 stopped or not
good, 2 wrong use, 5 the app does not answer.

- `slipway status`: what runs, what waits and what holds it, and whether another team fits (`summary.rs`).
- `slipway test [<files>]`: runs test files through `jt.sh`, from any folder; without files, those the worktree changes.
- `slipway chain <step>...`: runs command lines in order, `+` between two runs them side by side; the Jobs page and
  `slipway status` show every step from the start (`core/gate/slipway-chain.sh`; `--help` has the options).
  - It and `gate.sh all` tell the app their steps (`POST /plan`, `steps.rs`). For show only: a planned step takes no
    turn, cores or memory and never changes the order of the queue. The steps go when the command's process ends, and
    without the app, or with one that does not know the call, the command runs as before.
  - The chain itself takes no turn. Each step waits as the same command typed alone would.
- `slipway allow [<ticket> --said "<the owner's words>"]`: lets through the one gate that waits for Allow now, and writes
  time, ticket, requester, caller and the words to `allow.log` in the data folder (`POST /allow`). It refuses a gate that
  does not wait yet, so nothing is allowed ahead of time. Alone it lists the gates that wait.
- `slipway check [<pr>]`: the quick checks of `check-receipt.sh`; `--full` is the full check with receipt.
- `slipway clean`: which finished worktrees and leftovers go by themselves, which worktrees stay and why (unsaved or unmerged
  work first), and programs without a job (`clean.rs`). It only shows; "What it removes by itself" has the rules. It prints
  the last look of the Cleanup page with its age; the first look starts with the app. When it is over 10 minutes old
  it looks again first and waits 45 seconds for it; exit 1 when there is no list to show. Test folders are not in it. A
  worktree in use is not checked for work, and the test cache of a finished worktree goes with it without being counted.
- `slipway land <pr> --close <issue>`: full check, merge, deploy, close, without the agent. `slipway land --help` has the options.
  - `core/gate/land.sh` does the work and `core/hooks/merge-guard.js` keeps the rules; the app only gives the turn
    (`POST /landing`, `landing.rs`), so one landing at a time takes the integration branch in and merges. The full check and the
    wait for the deploy are outside the turn. A landing whose process ends gives its turn back.
  - `land.sh` also tells the app where it is (`POST /landing/step`, `steps.rs`), for the Jobs page only: it gives no turn,
    and an app that does not know it changes nothing in the landing.
  - What comes before a landing the app reads itself while the Jobs page is open (`changes.rs`). `check-receipt.sh --quick`
    after a pass and the hook `team-start.js` at the launch of a batch thread and at its report `Report B<n>: done` tell it
    the rest (`POST /change`), also for show only. What a finished team leaves behind and nobody touches again is not shown;
    `done-teams.json` in the data folder keeps that over a restart.
  - When only the integration branch moved on, it merges that in, pushes, runs the quick checks and goes on. A conflict, a red, a
    missing review or a missing PR line stops it with one line; the last two before the full check.
  - Without the app nothing lands. Tests still run.
- `slipway packages`: is the shared install (`TEAM_SHARED_INSTALL_WORKTREE`) what the lock files of the integration branch say.
  `slipway packages --renew`, for the lead after a merged lock file change, builds a new one beside it, checks it, swaps it in
  when no job runs and checks it again; a red puts the old one back. It waits at most 30 minutes for its turn.
  Start it in the background with `timeout: 7200000`. When a program keeps the old install from going back, it names the folder
  and the programs it finds, keeps the queue held (the window says why) and goes on trying: end that program.
  After a crash in the swap, `slipway packages` says BROKEN and the next `--renew` first puts every old folder back; after a
  crash before it the old install is in use, after it the new one. What a crash leaves (`<shared install>.next`, `.old`,
  `.trash-<time>`) the next renewal deletes itself.
- `slipway why [ticket | log | run folder]`: says what a red run shows, never whose fault it is: the failed tests, and how
  many of them also fail on clean staging the same way (the whole error and every frame in the repository; run in the
  locked worktree `why-staging`), how many pass there, and that the branch lacks commits of staging when it does. Other
  red output beside the runs, a run without an end line and unusual `jt:` lines are shown too. A test known as random
  (red, then green on the same code within 14 days; `random.log` in the data folder, written by `why-note.mjs`) gets one
  extra run. Both runs are kept with the red run and not repeated while staging has not moved. Exit 1 when anything is
  red, 0 only when nothing is. It does not need the app.

## The old name

Until 2026-12-23 it was called Testdeck. The exe, the data folder, the port, the `TESTDECK_*` variables, the script names
and the start-with-Windows value keep that name: running scripts use them, and the same value and lock mean that there
are never two copies with two queues.

## Build and install

From the repository root: `bash install.sh --testdeck --apply` (dry run without `--apply`). It needs Rust
(https://rustup.rs) and builds this folder with `cargo build --release`. Details and the switch-over from the Toolboks
add-on are in the root `README.md`, section "Slipway app".

By hand: `cd apps/testdeck && cargo build --release`, the exe is `target/release/testdeck.exe`.

## What it does

- **Pages:** Jobs (one sentence that says how it goes, the cores and the memory coloured by what uses them, each landing
  with its four steps, the steps of each running chain and release gate, each team with what it runs and waits for, the running
  jobs under Tests, Checks, Builds and Browser checks, the waiting list in its real order with the reason each job
  waits, what just finished, and the details of the job you click), Databases (the local database lanes that
  real-database jest runs use), Cleanup (leftover processes, orphans, git worktrees, jest
  folders) and Settings.
- **Workflows** (`workflows.rs`): every workflow run of Claude Code on this PC, from every project and every account:
  each `.claude*` folder in the user folder, the one of the gate folder and those of `TEAM_SECOND_HOMES`. Each agent
  has its name, phase, model, whether it runs, the time it used and its tokens (the size of its last request and answer).
  The files are read every 5 seconds while the page is open, and only those fields of them are kept. A run stays until
  a day after its last write. A run whose files have a layout Slipway does not know says "Cannot read this run". The
  layout belongs to Claude Code and can change with a new version. Slipway only reads.
- **Look:** light or dark as Windows has it, or as you pick in Settings. The font is Onest, packed in the exe
  (`assets/README.md`); a character it lacks comes from the Windows font.
- **Tray:** closing the window hides it; the tray icon opens it again and has Pause queue, User mode, the answers to a
  waiting gate, Start with Windows (off by default) and Quit.
- **Options of the exe:** `--hidden` starts in the tray, `--headless` runs the queue without a window (for tests), `--port N`
  uses another port (0 = any free one).
- **Data:** `%LOCALAPPDATA%\Testdeck` (`config.toml`, `history.db`, `cache.db`, `random.log`, `removed.log`). The environment
  variable `TESTDECK_DATA_DIR` moves it, which is how a second copy or a test run stays away from the real one.
- **First start:** copies the settings, history and cache of the Testdeck add-on of Toolboks once from
  `%LOCALAPPDATA%\Toolboks\addon-data\toolboks.testdeck`. It only reads that folder and never overwrites a file the new
  folder already has. A config that still holds the old defaults (0.75 GB per worker, 8 workers per run) gets the new
  ones once.
- **One queue per PC:** when the port is taken (the Toolboks add-on, another copy, another program) the window says what
  holds it and what to turn off, and Slipway starts no second queue.

## What it removes by itself

Every 30 minutes, each rule with its switch in Settings. `removed.log` in the data folder gets one line for each thing:
time, path, size and reason.

- **Test folders** (`folders.rs`): run folders older than a day, and the oldest jest caches above the size limit. While
  tests run, only the caches of the checkouts with a running or waiting job stay.
- **Finished worktrees** (`worktrees.rs`), with the switch "Remove finished worktrees and leftovers". The
  repository, the shared install and the gate worktree come from `team-setup.env`. A worktree goes when its work is safe:
  a merged pull request with exactly its last commit and an hour without a change, or every commit in the integration
  branch and a day without a change. It stays when a program or a job uses it, when it holds changed or unknown files,
  a file git ignores that no build or test run made (a local `.env`), a commit of its own, another repository, or a link of an unknown kind. The shared install, the gate and locked
  worktrees are never touched: `git worktree lock <path>` keeps one. The folder is renamed first, which fails while
  anything in it is open; then the links are taken away without entering them, reports are copied to the main checkout,
  and the shared install is checked before and after. When it lost something, no worktree is removed until Slipway starts
  again, and the window says so.
- **Leftovers** (`leftovers.rs`), with the same switch: caches of worktrees that are gone, old file maps of jest,
  browser profiles nobody wrote to for 24 hours (48 in a scratchpad), and the folders of test runs: directly in the temp
  folder, named `prepush-` or `system-map-` with the ending of `mkdtemp` (`-` and 6 letters or digits), holding no
  `.git` at any depth, not a bare clone itself, and not written for 24 hours.
- **Files of ended Claude sessions**, same switch: in `<temp>/claude/<project>/<session>`, each file over 30 MB; the
  folders and the smaller files stay. Only when the session is not open and neither its log nor anything in that folder
  was written for 3 days, and all of it is asked again right before a file goes. A session without a log, one that a
  program or a job names, a git repository and a file a program has open stay. Read, never changed: the logs and the list
  of open sessions (`projects` and `sessions`) beside the gate folder and of the accounts in `TEAM_SECOND_HOMES`; when one
  of them cannot be read, no file of a session goes.

The temp folder is the one `TMP`, else `TEMP`, names; when neither names a full path, nothing in a temp folder is removed.
A link is removed as a link and never entered.

The Cleanup page shows every worktree with its size and the reason it stays. Its Remove button asks once more. To see
what would go, without removing anything: `slipway clean`, or, without the app and with every worktree,
`cargo run --release --example removals`.

## Several projects

A project is the checkout the machine's `team-setup.env` names (`TEAM_REPO`), and every other checkout a job ran in during
the last 14 days that has its own `.claude/team-setup.env` (`projects.rs`). There is no list to keep. A second checkout
of the same GitHub repository is the same project, and a checkout in the temp folder is not a project of its own. With one
project nothing looks different. With more:

- every job, change and team carries its project's name, in the window and in `slipway status`;
- the Changes group shows the worktrees of each project, and each repository has its own turn to merge;
- the Cleanup page lists the worktrees in `<project>/.claude/worktrees` of every project whose shared install is there under
  the name the scripts use (the machine's `TEAM_SHARED_INSTALL_WORKTREE`), and says why when it is not. Its Remove button
  works there too. The automatic removal takes the finished ones of the machine's project only;
- the staging watch reads `TEAM_VERSION_URL`, `TEAM_STAGING_PAGE` and `TEAM_INTEGRATION_BRANCH` from the project's own file.
  A project without the first is not watched.

## The staging watch

Every 5 minutes (`staging.rs`) Slipway asks which commit is deployed on staging and whether the start page opens. It only
reads. It says something only when it is wrong: an address gives no good answer twice in a row, or the same old commit is
deployed for 45 minutes while the integration branch has a newer one. Then comes one message of Windows, `slipway status`
shows the reason, and one message says when it is good again. When GitHub does not answer either, the
network of the PC is the fault: no message, only a line in `slipway status`.
The addresses are `TEAM_VERSION_URL` and `TEAM_STAGING_PAGE` in `team-setup.env` (a second project's: in its own
`.claude/team-setup.env`, which only the watch reads for these two); without the first the watch is off. An
address whose host does not say staging, or says prod, is never asked.

## Planned work

Every 5 minutes (`routine.rs`) Slipway runs `routine.mjs tick` from the folder of `team-setup.env`. The script says what
is due (the core tests on staging, the daily and weekly history copies) and what is wrong: a red or missed test run, an
old copy, a PC that slept, an account at its weekly limit. Slipway starts the due jobs (`routine.mjs run <job>`), sends
one message of Windows for a new problem and keeps a `Planned work:` line in `slipway status` while it lasts. No agent
takes part. The keys are in `config/team-setup.env.example`; without them the jobs are off.

## A gate that waits for Allow

In user mode a gate asks first. While the question is open it holds no place: other jobs start and end. Allow (window,
tray or `slipway allow`) gives it its place, and it runs alone as always. Nobody is asked when no key or mouse moved for
15 minutes. After 10 minutes of waiting `slipway status` has a line for it and Windows shows one more message.

## How a job is admitted

A job starts when its cores fit in the free cores and its RAM fits above the reserve (`scheduler.rs`). Slipway
sets the limits itself (`Config::set_limits`, owner 2026-12-22: values set by hand went wrong), so Settings and
`config.toml` have none: 1 core and a tenth of the RAM, at least 1 and at most 4 GB (3.1 GB on a PC with 31 GB),
stay free (#44: more room after the PC froze, cause not proven; the price is longer waits), and when free RAM stays under
0.5 GB for 10 seconds the newest job that can start again goes back to the head of the queue; a gate and a job that could not start
again are never stopped. Workers per jest run: the threads of the PC, the number of test files, the free cores and the free RAM
decide; a real-database run (`rdb`), which shares one lane, and a build or another
job get at most 8 unless they name a number, cargo aside (below). A job that does not fit does not hold back a smaller one behind it for the
first five minutes it stands first in line. After that only quick jobs still pass it, three at a time: a check that usually ends within 30
seconds and needs at most 1 GB, or a test run of one or two files without a database. Gates run alone and are never passed.

**A cargo job may get more than 8 threads** (`Scheduler::cargo_threads`, issue #42). Alone it gets the free cores, as far
as the RAM carries them: the job is counted with its expected peak, at least 16 GB, and each thread above 8 with 3 GB
more. An idle PC of 32 threads with 31 GB (3.1 GB reserve) so starts it with 8 threads below 22 GB free, 9 from about
22 GB, 10 from about 25 GB and 11 from about 28 GB; 12 would need about 31 GB free. A job that was measured to need over 16 GB gets its extra
threads from what is above its peak. It stays at 8 while another job waits or a build or a script works, since a script
may run cargo unseen. The measured peaks do not follow the thread count (8.4 to 8.9 GB for the same kind of `cargo test`
run with 3 to 8 threads); the heaviest cargo run peaked at 20.9 GB with 8 threads (history.db id 91019, 2027-01-02).
The 3 GB are a careful guess, not a measured cost of a thread: no run with more than 8 was measured.

The extra threads are lent, not held: no core counts and no RAM is reserved for them. A job that comes later is admitted
as beside a job with 8, except that the free RAM it sees is what the cargo job really uses by then. The price: RAM that
the extra threads take after that job started was checked only when the cargo job started, and the RAM guard stops test
runs, not builds. A peak of a job with extra threads is learned as measured, like every peak, so a later run of that
command reserves it. Only a cargo command that `heavy.sh` holds to the grant (build, check, clippy, test, bench, doc) and
that names no `-j` is widened, and none while `CARGO_BUILD_JOBS` is set.

**The order: priority, then the thread that started** (`Scheduler::arrange`, owner 2026-12-22). A higher priority goes first.
Among equals the first job that came goes first, and when it starts, everything its thread has waiting comes next: a thread
usually waits for all of it before it can go on. What the thread sends later is its next set and waits behind the others, so
no thread holds the queue for ever. A job of the set that does not fit now leaves no core idle: others fill in.
A thread (a team in the code) is who asks: `TESTDECK_TEAM`, else the T3 thread, else the Claude session, else the batch
number in its checkout, folder or command, else the session in its folder, else the checkout. Every 15 minutes a job waits
its priority rises by 5, so none waits for ever and important work keeps a lead. A priority counts as at most 20. A big job
that everything waits for keeps its place until it starts, and so does a job you move by hand. From the third waiting test run
of one or two files on, a team is told to send them as one run (only told, never refused).

**The priority file** is `%LOCALAPPDATA%\Testdeck\priorities.txt`, written by whoever hands out the work and read each time
jobs are admitted. One rule per line; the first that fits decides, and no rule means 0:

```
# name = priority (higher goes first)
B1096 = 5
hunt = -1
```

The name is a batch, a checkout, a folder in the path, or a thread id, as a whole word (`B109` does not fit `b1096-link`).
Nobody else sets a priority (owner 2026-12-23): Slipway ignores a number a job brings. Only the quick checks of a landing
(`check-receipt.sh`) count as at least 9 by themselves. A worker count a caller names only lowers what Slipway grants.

**A test run has a floor** (owner 2026-12-22). A jest run started by `jt.sh` without a worker count of its caller never
has fewer than 12 workers (a real-database run: 8), or fewer than the test files it has left, whatever else runs or
waits. Fewer files and a lower "Workers per jest run, at most" lower the floor; a run of one file has none. Slipway
counts 0.4 GB of RAM for each of these workers (measured: 0.38, with a database 0.46). Measured too: the same 111 test
files took 62 to 65 s started with 9, 15 or 25 workers and 100 to 222 s started with 1.

- **RAM:** without the RAM for its floor the run waits ("Waits for memory: needs 4.8 GB, 3.2 GB is free."). When no
  other job runs, only other programs hold that RAM: the run then starts with the workers it carries, at least 2.
- **Cores** do not decide how many workers it starts with. It starts while the workers of all running jobs, its floor
  included, are at most 1.5 times the usable cores (all but those kept for you); a run alone always starts. The CPU limit
  for new jobs still holds it.

**Lint, type checks and builds reserve the RAM they really use.** Slipway notes the peak of each (`history.db`) and
reserves the highest of the last five runs of the same work, in any checkout, for as long as the job runs. Work never
measured counts 3 GB for its first minute. A job whose RAM does not fit waits; with no
other job running it starts.

**A script needs less** (owner 2026-12-22). A command through `heavy.sh` that is no build, type check or lint is a script.
It reserves the median of the peaks of the last five runs (of two middle ones the higher) of the same command, else of the same script file with the same first plain
word after it (`server` in `apps.mjs server`, `test` in `run.sh 59 test`; in any folder; not for a line that names the
file twice), else of the same script file with any arguments, else of the scripts in the same folder; never measured,
1 GB. A job that waits only because of memory reserved for running jobs says how much is reserved and how much
is free; when more is reserved than is free, it says that all of it is.

**The graphics card** (`gpu.rs`, issue #32). A job says it uses the card (`heavy.sh --gpu`, a project's
`TEAM_TEST_GPU="1"`, Blender, a Godot without `--headless`: `core/gate/gpu-turn.sh`). One such job runs at a time
(Settings, "Jobs on the graphics card at once"); other jobs pass it. It also waits while other programs fill the card
(less than a fifth of its memory free, or 90 % busy while no job holds it), 10 minutes at most, then starts anyway.
Slipway asks `nvidia-smi` every 5 seconds (the first card); `slipway status` and the Jobs page show its load, its
memory and who holds it. Where `nvidia-smi` gives no reading, such a job is a job like any; right after a start it
waits until the first question has ended (6 s at most), as only then is it known whether there is a card. Every job that holds the card
leaves a folder in `%TEMP%\jt-slots\gpu`; the ones Slipway does not know (from before its start, or from the file
queue) hold the card too.

**An idle job gives its place away.** A job that used less than 0.1 cores (a script: 0.25) for 2 minutes without a new line in its log is
shown as idle: what it reserved and does not use goes to others. It is not ended, and it counts again as soon as it works.
A run that waits for a database lane is never idle; a gate still waits for idle jobs, and memory
an idle job holds counts as used.

**Windows shares the cores between the jobs.** Every job but a gate has the same CPU weight on its job object, so when
two jobs want more CPU than there is, the one with many processes does not take it all; a job alone may use every core
that is open to jobs. It is a share, not a limit, and not an exact one: a test with 4 and 16 busy processes on four cores
gave the smaller job about two fifths, against one fifth without the weight.

**A test run grows and shrinks while it runs** (`Scheduler::rebalance`, owner 2026-12-19). Such a run asks
`POST /workers` every second and a half how many workers it may use (`core/gate/testdeck-runner.js`). Free cores go to
these runs, the smallest first; while a job waits, each gives back what is above its floor, and a worker ends between two
test files. Growth above the floor needs 0.5 GB of free RAM per worker above what is kept free (at least 2 GB), half of it at a
time; below half of that the largest run above its floor gives one worker back every 10 seconds. With "Cores kept for
you" at 0 the jobs run at low priority, so the programs you use come first.

Free cores are the cores of the PC, minus:

1. **The cores kept for you.** No job but a gate runs on them.
2. **The jobs.** In its first 20 seconds, and while it waits for a database lane, a job reserves one core per worker;
   after that it counts with the cores it is measured to use. MySQL and Redis of the test lanes count with the jobs; a
   young real-database run has already reserved the cores its database uses.
3. **Other programs with a name** (a browser, a game, the agents, test work without a ticket): in full.
4. **Windows itself, and short programs (agents, git):** only what does not fit on cores that are set aside anyway.
   Those are the cores kept for you, and the cores a job in its first seconds has reserved and does not use yet, at most as many as it uses:
   much of this work (file system, virus scanner, processes that start and end) is caused by the jobs, and their
   reservation has paid for it. The cores that are busy at the grant plus the workers of the new job never pass the cores
   of the PC.

"Other programs" is what the PC does minus what the jobs do, both averaged over the same 10 seconds, so the work of a
job that has just ended is not booked as another program. Its lines on the Jobs page add up to the number: the agents,
"Agents' browsers" (headless or script-driven Chrome), "No ticket: jest in wB12" (a `jest`, `next build`, `tsc`, `eslint` or
`cargo` process that did not ask for a turn, with the folder of its checkout: that is a leak to close), the four
largest programs, "Windows" (the kernel, interrupts, services and programs of the Windows folder, as measured) and "Short
programs (agents, git)": what is left, the programs that end before the next read of the process list. A job's own cores
are the processor time of its job object from the grant until that object is let go, so the programs it starts and ends
in between, and its work after the last reading, count in the job, not in that last line.

## What `/status` says

- `hold`: what holds the queue back and who causes it, in plain words ("Memory is full: 24 Claude programs use 8 GB. B1090
  has 19 waiting jobs."); empty when nothing waits. The Jobs page shows the same sentence.
- `room_for_team`: whether the PC has room for another agent team, `room_why` why not. No room: 10 or more
  jobs wait, or over the last 5 minutes the processor was at the limit for new jobs (85 %) or under 3 GB of memory was free,
  or under 6 GB is left of what Windows can promise to programs (RAM and page file).

A waiting job costs one process (`heavy.sh`) or two (`jt.sh`): the shell itself asks and waits, without `curl` or `tee`.

## Replay

`cargo run --release --example replay -- <history.db> <from unix> <to unix>` puts the jobs of a day through the scheduler
with simulated time and memory and prints how long they wait. Run it before and after a change of the scheduler.

## Checks

`cargo fmt --check`, `cargo clippy --all-targets`, `cargo test` in this folder. The protocol tests start the real exe
headless on a free port with a scratch data folder; they never touch the real data or port 47123.

## Licence

MIT, see `LICENSE`. The code started as the Testdeck add-on 1.0.2 of the Toolboks add-ons repository (same licence).
