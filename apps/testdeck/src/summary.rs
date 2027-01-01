//! `GET /summary`: what `slipway status` prints. A few plain lines for an agent: what runs, what waits and what holds
//! it, and whether another team fits. The figures and sentences are those of `/status` and the Jobs page.
use crate::naming;
use crate::state::{AppState, Shared};
use crate::ui::fmt_dur;
use axum::extract::State;

/// So many running jobs get a line of their own.
const SHOWN: usize = 6;
/// A gate that waits for Allow this long gets a line, so that somebody tells the owner.
pub const GATE_TELL_SECS: crate::scheduler::Secs = 10.0 * 60.0;

pub async fn get(State(s): State<Shared>) -> String {
    text(&s)
}

fn text(s: &AppState) -> String {
    let now = s.now();
    let c = s.lock();
    let (running, queue) = (&c.sched.running, &c.sched.queue);
    let mut out = format!(
        "Slipway: {} running, {} waiting{}. Processor {:.0} %, {:.1} GB of memory free.\n",
        running.len(),
        queue.len(),
        if c.sched.paused { ", paused" } else { "" },
        c.load.cpu_avg,
        c.load.ram_free_gb
    );
    for r in running.iter().take(SHOWN) {
        out += &format!(
            "Runs: {}, {}, for {}\n",
            c.projects.label(&r.req.cwd, &naming::who(&r.req)),
            naming::name(&(&r.req).into()).name,
            fmt_dur(now - r.granted_at)
        );
    }
    if running.len() > SHOWN {
        out += &format!("Runs: {} more\n", running.len() - SHOWN);
    }
    if let Some(card) = crate::hold::card_line(&c) {
        out += &card;
        out.push('\n');
    }
    // A gate that waits for Allow holds no place, so it is not what comes next.
    if let Some(q) = queue
        .iter()
        .find(|q| !c.sched.gate_waits.contains_key(&q.ticket))
    {
        out += &format!(
            "Next: {}, {}, has waited {}. {}\n",
            c.projects.label(&q.req.cwd, &naming::who(&q.req)),
            naming::name(&(&q.req).into()).name,
            fmt_dur(now - q.enqueued_at),
            crate::hold::sentence(&c)
        );
    }
    let plans = c.plans.list();
    for plan in plans.iter().take(SHOWN) {
        let steps = plan.rows(now).into_iter();
        let steps: Vec<String> = steps
            .map(|(step, words)| format!("{} ({words})", step.name))
            .collect();
        out += &format!(
            "Steps of {}, {}: {}\n",
            plan.team,
            plan.title,
            steps.join("; ")
        );
    }
    if plans.len() > SHOWN {
        out += &format!("Steps of {} more commands\n", plans.len() - SHOWN);
    }
    out += &c.gate_lines(now, GATE_TELL_SECS).concat();
    out += &crate::landing::text(now);
    for (_, wrong) in &c.routine {
        out += &format!("Planned work: {wrong}\n");
    }
    if let Some(wrong) = &c.staging {
        out += &format!("Staging: {wrong}\n");
    }
    out += &match crate::hold::room(&c) {
        Ok(()) => "Room for another team: yes\n".to_string(),
        Err(why) => format!("Room for another team: no. {why}\n"),
    };
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gpu::Card;
    use crate::state::Deps;

    #[test]
    fn status_shows_the_graphics_card_its_holder_and_why_a_job_waits() {
        let config = crate::config::Config {
            mirror_dir: crate::mirror::scratch_dir("summary-gpu"),
            ..Default::default()
        };
        let s = AppState::new(config, None, Deps::fake());
        assert!(!text(&s).contains("Graphics card"), "no card, no line");
        assert!(s.status_json()["load"]["card"].is_null());
        {
            let mut c = s.lock();
            c.load.card = Some(Card {
                load: 12.0,
                used_gb: 1.0,
                total_gb: 10.0,
            });
            (c.load.ram_free_gb, c.load.ram_total_gb) = (24.0, 32.0);
            for batch in ["wA", "wB"] {
                let req = serde_json::json!({ "kind": "build", "cwd": "", "command": "blender -b a.blend",
                    "priority": 0, "requester": batch, "gpu": true });
                c.sched
                    .enqueue(serde_json::from_value(req).unwrap(), 0.0, true);
            }
            let env = c.env(0.0);
            let cfg = c.config.clone();
            assert_eq!(c.sched.admit(&cfg, &env).len(), 1);
        }
        let out = text(&s);
        assert!(
            out.contains(
                "Graphics card: 12 % busy, 1.0 of 10.0 GB of its memory used. Held by: wA, "
            ),
            "{out}"
        );
        assert!(
            out.contains("Waits for the graphics card: #1 (wA) holds it."),
            "{out}"
        );
        let json = s.status_json();
        assert_eq!(json["load"]["card"]["load"], 12.0);
        assert_eq!(json["running"][0]["gpu"], true);
        assert_eq!(json["queue"][0]["gpu"], true);
        assert!(
            crate::hold::sentence(&s.lock()).starts_with("Waits for the graphics card: "),
            "the card's GB are not the memory"
        );
    }
}
