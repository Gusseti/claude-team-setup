//! Replays the jobs of a day from `history.db` through this version's scheduler, with simulated time and memory, and
//! prints how long they wait and how much of the processor stands idle. To compare two versions, run it in both.
//!
//!   cargo run --release --example replay -- <history.db> <from unix> <to unix> [free GB without jobs] [other cores]
//!
//! `REPLAY_OFF` (see `off`) leaves a change out. `REPLAY_RESTARTS` names the unix times at which Testdeck started in that
//! time: its ticket numbers begin again there. `REPLAY_SEED` shifts every arrival by up to a minute, to tell a gain from luck.
//! The database is copied first and never changed. The settings come from the `config.toml` beside it. What the history
//! does not hold is estimated: a job came at the latest when a job with a higher ticket started; it needs its measured
//! time and memory, whatever runs beside it; and it uses the average cores of its kind (`cores`).
use rusqlite::{Connection, OpenFlags};
use std::collections::HashMap;
use testdeck::config::Config;
use testdeck::history::History;
use testdeck::scheduler::{Env, Kind, Request, Running, Ticket};
use testdeck::state::{AppState, Core, Deps};

const THREADS: u32 = 32;

struct Job {
    req: Request,
    came: f64,
    secs: f64,
    peak_gb: f32,
    holder: bool,
}

/// `REPLAY_OFF=scripts,idle,sets` leaves out what those changes do, to see what each is worth.
fn off(change: &str) -> bool {
    std::env::var("REPLAY_OFF").is_ok_and(|v| v.split(',').any(|o| o == change))
}

/// What the broker adds to a request.
fn complete(c: &Core, req: &mut Request) {
    c.prepare(req);
    if off("scripts") && req.kind == Kind::Script {
        req.kind = Kind::Build;
    }
    if off("sets") {
        req.team = "everybody".into();
    }
}

/// The guard's verdict on a job that only waits or holds a place.
fn set_idle(r: &mut Running, idle: bool) {
    r.idle = idle && !off("idle");
}

/// Average cores, measured on 2026-12-22 from `/status`.
fn cores(j: &Job) -> f32 {
    let files = j.req.suites.unwrap_or(4) as f32;
    match j.req.kind {
        _ if j.holder => 0.05,
        Kind::Jest => (0.9 + 0.25 * files).min(6.0),
        Kind::Tsc => 2.0,
        Kind::Lint => 1.1,
        Kind::Gate => 16.0,
        _ if j.req.command.contains("build") => 4.0,
        _ => 0.5,
    }
}

/// A script that waits for another run, or keeps a place for one.
fn holds_a_place(command: &str) -> bool {
    let signs = [
        "until ",
        "exited with code",
        "queue.sh",
        "-in.sh",
        "slot.sh",
    ];
    signs.iter().any(|s| command.contains(s))
}

fn trace(db: &Connection, from: f64, to: f64) -> rusqlite::Result<Vec<Job>> {
    let mut st = db.prepare(
        "SELECT ticket, kind, requester, command, cwd, started_unix, duration_secs, suites_total, label, rdb, peak_gb
         FROM jobs WHERE started_unix >= ?1 AND started_unix < ?2 ORDER BY ticket",
    )?;
    let rows = st.query_map([from, to], |r| {
        let command: String = r.get(3)?;
        let own_count = ["--maxWorkers", "--runInBand", " -i "];
        let elastic = !own_count.iter().any(|flag| command.contains(flag));
        let req = serde_json::json!({
            "kind": r.get::<_, String>(1)?, "requester": r.get::<_, String>(2)?, "command": command,
            "cwd": r.get::<_, String>(4)?, "suites": r.get::<_, Option<u32>>(7)?,
            "label": r.get::<_, Option<String>>(8)?, "rdb": r.get::<_, bool>(9)?, "elastic": elastic, "priority": 0,
        });
        Ok(Job {

            holder: holds_a_place(&command),
            req: serde_json::from_value(req).expect("a request"),
            came: r.get(5)?,
            secs: r.get(6)?,
            peak_gb: r.get::<_, Option<f32>>(10)?.unwrap_or(0.3),
        })
    })?;
    let mut jobs = rows.collect::<rusqlite::Result<Vec<Job>>>()?;
    // Ticket numbers start again at each start of Testdeck, so they give an order only within one run of it.
    let starts: Vec<f64> = std::env::var("REPLAY_RESTARTS")
        .unwrap_or_default()
        .split(',')
        .filter_map(|s| s.parse().ok())
        .collect();
    let run = |t: f64| starts.iter().filter(|s| **s <= t).count();
    jobs.sort_by_key(|j| run(j.came));
    let runs: Vec<usize> = jobs.iter().map(|j| run(j.came)).collect();
    for i in (1..jobs.len()).rev() {
        if runs[i - 1] == runs[i] {
            jobs[i - 1].came = jobs[i - 1].came.min(jobs[i].came);
        }
    }
    if let Some(seed) = std::env::var("REPLAY_SEED")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
    {
        for (i, j) in jobs.iter_mut().enumerate() {
            let mut x = (i as u64 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15)
                ^ seed.wrapping_mul(0xD134_2543_DE82_EF95);
            x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            j.came += ((x ^ (x >> 27)) % 60_000) as f64 / 1000.0;
        }
        jobs.sort_by(|a, b| a.came.total_cmp(&b.came));
    }
    Ok(jobs)
}

fn at(sorted: &[f64], share: f64) -> f64 {
    let last = sorted.len().saturating_sub(1);
    sorted
        .get((last as f64 * share).round() as usize)
        .copied()
        .unwrap_or(0.0)
}

fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let number =
        |i: usize, default: f64| args.get(i).and_then(|a| a.parse().ok()).unwrap_or(default);
    let path = std::path::Path::new(args.first().expect("the path of history.db"));
    let (from, to) = (number(1, 0.0), number(2, f64::MAX));
    let (free_gb, other) = (number(3, 11.0) as f32, number(4, 6.0) as f32);

    let copy = std::env::temp_dir().join(format!("td-replay-{}.db", std::process::id()));
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?
        .execute("VACUUM INTO ?1", [copy.to_string_lossy()])?;
    let db = Connection::open(&copy)?;
    let jobs = trace(&db, from, to)?;
    // What Testdeck had learned when the first of them came.
    db.execute("DELETE FROM jobs WHERE started_unix >= ?1", [from])?;
    drop(db);
    let mut config = Config::load(&path.with_file_name("config.toml"))?;
    let slots = std::env::temp_dir().join(format!("td-replay-{}", std::process::id()));
    config.mirror_dir = slots.to_string_lossy().into_owned();
    let shared = AppState::new(config, None, Deps::fake());
    let mut c = shared.lock();
    {
        let history = History::open(&copy)?;
        (c.job_stats, c.job_peaks) = (history.job_averages(), history.job_peaks());
    }
    let _ = std::fs::remove_file(&copy);

    let start = jobs.first().map_or(0.0, |j| j.came);
    let (mut next, mut done, mut now) = (0, 0, start);
    let mut mine: HashMap<Ticket, usize> = HashMap::new();
    let mut waits: Vec<(f64, Kind, u32)> = Vec::new();
    let mut teams: HashMap<String, Vec<f64>> = HashMap::new();
    let mut over = vec![0.0_f64; jobs.len()];
    // Seconds with a waiting job, the idle cores and the running jobs in them, and seconds short of memory.
    let (mut queued, mut idle, mut running, mut short) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
    while done < jobs.len() {
        while next < jobs.len() && jobs[next].came <= now {
            let mut req = jobs[next].req.clone();
            complete(&c, &mut req);
            let gate_first = c.config.gate_first;
            let t = c.sched.enqueue(req, now, gate_first);
            mine.insert(t, next);
            next += 1;
        }
        let ended: Vec<Ticket> = c
            .sched
            .running
            .iter()
            .filter(|r| now - r.granted_at >= jobs[mine[&r.ticket]].secs)
            .map(|r| r.ticket)
            .collect();
        for t in ended {
            let f = c.sched.release(t, Some(0), now).expect("it runs");
            c.learn_peak(&f);
            over[mine[&t]] = now;
            done += 1;
        }
        let (mut used, mut ram) = (0.0, 0.0);
        for r in c.sched.running.iter_mut() {
            let j = &jobs[mine[&r.ticket]];
            let age = now - r.granted_at;
            // It reaches its peak in 20 seconds.
            r.ram_gb = j.peak_gb * (age as f32 / 20.0).min(1.0);
            r.peak_gb = r.peak_gb.max(r.ram_gb);
            r.used_cores = Some(cores(j));
            set_idle(r, j.holder && age >= 120.0);
            used += cores(j);
            ram += r.ram_gb;
        }
        let busy = (used + other).min(THREADS as f32);
        let env = Env {
            now,
            cpu_avg: busy / THREADS as f32 * 100.0,
            ram_free_gb: free_gb - ram,
            cores: THREADS,
            jobs_avg: used,
            named_cores: other,
            ..Env::default()
        };
        let config = c.config.clone();
        for (t, _) in c.sched.admit(&config, &env) {
            let j = &jobs[mine[&t]];
            waits.push((now - j.came, j.req.kind, j.req.suites.unwrap_or(0)));
            let who = testdeck::naming::team("", &j.req.requester, &j.req.cwd, &j.req.command);
            teams.entry(who).or_default().push(now - j.came);
        }
        if !c.sched.queue.is_empty() {
            queued += 1.0;
            idle += f64::from(THREADS as f32 - busy);
            running += c.sched.running.len() as f64;
        }
        short += f64::from(u8::from(env.ram_free_gb < 0.5));
        now += 1.0;
    }
    let _ = std::fs::remove_dir_all(slots);
    let show = |name: &str, kinds: &dyn Fn(Kind, u32) -> bool| {
        let mut w: Vec<f64> = waits
            .iter()
            .filter(|w| kinds(w.1, w.2))
            .map(|w| w.0)
            .collect();
        w.sort_by(f64::total_cmp);
        println!(
            "{name:12} {:4} jobs, wait median {:5.0} s, p90 {:5.0} s, longest {:5.0} s",
            w.len(),
            at(&w, 0.5),
            at(&w, 0.9),
            at(&w, 1.0)
        );
    };
    show("all", &|_, _| true);
    show("test runs", &|k, _| k == Kind::Jest);
    show("12+ files", &|k, files| k == Kind::Jest && files >= 12);
    show("the others", &|k, _| k != Kind::Jest);
    // A set: jobs of one team that came with less than this many seconds between them. Its time ends with its last job.
    for gap in [30.0, 120.0, 300.0] {
        let mut open: HashMap<String, (f64, f64, f64, u32)> = HashMap::new();
        let mut sets = Vec::new();
        for (j, end) in jobs.iter().zip(&over) {
            let who = testdeck::naming::team("", &j.req.requester, &j.req.cwd, &j.req.command);
            let s = open.entry(who).or_insert((j.came, j.came, *end, 0));
            if j.came - s.1 > gap {
                sets.push((s.2 - s.0, s.3));
                *s = (j.came, j.came, *end, 0);
            }
            *s = (s.0, j.came, s.2.max(*end), s.3 + 1);
        }
        sets.extend(open.into_values().map(|s| (s.2 - s.0, s.3)));
        for least in [1, 2, 5] {
            let mut t: Vec<f64> = sets.iter().filter(|s| s.1 >= least).map(|s| s.0).collect();
            t.sort_by(f64::total_cmp);
            println!(
                "SETS gap {gap:3.0} of {least}+ jobs: {:3}, time to the last job done: mean {:5.0} median {:5.0} p90 {:5.0} longest {:5.0}",
                t.len(), t.iter().sum::<f64>() / t.len() as f64, at(&t, 0.5), at(&t, 0.9), at(&t, 1.0)
            );
        }
    }
    let mut medians: Vec<f64> = teams
        .into_values()
        .map(|mut w| {
            w.sort_by(f64::total_cmp);
            at(&w, 0.5)
        })
        .collect();
    medians.sort_by(f64::total_cmp);
    println!(
        "{} teams: the median wait of a team is {:.0} s, of the worst one {:.0} s",
        medians.len(),
        at(&medians, 0.5),
        at(&medians, 1.0)
    );
    println!(
        "done after {:.0} min; jobs waited in {:.0} min of them, with {:.0} % of the processor idle and {:.1} jobs \
         running; {short:.0} s under 0.5 GB of free memory",
        (now - start) / 60.0,
        queued / 60.0,
        100.0 * idle / queued.max(1.0) / f64::from(THREADS),
        running / queued.max(1.0)
    );
    Ok(())
}
