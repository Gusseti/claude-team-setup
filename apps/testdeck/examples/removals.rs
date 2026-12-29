//! Prints which worktrees and leftovers the automatic removal would take on this PC, and why the others stay. It removes
//! nothing and asks the same functions as the window.
//!
//!   cargo run --release --example removals [-- <history.db>]
//!
//! Jobs of the queue are seen by their programs (the client of a waiting job runs too). With `history.db` the caches of
//! every checkout a job ran in count as well; the database is only read.
use std::sync::Arc;
use testdeck::config::Config;
use testdeck::state::{AppState, Deps};
use testdeck::worktrees::{self, Tree, Verdict};
use testdeck::{folders, history::History, lanes, leftovers, removal};

fn mb(bytes: u64) -> String {
    format!("{:>8.1} MB", bytes as f64 / f64::from(1 << 20))
}

fn main() -> anyhow::Result<()> {
    let jobs: Vec<folders::JobPath> = match std::env::args().nth(1) {
        Some(path) => {
            // A copy: opening the history may change it.
            let copy = std::env::temp_dir().join(format!("removals-{}.db", std::process::id()));
            std::fs::copy(&path, &copy)?;
            let jobs = History::open(&copy)?.job_paths();
            let _ = std::fs::remove_file(&copy);
            jobs
        }
        None => Vec::new(),
    };
    let deps = Deps {
        lanes: Arc::new(lanes::GateHost),
        ..Deps::fake()
    };
    let s = AppState::new(Config::default(), None, deps);
    let mut trees = worktrees::with_keeper(&s, |k| k.list())
        .and_then(|l| l)
        .map_err(anyhow::Error::msg)?;
    trees.sort_by_key(|t| std::cmp::Reverse(t.size));
    let print = |title: &str, verdict: Verdict| {
        let part: Vec<&Tree> = trees.iter().filter(|t| t.verdict == verdict).collect();
        let sum = part.iter().map(|t| t.size).sum();
        println!("\n{title}: {}, {}", part.len(), mb(sum).trim());
        for t in part {
            let branch = t.branch.as_deref().unwrap_or("no branch");
            println!("  {}  {}  ({branch})  {}", mb(t.size), t.name, t.reason);
        }
    };
    print("Worktrees that would go", Verdict::Goes);
    print(
        "Worktrees that stay, with a button for the owner",
        Verdict::Stays,
    );
    print("Worktrees nobody removes here", Verdict::Never);

    let temp = removal::own_temp_folder().unwrap_or_default();
    let left = leftovers::free(&s, &temp, &jobs);
    let sum = left.iter().map(|l| l.size).sum();
    println!(
        "\nLeftovers that would go: {}, {}",
        left.len(),
        mb(sum).trim()
    );
    let mut kinds: Vec<&str> = left.iter().map(|l| l.why).collect();
    kinds.sort_unstable();
    kinds.dedup();
    for why in kinds {
        let part: Vec<_> = left.iter().filter(|l| l.why == why).collect();
        println!(
            "  {} {why}, {}",
            part.len(),
            mb(part.iter().map(|l| l.size).sum()).trim()
        );
        for l in part.iter().take(12) {
            println!("    {}  {}", mb(l.size), l.path.display());
        }
        if part.len() > 12 {
            println!("    and {} more", part.len() - 12);
        }
    }
    Ok(())
}
