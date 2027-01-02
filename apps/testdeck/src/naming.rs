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
    Scripts,
    Gate,
}

impl Cat {
    pub const ALL: [Cat; 6] = [
        Cat::Tests,
        Cat::Checks,
        Cat::Builds,
        Cat::Browser,
        Cat::Scripts,
        Cat::Gate,
    ];

    /// The heading of its jobs.
    pub fn title(self) -> &'static str {
        match self {
            Cat::Tests => "Tests",
            Cat::Checks => "Checks",
            Cat::Builds => "Builds",
            Cat::Browser => "Browser checks",
            Cat::Scripts => "Scripts",
            Cat::Gate => "Release gate",
        }
    }

    fn of(kind: Kind) -> Self {
        match kind {
            Kind::Jest => Cat::Tests,
            Kind::Build => Cat::Builds,
            Kind::Tsc | Kind::Lint => Cat::Checks,
            Kind::Script => Cat::Scripts,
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

/// What a planned step is called when its command gave it no name: as the job it becomes is called.
pub fn step_name(command: &str, folder: &str) -> String {
    let line = strip_shell(command.trim());
    let words: Vec<&str> = line.split_whitespace().collect();
    for (i, word) in words.iter().enumerate() {
        let then = words.get(i + 1).copied().unwrap_or_default();
        let tests = |from: usize| {
            let args = words.get(from..).unwrap_or_default().join(" ");
            jest_name(&args, is_rdb(false, line))
        };
        match (file_name(word), then) {
            ("slipway" | "slipway.sh", "test") => return tests(i + 2),
            ("jt.sh" | "slipway-test.sh", _) => return tests(i + 1),
            ("slipway" | "slipway.sh", "check") => {
                let full = words.contains(&"--full");
                return if full { "Full check" } else { "Quick checks" }.into();
            }
            ("slipway" | "slipway.sh", "land") => return "Landing".into(),
            ("gate.sh", "prepare") => return "Prepare the release gate".into(),
            ("gate.sh", "all" | "auto") => return "Release gate".into(),
            _ => {}
        }
    }
    command_name(&Work {
        kind: Kind::Script,
        command: line,
        cwd: folder,
        requester: folder,
        label: None,
        rdb: false,
    })
    .name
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

/// Whether a command of kind "build" builds something. `heavy.sh` calls every command it does not know a build; what is
/// none counts as a script, which needs far less RAM.
pub fn is_build(command: &str) -> bool {
    strip_gate_script(command)
        .split(|c: char| c.is_whitespace() || "\"';&|()".contains(c))
        .map(file_name)
        .any(|w| {
            w == "build"
                || w.starts_with("build:")
                || w.starts_with("browser-check.")
                || matches!(w, "cargo" | "msbuild")
        })
}

/// Whether the command runs cargo on as many threads as the grant says: it has a cargo command that `heavy.sh` holds to
/// the grant (build, check, test and the like), and it names no number of jobs for any of them.
pub fn cargo_takes_grant(command: &str) -> bool {
    let line = strip_gate_script(command);
    if line.contains("CARGO_BUILD_JOBS=") {
        return false;
    }
    let mut takes = false;
    for part in line.split(|c: char| ";&|()\n".contains(c)) {
        let mut words = part
            .split(|c: char| c.is_whitespace() || "\"'".contains(c))
            .filter(|w| !w.is_empty());
        // why: a folder may be called cargo; only a command after the word makes it the program.
        if !words.any(|w| matches!(file_name(w), "cargo" | "cargo.exe")) {
            continue;
        }
        let args: Vec<&str> = words.take_while(|w| *w != "--").collect();
        let mut rest = args.iter().copied();
        let sub = loop {
            match rest.next() {
                Some("--color" | "--config" | "-Z" | "-C") => _ = rest.next(),
                Some(w) if w.starts_with(['+', '-']) => {}
                other => break other.unwrap_or_default(),
            }
        };
        let held = matches!(
            sub,
            "build"
                | "b"
                | "check"
                | "c"
                | "clippy"
                | "test"
                | "t"
                | "nextest"
                | "bench"
                | "doc"
                | "d"
        ) || (sub == "tauri" && rest.next() == Some("build"));
        if !held {
            continue;
        }
        let named = |w: &&str| {
            w.starts_with("-j") || w.starts_with("--jobs") || w.starts_with("--build-jobs")
        };
        if args.iter().any(named) {
            return false;
        }
        takes = true;
    }
    takes
}

/// What a script is known by when the same command never ran: its file name with the first plain word after it
/// (`server`, `test`), its file name alone, then the folder it lies in. Its RAM is read from the last runs of the first
/// of these that has any (`Core::expected_ram`). A line that names the file twice has no key with a word.
pub fn script_family(w: &Work) -> [Option<String>; 3] {
    let line = strip_shell(strip_gate_script(w.command));
    let ends = [".mjs", ".cjs", ".js", ".ts", ".sh", ".py", ".ps1"];
    let file = line
        .split(|c: char| c.is_whitespace() || "\"';&|()=".contains(c))
        .find(|word| ends.iter().any(|end| word.ends_with(end)));
    let Some(file) = file else {
        return [None, None, Some(folder_key(w.cwd))];
    };
    let name = file_name(file);
    let dir = file[..file.len() - name.len()].trim_end_matches(['/', '\\']);
    let folder = match dir.starts_with('/') || dir.contains(':') {
        true => folder_key(dir),
        false => folder_key(&format!("{}/{dir}", w.cwd)),
    };
    // why: `x.mjs client` may need ten times what `x.mjs server` does; one of them is no guess for the other.
    let word = first_word(line.split_once(file).map_or("", |(_, after)| after));
    // why: in `x.mjs down && x.mjs run` the word of the first call says nothing about what the second needs.
    let once = line.matches(name).count() == 1;
    [
        once.then(|| format!("script\t{name}\t{word}")),
        Some(format!("script\t{name}")),
        Some(folder),
    ]
}

/// The first argument of lower-case letters and `-` that is no option, before the command ends; else empty.
fn first_word(args: &str) -> &str {
    for word in args.lines().next().unwrap_or_default().split_whitespace() {
        if word.starts_with(['|', '&', ';', '<', '>']) || word.starts_with("2>") {
            break;
        }
        let bare = word.trim_end_matches([';', ')']);
        let plain = bare.trim_matches(['"', '\'']);
        let letters = plain.bytes().all(|b| b.is_ascii_lowercase() || b == b'-');
        if letters && !plain.is_empty() && !plain.starts_with('-') {
            return plain;
        }
        if bare.len() < word.len() {
            break;
        }
    }
    ""
}

/// `/d/a/b`, `D:\a\b\` and `d:/a/b` are one folder.
fn folder_key(path: &str) -> String {
    let path = path.replace('\\', "/").to_lowercase().replace("/./", "/");
    let path = path.trim_end_matches("/.").trim_end_matches('/');
    let drive = path.as_bytes();
    let path = match drive.len() > 2 && drive[0] == b'/' && drive[2] == b'/' {
        true => format!("{}:{}", &path[1..2], &path[2..]),
        false => path.to_string(),
    };
    format!("folder\t{path}")
}

/// The keys a RAM peak is kept under: the same work, and for a script its family.
pub fn peak_keys(w: &Work) -> Vec<String> {
    let mut keys = vec![usual_key(w)];
    if w.kind == Kind::Script {
        keys.extend(script_family(w).into_iter().flatten());
    }
    keys
}

/// The number of a batch in a name or a path: `1096` for `b1096-link`, `wB1096` or `D:/x/B1096/run.mjs`. A session id in
/// a path (`...-b101-...`) is none.
fn batch(text: &str) -> Option<&str> {
    text.split(['/', '\\', ' ', '"', '\''])
        .filter(|part| !is_session(part))
        .flat_map(|part| part.split(|c: char| !c.is_ascii_alphanumeric()))
        .find_map(|word| {
            let word = word.strip_prefix('w').unwrap_or(word);
            let digits = word.strip_prefix(['b', 'B'])?;
            let number = (2..=5).contains(&digits.len());
            (number && digits.bytes().all(|b| b.is_ascii_digit())).then_some(digits)
        })
}

/// `81c5ebfe-7d9e-410b-b81d-7d2790952019`.
fn is_session(part: &str) -> bool {
    part.len() == 36
        && part.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// Who asks, to keep the jobs of one thread together in the queue: the thread the client names, else the batch in the checkout, the folder or the
/// command, else the session whose folder it runs in, else the checkout. Many teams work from one checkout or from a
/// folder called "scratchpad", so the checkout alone put them all in one.
pub fn team(sent: &str, requester: &str, cwd: &str, command: &str) -> String {
    if !sent.is_empty() {
        return sent.to_string();
    }
    if let Some(n) = [requester, cwd, command].into_iter().find_map(batch) {
        return format!("b{n}");
    }
    let session = cwd.split(['/', '\\']).find(|part| is_session(part));
    session.unwrap_or(requester).to_string()
}

/// What a team is called on the page: its batch, else the checkout.
pub fn who(req: &Request) -> String {
    team_name(&req.requester, &req.cwd, &req.command)
}

/// `who` of a job from its parts.
pub fn team_name(requester: &str, cwd: &str, command: &str) -> String {
    batch_name(&[requester, cwd, command]).unwrap_or_else(|| requester.to_string())
}

/// The first batch these texts name, as the page writes it.
pub fn batch_name(texts: &[&str]) -> Option<String> {
    let found = texts.iter().find_map(|text| batch(text));
    found.map(|n| format!("B{n}"))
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
            // `--gpu` is heavy.sh's own word (it asks for the graphics card), not part of the command.
            return after.strip_prefix("--gpu ").map_or(after, str::trim_start);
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
    // `slipway chain` wraps a heavy step with `pipefail`.
    text.strip_prefix("bash -o pipefail -c ")
        .or_else(|| text.strip_prefix("bash -c "))
        .unwrap_or(text)
        .trim_start()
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
            "slipway: cargo test",
            "heavy.sh bash -c cargo test --locked 2>&1 | head",
        );
        assert_eq!(
            (cargo.cat, &*cargo.name),
            (Cat::Tests, "Slipway: cargo test")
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
        assert_eq!(
            shown_command("bash /c/x/gate/heavy.sh bash -o pipefail -c cd client && npm run lint"),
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
            ("bash heavy.sh --gpu npx next build", "npx next build"),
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

    #[test]
    fn e1_a_script_is_no_build() {
        for build in [
            "npx next build --webpack",
            "npm run build",
            "npm run build:css",
            "bash -c cd client && npx next build",
            "node ../scripts/browser-check.mjs",
            "cargo test -j 8",
            "bash -c cd x; cargo clippy",
        ] {
            assert!(
                is_build(&format!("bash /c/x/gate/heavy.sh {build}")),
                "{build}"
            );
        }
        for script in [
            "node a1-10.mjs",
            "bash D:/x/builder/run.sh a",
            "node build-report.mjs",
            "bash -c until grep -q done out; do sleep 3; done; node b.mjs",
        ] {
            assert!(
                !is_build(&format!("bash /c/x/gate/heavy.sh {script}")),
                "{script}"
            );
        }
    }

    #[test]
    fn a_cargo_command_takes_the_grant_unless_it_names_its_jobs() {
        let takes = |line: &str| cargo_takes_grant(&format!("bash /c/x/gate/heavy.sh {line}"));
        for line in [
            "cargo build",
            "cargo b --release",
            "cargo check",
            "cargo clippy --all-targets -- -D warnings",
            "cargo +nightly --locked test -p game -- --test-threads=1",
            "cargo --color never bench",
            "cargo nextest run",
            "cargo doc",
            "cargo tauri build",
            "--gpu cargo test",
            "bash -c cd /d/src/cargo && cargo t 2>&1 | tail -5",
            "bash -c cargo fmt --check && cargo clippy",
            "/c/Users/x/.cargo/bin/cargo.exe build",
        ] {
            assert!(takes(line), "{line}");
        }
        for line in [
            "cargo build -j 4",
            "cargo build -j4",
            "cargo test --jobs=4",
            "cargo nextest run --build-jobs 4",
            "bash -c cargo check && cargo build -j 4",
            "bash -c CARGO_BUILD_JOBS=4 cargo build",
            "cargo fmt --check",
            "cargo run",
            "cargo metadata",
            "cd /d/src/cargo && npm run build",
            "bash verify.sh",
        ] {
            assert!(!takes(line), "{line}");
        }
    }

    #[test]
    fn e1_a_script_is_known_by_its_name_and_its_folder() {
        let family = |command: &str, cwd: &str| {
            script_family(&Work {
                kind: Kind::Script,
                command: &format!("bash /c/x/gate/heavy.sh {command}"),
                cwd,
                requester: "",
                label: None,
                rdb: false,
            })
            .map(Option::unwrap_or_default)
        };
        let hunt = r"D:\repo\hunt\b1086";
        let a = family("node c9-lostbin.mjs R5 6", hunt);
        assert_eq!(
            a,
            [
                "script\tc9-lostbin.mjs\t",
                "script\tc9-lostbin.mjs",
                "folder\td:/repo/hunt/b1086"
            ]
        );
        assert_eq!(a, family("bash -c \"node ./c9-lostbin.mjs R7\"", hunt));
        assert_eq!(
            a,
            family("node /d/repo/hunt/b1086/c9-lostbin.mjs", r"D:\other")
        );
        assert_eq!(family("node t3/map.mjs", r"D:\s")[2], "folder\td:/s/t3");
        assert_eq!(family("npx playwright test", r"D:\s\")[2], "folder\td:/s");
    }

    #[test]
    fn e3_a_team_is_its_thread_else_its_batch_else_its_session() {
        const S: &str = "e0a8fac2-9f05-4258-b101-946679901af7";
        let scratch = format!(r"C:\Temp\claude\{S}\scratchpad");
        for (sent, requester, cwd, command, want) in [
            ("mcp:1", "b1096-link", "", "", "mcp:1"),
            ("", "b1096-link", "", "", "b1096"),
            ("", "wB1081", "", "", "b1081"),
            (
                "",
                "repo",
                r"D:\repo\hunt\B1087-tools",
                "node a.mjs",
                "b1087",
            ),
            (
                "",
                "repo",
                r"D:\repo",
                "node D:/repo/hunt/b1084/T3/16a.js",
                "b1084",
            ),
            ("", "scratchpad", &scratch, "node s2-20.mjs", S),
            (
                "",
                "repo",
                r"D:\repo",
                "node b1.mjs b12345678 ab1096",
                "repo",
            ),
        ] {
            assert_eq!(
                team(sent, requester, cwd, command),
                want,
                "{requester} {cwd}"
            );
        }
    }

    #[test]
    fn a_planned_step_is_named_as_its_job_will_be() {
        for (command, want) in [
            (
                "bash ~/.claude/gate/gate.sh prepare",
                "Prepare the release gate",
            ),
            ("bash ~/.claude/gate/gate.sh all", "Release gate"),
            ("slipway check", "Quick checks"),
            ("slipway check --full", "Full check"),
            ("slipway land 5 --close 6", "Landing"),
            ("slipway test tests/a/goods-in.test.ts", "Tests, goods-in"),
            (
                "cd tests && slipway test --rdb a.real.test.ts b.real.test.ts",
                "Database tests, a and 1 more",
            ),
            ("slipway test", "Tests"),
            ("bash /c/x/gate/jt.sh a.test.ts", "Tests, a"),
            ("cd client && npm run lint", "Lint, client"),
            ("node scripts/core-set.mjs", "node scripts/core-set.mjs"),
        ] {
            assert_eq!(step_name(command, "repo"), want, "{command}");
        }
    }
}
