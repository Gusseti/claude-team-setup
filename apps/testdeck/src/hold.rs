//! What holds the queue back and who causes it, in one or two sentences for a person who is no programmer (the Jobs page
//! and `hold` in `/status`), and whether the PC has room for another agent team (`room_for_team`).
use crate::guard::IDLE_SECS;
use crate::others::Part;
use crate::scheduler::{Kind, Running, Secs, RESERVED_END};
use crate::state::Core;

/// Memory another agent team needs: its own programs (about 1 GB, measured 2026-12-22) and one job. Free RAM is the
/// average of `ROOM_SECS`, since it jumps with every job.
const TEAM_RAM_GB: f32 = 3.0;
/// The same in memory that Windows promises to programs, where programs need about twice what they use.
const TEAM_COMMIT_GB: f32 = 6.0;
const ROOM_SECS: Secs = 300.0;
/// From this average over `ROOM_SECS` the processor is full.
const ROOM_CPU: f32 = 90.0;
/// Less than this left of the memory Windows can promise is close to the limit.
const COMMIT_TIGHT_GB: f32 = 6.0;
/// So many waiting jobs are enough work for the PC: another team would only make the queue longer.
const LONG_QUEUE: usize = 10;
/// A team fills the queue with at least this many waiting jobs, and at least a third of all.
const MANY: usize = 5;

/// Err says why there is no room.
pub fn room(c: &Core) -> Result<(), String> {
    let load = &c.load;
    let waiting = c.sched.queue.len();
    if waiting >= LONG_QUEUE {
        return Err(format!(
            "{waiting} jobs wait already; another team fits when fewer than {LONG_QUEUE} wait."
        ));
    }
    let now = load.history.back().map_or(0.0, |p| p.t);
    let late = load.history.iter().rev();
    let late: Vec<_> = late.take_while(|p| now - p.t <= ROOM_SECS).collect();
    let n = late.len().max(1) as f32;
    let cpu = late.iter().map(|p| p.cpu).sum::<f32>() / n;
    if cpu >= ROOM_CPU {
        return Err(format!(
            "The processor was {cpu:.0} % busy in the last 5 minutes; another team fits below {ROOM_CPU:.0} %."
        ));
    }
    let free = late.iter().map(|p| p.ram_free_gb).sum::<f32>() / n;
    if free < TEAM_RAM_GB {
        return Err(format!(
            "Only {free:.1} GB of memory was free in the last 5 minutes; another team needs {TEAM_RAM_GB:.0}."
        ));
    }
    let left = load.commit_limit_gb - load.commit_gb;
    if load.commit_limit_gb > 0.0 && left < TEAM_COMMIT_GB {
        return Err(format!(
            "Windows has {left:.0} GB left of the {:.0} GB it can give to programs; another team needs {TEAM_COMMIT_GB:.0}.",
            load.commit_limit_gb
        ));
    }
    Ok(())
}

fn programs(n: u32, name: &str) -> String {
    match n {
        1 => format!("1 {name} program uses"),
        n => format!("{n} {name} programs use"),
    }
}

/// The graphics card for `slipway status` and the window: its load and memory and which jobs hold it; None where none
/// can be read.
pub fn card_line(c: &Core) -> Option<String> {
    let card = c.load.card?;
    let mut holders: Vec<String> = c
        .sched
        .running
        .iter()
        .filter(|r| r.req.gpu)
        .map(|r| {
            let who = c.projects.label(&r.req.cwd, &crate::naming::who(&r.req));
            format!("{who}, {}", crate::naming::name(&(&r.req).into()).name)
        })
        .collect();
    holders.extend(c.cards_outside().map(|m| m.job.clone()));
    let held = match holders.is_empty() {
        true => "No job holds it.".to_string(),
        false => format!("Held by: {}.", holders.join("; ")),
    };
    Some(format!("Graphics card: {}. {held}", card.words()))
}

/// Empty when nothing waits.
pub fn sentence(c: &Core) -> String {
    let queue = &c.sched.queue;
    let waits_for_allow = |t| c.sched.gate_waits.contains_key(&t);
    let Some(first) = queue.iter().find(|q| !waits_for_allow(q.ticket)) else {
        return match queue.is_empty() {
            true => String::new(),
            false => "A release gate waits for Allow; it holds no place.".into(),
        };
    };
    if c.sched.paused {
        return "The queue is paused.".into();
    }
    // `slipway packages --renew` (packages.mjs) says this when the old install cannot go back.
    let stuck = |r: &Running| r.phase.as_deref() == Some("packages-stuck");
    if c.sched.running.iter().any(stuck) {
        return "The shared packages are half renewed: a program holds a folder of them open. No job starts until that program ends.".into();
    }
    if c.sched.running.iter().any(|r| r.req.kind == Kind::Gate) && c.config.gate_exclusive {
        return "A release gate runs, and it has the whole PC for itself.".into();
    }
    if first.req.kind == Kind::Gate {
        return "A release gate waits until every running job is done, and the others wait behind it."
            .into();
    }
    // The first job that waits for the PC, not for the jobs before it.
    let own = |why: &&str| !why.starts_with("Waits behind");
    let why = queue
        .iter()
        .filter(|q| !waits_for_allow(q.ticket))
        .map(|q| &*q.why)
        .find(own)
        .unwrap_or(&first.why);
    let mut said = vec![cause(c, why)];
    let left = c.load.commit_limit_gb - c.load.commit_gb;
    if c.load.commit_limit_gb > 0.0 && left < COMMIT_TIGHT_GB {
        said.push(format!(
            "Windows is close to its limit: {:.0} of {:.0} GB is given to programs.",
            c.load.commit_gb, c.load.commit_limit_gb
        ));
    }
    // The job that holds a place for the longest time.
    let holders = c.sched.running.iter().filter(|r| r.idle);
    if let Some(r) = holders.min_by(|a, b| a.granted_at.total_cmp(&b.granted_at)) {
        said.push(format!(
            "A job of {} only holds a place: it has done almost nothing for at least {} minutes.",
            crate::naming::who(&r.req),
            (IDLE_SECS / 60.0) as u32
        ));
    }
    if let Some((who, n)) = fullest(c) {
        said.push(format!("{who} has {n} waiting jobs."));
    }
    said.retain(|s| !s.is_empty());
    said.join(" ")
}

/// The team with the most waiting jobs, when it fills the queue.
fn fullest(c: &Core) -> Option<(String, usize)> {
    let mut teams: Vec<(&str, String, usize)> = Vec::new();
    for q in &c.sched.queue {
        match teams.iter_mut().find(|t| t.0 == q.req.team()) {
            Some(t) => t.2 += 1,
            None => teams.push((q.req.team(), crate::naming::who(&q.req), 1)),
        }
    }
    let all = c.sched.queue.len();
    let most = teams.into_iter().max_by_key(|t| t.2)?;
    (most.2 >= MANY && most.2 * 3 >= all).then_some((most.1, most.2))
}

/// Why the first job waits, and who takes what it waits for.
fn cause(c: &Core, why: &str) -> String {
    // It names its own GB, which are the card's and not memory.
    if why.starts_with("Waits for the graphics card") {
        return why.into();
    }
    if why.ends_with(RESERVED_END) {
        if let Some((_, numbers)) = why.split_once(". ") {
            return format!("Memory is reserved, not full: {numbers}");
        }
    }
    let others = &c.load.others.groups;
    if why.contains("GB") {
        let jobs: f32 = c.sched.running.iter().map(|r| r.ram_gb).sum();
        let agents = others.iter().filter(|g| g.part == Part::Agent);
        let top = agents.max_by(|a, b| a.ram_gb.total_cmp(&b.ram_gb));
        let n = c.sched.running.len();
        let mut who = Vec::new();
        if let Some(g) = top.filter(|g| g.ram_gb >= 0.5) {
            let programs = programs(g.programs, &g.name);
            who.push(format!("{programs} {:.0} GB", g.ram_gb));
        }
        if jobs >= 0.5 {
            who.push(match n {
                1 => format!("the running job uses {jobs:.0} GB"),
                n => format!("the {n} running jobs use {jobs:.0} GB"),
            });
        }
        return match who.is_empty() {
            true => "Memory is full.".into(),
            false => format!("Memory is full: {}.", who.join(" and ")),
        };
    }
    if why.starts_with("CPU is at")
        || why.contains("free cores")
        || why.starts_with("Waits for room")
    {
        let jobs: f32 = c.sched.running.iter().filter_map(|r| r.used_cores).sum();
        let other: f32 = c.load.others.named_cores();
        return format!(
            "The processor is busy: the running jobs use {jobs:.0} of its {} cores and other programs {other:.0}.",
            c.cores
        );
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::others::Group;
    use crate::scheduler::{Env, Request};
    use crate::state::{AppState, Deps, LoadPoint, Shared};

    fn state() -> Shared {
        let config = crate::config::Config {
            mirror_dir: crate::mirror::scratch_dir("hold"),
            ..Default::default()
        };
        AppState::new(config, None, Deps::fake())
    }

    /// `n` waiting jobs of a batch and why the first of them waits.
    fn wait(s: &Shared, batch: &str, n: usize, why: &str) {
        let mut c = s.lock();
        for i in 0..n {
            let req = serde_json::json!({ "kind": "script", "cwd": "", "command": "node a.mjs", "priority": 0,
                "requester": format!("{batch}-x"), "team": batch });
            c.sched
                .enqueue(serde_json::from_value(req).unwrap(), 0.0, true);
            let last = c.sched.queue.last_mut().unwrap();
            last.why = match i {
                0 => why.into(),
                _ => "Waits behind 1 job(s) ahead in the queue.".into(),
            };
        }
    }

    #[test]
    fn e6_the_sentence_names_the_memory_the_agents_and_the_team_that_fills_the_queue() {
        let s = state();
        assert_eq!(sentence(&s.lock()), "", "nothing waits");
        wait(
            &s,
            "b1090",
            19,
            "Waits for memory: needs 3.0 GB, 2.2 GB is free.",
        );
        wait(&s, "b1091", 2, "Waits behind 19 job(s) ahead in the queue.");
        s.lock().load.others.groups = vec![Group {
            part: Part::Agent,
            name: "Claude".into(),
            ram_gb: 8.1,
            processes: 250,
            programs: 24,
            ..Group::default()
        }];
        assert_eq!(
            sentence(&s.lock()),
            "Memory is full: 24 Claude programs use 8 GB. B1090 has 19 waiting jobs."
        );
        (s.lock().load.commit_gb, s.lock().load.commit_limit_gb) = (55.0, 60.0);
        let near = "Windows is close to its limit: 55 of 60 GB is given to programs.";
        assert!(sentence(&s.lock()).contains(near));
        s.lock().sched.paused = true;
        assert_eq!(sentence(&s.lock()), "The queue is paused.");
    }

    #[test]
    fn the_sentence_says_that_memory_is_reserved_and_not_full() {
        let s = state();
        wait(
            &s,
            "b1",
            1,
            "Waits for memory: needs 4.8 GB. 10.5 GB is free, but 7.0 GB of it is reserved for running jobs that do not use it yet.",
        );
        assert_eq!(
            sentence(&s.lock()),
            "Memory is reserved, not full: 10.5 GB is free, but 7.0 GB of it is reserved for running jobs that do not use it yet."
        );
    }

    /// More is reserved than is free: no number of GB "of it" is named, by the job or by the header.
    #[test]
    fn no_more_memory_is_said_to_be_reserved_than_is_free() {
        for (kept, said) in [
            (0.0, "6.0 GB is free, but all of it is"),
            (
                3.0,
                "6.0 GB is free (3.0 GB of it always stays free), but all the rest is",
            ),
        ] {
            let s = state();
            let mut c = s.lock();
            let cfg = crate::config::Config {
                ram_free_min_gb: kept,
                ..Default::default()
            };
            let at = |ram_free_gb| Env {
                ram_free_gb,
                cores: 32,
                ..Default::default()
            };
            for (gb, free) in [(7.0, 30.0), (2.0, 6.0)] {
                let mut req: Request =
                    serde_json::from_value(serde_json::json!({ "kind": "script",
                    "cwd": "", "command": "node a.mjs", "requester": "x", "priority": 0 }))
                    .unwrap();
                req.ram_gb = Some(gb);
                c.sched.enqueue(req, 0.0, true);
                c.sched.admit(&cfg, &at(free));
            }
            let why = format!("{said} reserved for running jobs that do not use it yet.");
            assert_eq!(
                c.sched.queue[0].why,
                format!("Waits for memory: needs 2.0 GB. {why}")
            );
            assert_eq!(sentence(&c), format!("Memory is reserved, not full: {why}"));
        }
    }

    #[test]
    fn the_sentence_says_that_the_shared_packages_are_half_renewed() {
        let s = state();
        wait(&s, "b1", 1, "");
        {
            let mut c = s.lock();
            let (config, env) = (c.config.clone(), c.env(0.0));
            assert_eq!(c.sched.admit(&config, &env).len(), 1);
            c.sched.running[0].req.kind = Kind::Gate;
        }
        wait(&s, "b2", 1, "x");
        assert!(sentence(&s.lock()).starts_with("A release gate runs"));
        let t = s.lock().sched.running[0].ticket;
        assert!(s.started(t, None, None, Some("packages-stuck"), None));
        assert!(sentence(&s.lock()).starts_with("The shared packages are half renewed"));
    }

    #[test]
    fn e6_the_sentence_names_a_job_that_only_holds_a_place() {
        let s = state();
        wait(&s, "b1086", 1, "");
        {
            let mut c = s.lock();
            let (config, env) = (c.config.clone(), c.env(0.0));
            assert_eq!(c.sched.admit(&config, &env).len(), 1);
            c.sched.running[0].idle = true;
        }
        wait(&s, "b1091", 1, "CPU is at 99 %; new jobs wait from 85 %.");
        let said = sentence(&s.lock());
        assert!(said.starts_with("The processor is busy"), "{said}");
        assert!(said.contains("A job of B1086 only holds a place"), "{said}");
    }

    #[test]
    fn room_for_a_team_needs_a_short_queue_a_free_processor_and_memory() {
        let s = state();
        let at = |t: f64, cpu, ram_free_gb| {
            let mut c = s.lock();
            c.load.push(LoadPoint {
                t,
                cpu,
                ram_free_gb,
            })
        };
        let no = || room(&s.lock()).unwrap_err();
        (s.lock().load.commit_gb, s.lock().load.commit_limit_gb) = (40.0, 60.0);
        // Long ago it was full; the last five minutes have 4 GB and half the processor on average.
        at(0.0, 100.0, 0.1);
        at(1000.0, 90.0, 1.0);
        at(1100.0, 10.0, 7.0);
        wait(&s, "b1", 9, "");
        assert_eq!(room(&s.lock()), Ok(()));
        s.lock().load.commit_gb = 55.0;
        assert!(no().contains("5 GB left of the 60 GB"));
        s.lock().load.commit_gb = 40.0;
        at(1200.0, 10.0, 0.5);
        assert!(no().starts_with("Only 2.8 GB"));
        for t in 1501..1510 {
            at(t as f64, 97.0, 9.0);
        }
        assert!(no().starts_with("The processor was 97 % busy"), "{}", no());
        wait(&s, "b2", 1, "");
        assert!(no().starts_with("10 jobs wait already"), "{}", no());
    }
}
