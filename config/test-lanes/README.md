# Test lanes: local MySQL and Redis for real-database test runs

Examples, not installed files: `install.sh` does not copy this folder. They are the configs and start scripts of the first machine this setup ran on, kept here so a new machine has something to copy. The paths inside them (`D:/Workspace/mysql-test...`, `/d/Workspace/redis-test/...`) are that machine's: replace them with yours.

Real-database test runs create throwaway databases on a local MySQL and use a local Redis. One MySQL serves only one run at a time (two runs at once make the harness drop each other's databases and load the CPU), so the gate scripts know four independent lanes. `rdb-lock.sh` gives each run a free lane; the full gate (`gate.sh`) keeps lane A.

| Lane | MySQL | Redis | Files here |
|---|---|---|---|
| A | 127.0.0.1:3308 | 127.0.0.1:6380 | `my.ini.example` (the start commands are `TEAM_RDB_START_DB` and `TEAM_RDB_START_REDIS` in the machine file) |
| B | 127.0.0.1:3309 | 127.0.0.1:6381 | `start-testdb-b.sh`, `my-b-97.ini`, `start-redis-b.sh` |
| C | 127.0.0.1:3310 | 127.0.0.1:6382 | `start-testdb-c.sh`, `my-c-97.ini`, `start-redis-c.sh` |
| D | 127.0.0.1:3311 | 127.0.0.1:6383 | `start-testdb-d.sh`, `my-d-97.ini`, `start-redis-d.sh` |

MySQL version (owner, 2026-11-27): every lane runs MySQL 9.7.4 with `innodb_native_foreign_keys=ON`, the production version and option, each with its own `data-97` folder. `rdb-lock` takes a lane B to D only when its greeting starts with `RDB_LANE_VERSION` (default `9.7`). Since 2026-11-27 the plain script names (`start-testdb-<x>.sh`) start 9.7.4, so every tool that knows only those names (the Start buttons of the test queue among them) starts the current version; before that a Start button brought lane B up on 8.4 and `rdb-lock` had no lane B. Fallback: the 8.4.13 files (`start-testdb-<x>-84.sh`, `my-<x>.ini`, the `data` folders) stay; to go back, stop the 9.7 servers, start the 8.4 scripts the same detached way and set `RDB_LANE_VERSION=8.4` in the machine file.

The ports are the machine key `TEAM_RDB_LANES` (four `<mysql>:<redis>` pairs); the name of the test database on each lane is the project key `TEAM_RDB_DB_NAME`.

Two variables of `rdb-lock.sh` pick a lane by hand: `RDB_FORCE_LANE=B` pins a run to one lane, and `RDB_LANE_VERSION` (default `8.4`) is the MySQL version a lane B to D server must answer with before a run takes it, so a server of another version on a lane port is not taken by ordinary runs. Project docs link this file and name these two variables: tell the projects before the path or a name changes.

## Set up one lane

Any install works (native, portable zip, container). With a portable MySQL 8.4 zip:

```bash
mysqld --defaults-file=<path to the ini> --initialize-insecure   # once: creates the data folder, user root, empty password
mysqld --defaults-file=<path to the ini> --console               # each session (the start scripts do this)
```

Lanes B to D use the same server binaries as lane A, each with its own data folder and a 128 MB buffer pool. The start scripts read the ini next to them.

Redis (any 7+ build): `redis-server --port <port> --bind 127.0.0.1 --save "" --appendonly no --maxmemory 512mb --protected-mode yes`.

Check a lane: `(echo > /dev/tcp/127.0.0.1/3308) && (echo > /dev/tcp/127.0.0.1/6380) && echo up`.

## Start the lanes

Start them outside every agent session (learn R178). A server started from an agent's shell tool, even with `nohup ... &`, is a child of that session: when the session restarts, the servers die with it, without a shutdown line in their logs (all four MySQL lanes at once; the Redis servers, started elsewhere, lived on). On Windows start each one as a new top-level process, for example from PowerShell:

```powershell
Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '"C:\Program Files\Git\bin\bash.exe" -c "sh <path>/start-testdb-b.sh"' }
```

or with `start-lanes-detached.ps1` here (all four lanes; `-Scripts` names other start scripts), or from a start-up task of the machine. On Linux and macOS use `setsid` or a service manager. `rdb-lock` names a lane that does not answer, and says so when no lane answers at all.

A version change (a new MySQL release on the lanes) is done only after the full real-database folder set, or a gate run, passes on the new version; until then the old version stays the fallback (learn R185: the move to 9.7.4 was proven with two suites, and the next release gate found 9 reds from it, because 9.7.4 defaults `explain_format` to TREE and has no built-in `MD5()`). Prove each lane after a plain start with one small real-database suite per lane (`RDB_FORCE_LANE=<X> bash ~/.claude/gate/jt.sh --rdb <file>`), run from a worktree on the shared install that is current with the integration branch, never from the main checkout: it can be far behind, and old test files there gave false findings (learn R184; `jt.sh` warns when it runs in the main checkout).

## On demand (owner 2026-11-27)

The lane servers hold memory while nobody runs tests, so with the machine key `TEAM_RDB_LANE_SCRIPTS` (four start scripts, lanes A to D) they run on demand (`core/gate/lanes-idle.sh`):

- a run that finds no free lane that answers starts the first free lane that is down, detached, and waits until it answers (a cold start takes a few seconds);
- a run that pins a lane (`RDB_FORCE_LANE`; the gate pins lane A) starts that lane the same way when it is down, under its lock (learn R194);
- every run records its use, and one detached watcher checks every minute: a lane that nobody locked or used for `TEAM_RDB_IDLE_MIN` minutes (default 15) is shut down cleanly with `TEAM_RDB_MYSQLADMIN ... shutdown`, under its lane lock; the watcher ends when no lane answers;
- `lanes-idle.sh start <lane 0-3>` and `lanes-idle.sh stop <lane 0-3>` start or stop one lane by hand (the test broker's Start and Stop buttons call them); both hold the lane lock, so a start never runs a second server on a lane that is starting or in use, and a stop refuses a lane a run holds;
- under a Testdeck ticket, `rdb-lock-lanes4.sh` writes the ticket into the lane lock (`ticket`) and tells the broker the run's phase (`lane-wait`, `run`) and lane;
- each start and stop is a line in `~/.claude/gate/.rdb-lanes.log`.

Redis is not started or stopped this way: start it once (it is small). A lane started by hand is stopped after the idle time too.

## Settings that matter

`innodb_buffer_pool_size=128M`: the server takes the whole pool at start, and the test tables are about 40 MB. Measured on 2026-12-22 with 18 suites (785 tests) on 4 workers, twice each: with 512M the server started at 0.8 GB and peaked at 1.7 to 1.8 GB, with 128M at 0.4 GB and 1.3 GB, and the runs were not slower.

`max_connections=1500`: every test worker holds pools against several test databases. The durability settings (`innodb_flush_log_at_trx_commit=0`, `innodb_doublewrite=OFF`, `sync_binlog=0`, no binary log) are safe only because the data can be thrown away: reset a lane by stopping the server, emptying its data folder and running `--initialize-insecure` again. With these settings a query costs about 0.25 ms; a remote database over a tunnel costs 30 ms or more, which makes a suite unusably slow, so never point a test run at a remote server.
