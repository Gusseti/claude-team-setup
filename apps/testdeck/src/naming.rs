//! What a job is, in plain words: its category (Tests, Checks, Builds, Browser checks, Release gate) and a name such as
//! "Lint, client", both read from the kind and the command a script sent. `name` is the one place that decides it; a
//! command it does not know is named by the command itself and goes under the category of its kind.
use crate::history::is_rdb;
use crate::scheduler::{Kind, Request};
use crate::state::FinishedJob;

/// The categories of the Jobs page, in page order.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Cat {
    #[default]
    Tests,
    Checks,
    Builds,
    Browser,
    Gate,
}

impl Cat {
    pub const ALL: [Cat; 5] = [
        Cat::Tests,
        Cat::Checks,
        Cat::Builds,
        Cat::Browser,
        Cat::Gate,
    ];

    /// The heading of its jobs.
    pub fn title(self) -> &'static str {
        match self {
            Cat::Tests => "Tests",
            Cat::Checks => "Checks",
            Cat::Builds => "Builds",
            Cat::Browser => "Browser checks",
            Cat::Gate => "Release gate",
        }
    }

    fn of(kind: Kind) -> Self {
        match kind {
            Kind::Jest => Cat::Tests,
            Kind::Build => Cat::Builds,
            Kind::Tsc | Kind::Lint => Cat::Checks,
            Kind::Gate => Cat::Gate,
        }
    }
}

/// What the name is read from.
#[derive(Clone, Copy, Debug)]
pub struct Work<'a> {
    pub kind: Kind,
    pub command: &'a str,
    pub cwd: &'a str,
    /// Folder name of the checkout, which tells the package in `cwd`.
    pub requester: &'a str,
    pub label: Option<&'a str>,
    pub rdb: bool,
}

impl<'a> From<&'a Request> for Work<'a> {
    fn from(r: &'a Request) -> Self {
        Self {
            kind: r.kind,
            command: &r.command,
            cwd: &r.cwd,
            requester: &r.requester,
            label: r.label.as_deref(),
            rdb: is_rdb(r.rdb, &r.command),
        }
    }
}

impl<'a> From<&'a FinishedJob> for Work<'a> {
    fn from(j: &'a FinishedJob) -> Self {
        Self {
            kind: j.kind,
            command: &j.command,
            cwd: &j.cwd,
            requester: &j.requester,
            label: j.label.as_deref(),
            rdb: is_rdb(j.rdb, &j.command),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Named {
    pub cat: Cat,
    pub name: String,
}

/// The category and the name of a job.
pub fn name(w: &Work) -> Named {
    match w.kind {
        Kind::Jest => Named {
            cat: Cat::Tests,
            name: jest_name(strip_gate_script(w.command), w.rdb),
        },
        Kind::Gate => Named {
            cat: Cat::Gate,
            name: gate_name(w.command),
        },
        _ => command_name(w),
    }
}

/// The same work in another checkout has the same key: the kind, the package and the command without its gate script.
/// Usual times are kept by it. ESLint on a few named files has a new file list each time: they all share one key, else
/// each one is unknown work that waits for `ram_flat_gb` (measured 2026-12-22: at most 1.1 GB, usually under 20 s).
pub fn usual_key(w: &Work) -> String {
    let (place, rest) = strip_cd(w);
    let rest = match w.kind == Kind::Lint && lints_named_files(rest) {
        true => "eslint <files>",
        false => rest,
    };
    format!(
        "{:?}\t{}\t{}\t{rest}",
        w.kind,
        w.rdb,
        place.unwrap_or_default()
    )
}

/// Whether each ESLint call of a command names its files, or a list made by `$(...)`, and nothing else heavy runs beside
/// it. A folder, a pattern or `.` may be a whole package.
fn lints_named_files(command: &str) -> bool {
    let heavy = ["npm ", "tsc", "node ", "next ", "jest"];
    let mut calls = command.split("eslint ").skip(1).peekable();
    calls.peek().is_some() && !heavy.iter().any(|w| command.contains(w)) && calls.all(names_files)
}

/// The arguments of one ESLint call, up to the next command: at least one file and nothing but files and options.
fn names_files(args: &str) -> bool {
    const CODE: [&str; 5] = [".ts", ".tsx", ".js", ".mjs", ".cjs"];
    let mut files = 0;
    for word in args.split_whitespace() {
        if word.starts_with("$(") {
            return true;
        }
        if word.starts_with(['|', '&', ';', '>', ')']) || word.starts_with("2>") {
            break;
        }
        let bare = word.trim_end_matches([';', ')']);
        let name = bare.trim_matches(['"', '\'']);
        let file = !name.contains('*') && CODE.iter().any(|end| name.ends_with(end));
        // `--max-warnings 0`: an option and its number.
        if !file && !name.starts_with('-') && name.parse::<u32>().is_err() {
            return false;
        }
        files += usize::from(file);
        if bare.len() < word.len() {
            break;
        }
    }
    files > 0
}

/// The command without its gate script prefix: `bash /c/Users/x/.claude/gate/jt.sh --rdb a.test.ts` becomes
/// `--rdb a.test.ts`. Other text comes back as it is.
pub fn strip_gate_script(text: &str) -> &str {
    for script in ["jt.sh ", "heavy.sh ", "rdb-lock.sh "] {
        let Some(i) = text.find(script) else { continue };
        let (before, after) = (&text[..i], text[i + script.len()..].trim_start());
        // The script path, behind at most `timeout 120 bash <path>`: a longer lead-in means jt.sh is only mentioned.
        let path_end = before.is_empty()
            || before.ends_with(['/', '\\'])
            || before.trim_end().ends_with("bash");
        if path_end && before.split_whitespace().count() <= 4 && !after.is_empty() {
            return after;
        }
    }
    text
}

/// The command as a person would type it: without the gate script that only asks for the turn.
pub fn shown_command(command: &str) -> String {
    let rest = strip_gate_script(command);
    let rest = match rest.len() != command.len() && command.contains("jt.sh ") {
        true => format!("jt.sh {rest}"),
        false => strip_shell(rest).to_string(),
    };
    cut(&rest, 600)
}

fn cut(text: &str, most: usize) -> String {
    if text.chars().count() <= most {
        return text.to_string();
    }
    let mut short: String = text.chars().take(most).collect();
    short.push('\u{2026}');
    short
}

fn strip_shell(text: &str) -> &str {
    text.strip_prefix("bash -c ").unwrap_or(text).trim_start()
}

/// The package and the rest of a command that first goes there: `cd client && npm run lint`.
fn strip_cd<'a>(w: &Work<'a>) -> (Option<String>, &'a str) {
    let mut place = package(w.cwd, w.requester);
    let mut rest = strip_shell(strip_gate_script(w.command));
    while let Some((dir, after)) = rest
        .strip_prefix("cd ")
        .and_then(|r| r.split_once("&&").or_else(|| r.split_once(';')))
    {
        place = enter(place, dir.trim(), w.requester);
        rest = after.trim_start();
    }
    (place, rest)
}

/// The package a folder lies in: the first folder below the checkout, or below `apps` or `packages`.
fn package(folder: &str, checkout: &str) -> Option<String> {
    let parts: Vec<&str> = folder
        .split(['/', '\\'])
        .filter(|p| !p.is_empty())
        .collect();
    let top = parts
        .iter()
        .rposition(|p| p.eq_ignore_ascii_case(checkout))?;
    let mut below = &parts[top + 1..];
    if let [".claude", "worktrees", _, rest @ ..] = below {
        below = rest;
    }
    if let ["apps" | "packages", rest @ ..] = below {
        below = rest;
    }
    below.first().map(|p| p.to_string())
}

/// Where `cd dir` leads from package `at`.
fn enter(at: Option<String>, dir: &str, checkout: &str) -> Option<String> {
    let dir = dir.trim_matches(['"', '\'']);
    if dir.starts_with('/') || dir.contains(':') {
        return package(dir, checkout);
    }
    if dir.contains('$') || (at.is_some() && !dir.starts_with("..")) {
        return at;
    }
    let mut parts = dir
        .split(['/', '\\'])
        .filter(|p| !matches!(*p, "" | "." | ".." | "apps" | "packages"));
    parts.next().map(str::to_string)
}

/// `check-line-endings` -> "Line endings".
fn plain(stem: &str) -> String {
    let words = stem
        .strip_prefix("check-")
        .unwrap_or(stem)
        .replace(['-', '_'], " ");
    capital(&words)
}

fn capital(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or(String::new(), |c| {
        c.to_uppercase().collect::<String>() + chars.as_str()
    })
}

fn file_name(path: &str) -> &str {
    path.trim_matches(['"', '\''])
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
}

/// `a/b/goods-in.real.test.ts` -> `goods-in`.
fn suite(path: &str) -> &str {
    let file = file_name(path);
    let end = [".real.", ".test.", ".spec."]
        .iter()
        .filter_map(|e| file.find(e))
        .min();
    &file[..end.unwrap_or(file.len())]
}

fn gate_name(command: &str) -> String {
    let script = command
        .split_whitespace()
        .map(file_name)
        .find(|w| w.ends_with(".sh"));
    match script {
        Some("gate.sh") | None => "Release gate".into(),
        Some(s) => plain(s.trim_end_matches(".sh")),
    }
}

/// Jest options that take the next word.
const JEST_VALUES: [&str; 9] = [
    "--files-from",
    "--maxWorkers",
    "-w",
    "--config",
    "-c",
    "--shard",
    "--seed",
    "--testTimeout",
    "--roots",
];

fn jest_name(args: &str, rdb: bool) -> String {
    let base = if rdb { "Database tests" } else { "Tests" };
    let this_change = if rdb {
        "Database tests"
    } else {
        "Tests for this change"
    };
    if args.contains("--findRelatedTests") {
        return this_change.into();
    }
    let mut words = args
        .split_whitespace()
        .skip_while(|w| matches!(*w, "npx" | "jest" | "node"))
        .take_while(|w| !w.contains('>') && *w != "|" && *w != "&&" && *w != ";");
    let (mut paths, mut filtered): (Vec<&str>, bool) = (Vec::new(), false);
    while let Some(w) = words.next() {
        if w == "--files-from" {
            return match words.next().map(list_name).unwrap_or_default() {
                list if list.is_empty() => this_change.into(),
                list => format!("{base}, {list}"),
            };
        }
        if JEST_VALUES.contains(&w) {
            words.next();
        } else if w == "-t" || w == "--testNamePattern" {
            filtered = true;
        } else if !w.starts_with('-') && (!filtered || w.contains(".test.")) {
            // The quotes of a test name are gone by now, so only a path counts after `-t`.
            paths.push(w.trim_matches(['"', '\'']));
        }
    }
    let meta =
        !rdb && !paths.is_empty() && paths.iter().all(|p| p.split('/').next() == Some("meta"));
    let base = if meta { "Rule tests" } else { base };
    match paths[..] {
        [] => base.into(),
        [p] if meta && suite(p) == "meta" => base.into(),
        [p] => format!("{base}, {}", suite(p)),
        [p, ..] => format!("{base}, {} and {} more", suite(p), paths.len() - 1),
    }
}

/// What a list of test files is called; empty for the lists the checks write for one change (`plain.txt`, `rdb.txt`,
/// `rel4832.txt`).
fn list_name(path: &str) -> String {
    let stem = file_name(path).split('.').next().unwrap_or_default();
    let letters = stem.trim_end_matches(|c: char| c.is_ascii_digit());
    let own = [
        "plain", "rdb", "rel", "related", "files", "list", "tests", "suites", "",
    ];
    if own.contains(&letters) {
        return String::new();
    }
    stem.replace(['-', '_'], " ")
}

/// One recognised tool of a command line: its category, its name, and the package when the script names one.
struct Tool {
    cat: Cat,
    what: String,
    place: Option<String>,
}

fn tool(words: &[&str]) -> Option<Tool> {
    let found = |cat, what: &str| {
        Some(Tool {
            cat,
            what: what.into(),
            place: None,
        })
    };
    let mut words = words
        .iter()
        .copied()
        .skip_while(|w| w.contains('=') || *w == "time" || *w == "exec")
        .peekable();
    if words.peek() == Some(&"timeout") {
        words.nth(1);
    }
    let program = words.next()?;
    let rest: Vec<&str> = words.collect();
    let script = |name: &str| -> Option<Tool> {
        let (head, place) = name.split_once(':').unwrap_or((name, ""));
        let mut tool = match head {
            "typecheck" => found(Cat::Checks, "Types"),
            "lint" => found(Cat::Checks, "Lint"),
            "build" => found(Cat::Builds, "Build"),
            "test" => found(Cat::Tests, "Tests"),
            _ if name.contains("browser") => found(Cat::Browser, "Browser check"),
            _ => None,
        }?;
        if head == "lint" && !place.is_empty() {
            tool.place = Some(place.into());
        }
        Some(tool)
    };
    match file_name(program) {
        "npm" => {
            let run = rest.iter().position(|w| *w == "run")?;
            let mut tool = script(rest.get(run + 1)?)?;
            let prefix = rest.iter().position(|w| *w == "--prefix");
            if let Some(dir) = prefix.and_then(|i| rest.get(i + 1)) {
                tool.place = tool.place.or(Some(file_name(dir).to_string()));
            }
            Some(tool)
        }
        "cargo" => match *rest.first()? {
            "test" => found(Cat::Tests, "Tests"),
            "build" => found(Cat::Builds, "Build"),
            "clippy" => found(Cat::Checks, "Lint"),
            "fmt" => found(Cat::Checks, "Format"),
            "check" => found(Cat::Checks, "Types"),
            _ => None,
        },
        "npx" | "node" => {
            let at = rest.iter().position(|w| !w.starts_with('-'))?;
            let file = file_name(rest[at]);
            let stem = file.split('.').next().unwrap_or(file);
            match stem {
                "next" if rest.contains(&"build") => found(Cat::Builds, "Build"),
                "tsc" => found(Cat::Checks, "Types"),
                "eslint" => found(Cat::Checks, "Lint"),
                "playwright" => found(Cat::Browser, "Browser check"),
                "jest" => found(Cat::Tests, "Tests"),
                "browser-check" => found(Cat::Browser, "Browser check"),
                _ if stem.starts_with("check-") || rest[at + 1..].contains(&"--check") => {
                    Some(Tool {
                        cat: Cat::Checks,
                        what: plain(stem),
                        // A rule script looks at the whole checkout, wherever it was started.
                        place: Some(String::new()),
                    })
                }
                _ => None,
            }
        }
        _ => None,
    }
}

fn command_name(w: &Work) -> Named {
    let line = strip_shell(strip_gate_script(w.command));
    let mut place = package(w.cwd, w.requester);
    let mut tools: Vec<Tool> = Vec::new();
    for step in line
        .split([';', '|', '(', ')', '\n'])
        .flat_map(|s| s.split("&&"))
    {
        let words: Vec<&str> = step.split_whitespace().collect();
        if let ["cd", dir, ..] = words[..] {
            place = enter(place, dir, w.requester);
        } else if let Some(mut t) = tool(&words) {
            t.place = t.place.or_else(|| place.clone()).filter(|p| !p.is_empty());
            tools.push(t);
        }
    }
    let own = Cat::of(w.kind);
    let cat = match tools.first() {
        Some(first) if !tools.iter().any(|t| t.cat == own) => first.cat,
        _ => own,
    };
    // A label is the script's own name for the work.
    if let Some(label) = w.label.filter(|l| !l.is_empty()) {
        return Named {
            cat,
            name: capital(label),
        };
    }
    Named {
        cat,
        name: joined(&tools).unwrap_or_else(|| unknown(line)),
    }
}

/// "Lint, client", "Types, build and browser check, client", "Rule scripts".
fn joined(tools: &[Tool]) -> Option<String> {
    let mut whats: Vec<String> = Vec::new();
    for t in tools {
        if !whats.contains(&t.what) {
            whats.push(t.what.clone());
        }
    }
    let place = tools.first()?.place.clone();
    let place = place.filter(|p| tools.iter().all(|t| t.place.as_ref() == Some(p)));
    let what = match &whats[..] {
        [one] => one.clone(),
        many if many.len() > 3 => "Several checks".into(),
        [first, middle @ .., last] => {
            let middle: String = middle
                .iter()
                .map(|m| format!(", {}", m.to_lowercase()))
                .collect();
            format!("{first}{middle} and {}", last.to_lowercase())
        }
        [] => return None,
    };
    Some(match place {
        Some(p) => format!("{what}, {p}"),
        None => what,
    })
}

/// A command nobody named: itself, with file names for long paths.
fn unknown(line: &str) -> String {
    let words: Vec<&str> = line
        .split_whitespace()
        .map(|w| {
            let long = w.matches(['/', '\\']).count() > 1;
            if long {
                file_name(w)
            } else {
                w
            }
        })
        .collect();
    let words = match &words[..] {
        ["bash" | "sh", rest @ ..] if !rest.is_empty() => rest,
        all => all,
    };
    cut(&words.join(" "), 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named(kind: Kind, command: &str, cwd: &str) -> (Cat, String) {
        let n = name(&Work {
            kind,
            command,
            cwd,
            requester: "wB1",
            label: None,
            rdb: is_rdb(false, command),
        });
        (n.cat, n.name)
    }

    /// Commands as `history.db` of a working PC holds them (2026-12-19), with the folder they ran in.
    #[test]
    fn real_commands_get_a_category_and_a_plain_name() {
        use Cat::*;
        const HEAVY: &str = "bash /c/Users/x/.claude/gate/heavy.sh ";
        const JT: &str = "bash /c/Users/x/.claude/gate/jt.sh ";
        let tree = r"D:\repo\.claude\worktrees\wB1";
        for (kind, script, command, folder, cat, name) in [
            (Kind::Lint, HEAVY, "npm run lint", "server", Checks, "Lint, server"),
            (Kind::Lint, HEAVY, "npm run lint:tests", "tests", Checks, "Lint, tests"),
            (Kind::Lint, HEAVY, "npm run lint:scripts", "tests", Checks, "Lint, scripts"),
            (Kind::Lint, HEAVY, "bash -c cd client && npm run lint", "", Checks, "Lint, client"),
            (Kind::Lint, HEAVY, "npm --prefix client run lint", "", Checks, "Lint, client"),
            (Kind::Lint, HEAVY, "npx eslint src/app/shipments", "client", Checks, "Lint, client"),
            (Kind::Lint, HEAVY, "bash -c cd D:/repo/.claude/worktrees/wB1/client && npx eslint src/lib/a.ts 2>&1 | tail -8",
             "", Checks, "Lint, client"),
            (Kind::Lint, HEAVY, "bash -c node scripts/check-line-endings.mjs --base origin/staging", "", Checks, "Line endings"),
            (Kind::Lint, HEAVY, "bash -c node scripts/check-duplicate-blocks.mjs --base origin/staging", "", Checks,
             "Duplicate blocks"),
            (Kind::Lint, HEAVY, "bash -c node scripts/sync-web-shared.mjs --check", "", Checks, "Sync web shared"),
            (Kind::Lint, HEAVY, "bash -c node scripts/sync-web-shared.mjs --check && node scripts/check-lockfile-audit.mjs \
             --base x && node scripts/check-line-endings.mjs --base x && node scripts/check-renamed-names.mjs", "", Checks,
             "Several checks"),
            (Kind::Lint, HEAVY, "bash -c cd landing && npm run build", "", Builds, "Build, landing"),
            (Kind::Lint, HEAVY, "bash -c cd client && node ../scripts/browser-check.mjs", "", Browser, "Browser check, client"),
            (Kind::Lint, HEAVY, "bash -c node scripts/core-set.mjs", "", Checks, "node scripts/core-set.mjs"),
            (Kind::Lint, HEAVY, "bash -c bash C:/Users/x/AppData/Local/Temp/b985-t1.sh", "", Checks, "b985-t1.sh"),
            (Kind::Tsc, HEAVY, "npx tsc --noEmit", "client", Checks, "Types, client"),
            (Kind::Tsc, HEAVY, "npm run typecheck", "server", Checks, "Types, server"),
            (Kind::Tsc, HEAVY, "bash -c cd tests && npm run typecheck:ratchet", "", Checks, "Types, tests"),
            (Kind::Tsc, HEAVY, "node --max-old-space-size=8192 node_modules/typescript/bin/tsc -p tsconfig.tests.json --noEmit",
             "tests", Checks, "Types, tests"),
            (Kind::Tsc, HEAVY, "bash -c cd tests && npm run typecheck:ratchet && npm run lint:tests", "", Checks,
             "Types and lint, tests"),
            (Kind::Build, HEAVY, "npx next build --webpack", "client", Builds, "Build, client"),
            (Kind::Build, HEAVY, "npm run build", "server", Builds, "Build, server"),
            (Kind::Build, HEAVY, "cargo build --release", r"apps\testdeck", Builds, "Build, testdeck"),
            (Kind::Build, HEAVY, "cargo check --all-targets", r"apps\testdeck", Checks, "Types, testdeck"),
            (Kind::Build, HEAVY, "node ../scripts/browser-check.mjs", "client", Browser, "Browser check, client"),
            (Kind::Build, HEAVY, "bash -c cd client && npx tsc --noEmit && npx next build --webpack && node ../scripts/browser-check.mjs",
             "", Builds, "Types, build and browser check, client"),
            (Kind::Build, HEAVY, "npx playwright test", "tests", Browser, "Browser check, tests"),
            (Kind::Build, HEAVY, "true", "", Builds, "true"),
            (Kind::Jest, JT, "meta/", "tests", Tests, "Rule tests"),
            (Kind::Jest, JT, "meta", "tests", Tests, "Rule tests"),
            (Kind::Jest, JT, "meta/system-map.test.ts", "tests", Tests, "Rule tests, system-map"),
            (Kind::Jest, JT, "--files-from C:/Users/x/Temp/plain.txt", "tests", Tests, "Tests for this change"),
            (Kind::Jest, JT, "--rdb --files-from /tmp/rel4832.txt", "tests", Tests, "Database tests"),
            (Kind::Jest, JT, "--files-from meta/source-root-walkers.txt", "tests", Tests, "Tests, source root walkers"),
            (Kind::Jest, JT, "--rdb --files-from ../scripts/core-suites.txt", "tests", Tests, "Database tests, core suites"),
            (Kind::Jest, JT, "page-level/goodsInPage.test.tsx", "tests", Tests, "Tests, goodsInPage"),
            (Kind::Jest, JT, "page-level/pickTaskPhone -t 4464 a b", "tests", Tests, "Tests, pickTaskPhone"),
            (Kind::Jest, JT, "--rdb real-db/po-receive.real.test.ts real-db/cart", "tests", Tests,
             "Database tests, po-receive and 1 more"),
            (Kind::Jest, "", "npx jest", "tests", Tests, "Tests"),
            (Kind::Gate, "", "bash /c/Users/x/.claude/gate/gate.sh all", "", Gate, "Release gate"),
            (Kind::Gate, "", "bash /c/x/gate/regen-prisma-clients.sh workState", "", Gate, "Regen prisma clients"),
        ] {
            let cwd = format!(r"{tree}\{folder}");
            let full = format!("{script}{command}");
            assert_eq!(named(kind, &full, &cwd), (cat, name.to_string()), "{full}");
        }
    }

    #[test]
    fn a_label_a_script_gave_is_the_name_and_the_command_still_gives_the_category() {
        let n = |label, command| {
            name(&Work {
                kind: Kind::Build,
                command,
                cwd: "",
                requester: "",
                label: Some(label),
                rdb: false,
            })
        };
        let stack = n(
            "local stack: client build (webpack)",
            "heavy.sh npx next build",
        );
        assert_eq!(
            (stack.cat, &*stack.name),
            (Cat::Builds, "Local stack: client build (webpack)")
        );
        let cargo = n(
            "testdeck: cargo test",
            "heavy.sh bash -c cargo test --locked 2>&1 | head",
        );
        assert_eq!(
            (cargo.cat, &*cargo.name),
            (Cat::Tests, "Testdeck: cargo test")
        );
    }

    #[test]
    fn the_usual_time_is_shared_by_checkouts_and_not_by_packages() {
        let key = |command: &str, cwd: &str, requester: &str| {
            usual_key(&Work {
                kind: Kind::Lint,
                command,
                cwd,
                requester,
                label: None,
                rdb: false,
            })
        };
        let a = key("bash /c/a/heavy.sh npm run lint", r"D:\w\wB1\client", "wB1");
        assert_eq!(
            a,
            key(
                "bash /d/b/heavy.sh bash -c cd client && npm run lint",
                r"D:\w\wB2",
                "wB2"
            )
        );
        assert_ne!(
            a,
            key("bash /c/a/heavy.sh npm run lint", r"D:\w\wB1\server", "wB1")
        );
    }

    /// Commands as `history.db` holds them (2026-12-22).
    #[test]
    fn eslint_on_named_files_is_the_same_work_whatever_the_files() {
        let key = |command: &str| {
            usual_key(&Work {
                kind: Kind::Lint,
                command: &format!("bash /c/a/heavy.sh {command}"),
                cwd: r"D:\w\wB1\client",
                requester: "wB1",
                label: None,
                rdb: false,
            })
        };
        let few = key("npx eslint src/lib/a.ts");
        for same in [
            "npx eslint src/app/b/page.tsx src/lib/c.ts",
            "npx eslint --max-warnings 0 \"src/app/[id]/page.tsx\" 2>&1 | tail -8",
            "bash -c cd D:/w/wB1/client && npx eslint src/a.tsx && echo OK",
            "bash -c cd D:/w/wB1/client; npx eslint $(git diff --name-only)",
            "bash -c npx eslint a.tsx; cd ../server && npx eslint b.ts",
        ] {
            assert_eq!(few, key(same), "{same}");
        }
        // These may read a whole package, or run something bigger beside it.
        for other in [
            "npx eslint .",
            "npx eslint src",
            "npx eslint \"src/**/*.ts\"",
            "npx eslint --max-warnings 0",
            "npm run lint",
            "bash -c npx eslint a.ts && npm run typecheck",
            "bash -c npx eslint a.ts; cd ../server && npx eslint .",
            "bash -c node ../scripts/lint-cached.mjs",
        ] {
            assert_ne!(few, key(other), "{other}");
        }
    }

    #[test]
    fn the_command_is_shown_without_the_script_that_only_asks_for_the_turn() {
        assert_eq!(
            shown_command("bash /c/x/gate/jt.sh --rdb a.test.ts"),
            "jt.sh --rdb a.test.ts"
        );
        assert_eq!(
            shown_command("bash /c/x/gate/heavy.sh bash -c cd client && npm run lint"),
            "cd client && npm run lint"
        );
        assert_eq!(shown_command("npx jest"), "npx jest");
        assert_eq!(shown_command(&"x".repeat(900)).chars().count(), 601);
    }

    #[test]
    fn the_gate_script_prefix_is_cut_and_other_text_is_kept() {
        for (full, shown) in [
            (
                "bash /c/Users/x/.claude/gate/jt.sh --rdb real-db/a.test.ts",
                "--rdb real-db/a.test.ts",
            ),
            ("timeout 120 bash ~/.claude/gate/jt.sh meta/", "meta/"),
            ("bash heavy.sh npx next build", "npx next build"),
            (r"C:\Users\x\.claude\gate\jt.sh  a b", "a b"),
            // Only mentioned, or nothing after it: unchanged.
            (
                "grep -rn foo bar jt.sh README.md",
                "grep -rn foo bar jt.sh README.md",
            ),
            ("bash /c/x/gate/jt.sh ", "bash /c/x/gate/jt.sh "),
            ("npx jest src/a.test.ts", "npx jest src/a.test.ts"),
        ] {
            assert_eq!(strip_gate_script(full), shown, "{full}");
        }
    }
}
