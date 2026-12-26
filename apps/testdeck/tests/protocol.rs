//! The real exe, headless, on a free port and a scratch data folder: the HTTP protocol the gate scripts speak, the
//! taken-port refusal (E4) and the first-start copy (E3). Never touches the real data folder or the real port.
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

const EXE: &str = env!("CARGO_BIN_EXE_testdeck");

struct Run {
    child: Child,
    /// Everything the exe wrote to stderr so far.
    log: mpsc::Receiver<String>,
}

impl Drop for Run {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn scratch(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("testdeck-protocol-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn spawn(data: &Path, port: u16, migrate_from: Option<&Path>) -> Run {
    let mut cmd = Command::new(EXE);
    cmd.args(["--headless", "--port", &port.to_string()])
        .env("TESTDECK_DATA_DIR", data)
        // The look at leftovers reads the temp folder.
        .env("TEMP", data)
        .env("TMP", data)
        .env_remove("TESTDECK_MIGRATE_FROM")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    if let Some(from) = migrate_from {
        cmd.env("TESTDECK_MIGRATE_FROM", from);
    }
    let mut child = cmd.spawn().unwrap();
    let stderr = child.stderr.take().unwrap();
    let (tx, log) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    Run { child, log }
}

/// The first stderr line that holds `needle`.
fn wait_for(run: &Run, needle: &str) -> String {
    let deadline = std::time::Instant::now() + Duration::from_secs(60);
    loop {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        match run.log.recv_timeout(left) {
            Ok(line) if line.contains(needle) => return line,
            Ok(_) => {}
            Err(_) => panic!("the exe never wrote a line with {needle:?}"),
        }
    }
}

fn listening_port(run: &Run) -> u16 {
    let line = wait_for(run, "listening on 127.0.0.1:");
    line.rsplit(':').next().unwrap().trim().parse().unwrap()
}

/// One HTTP/1.1 request on a fresh connection; returns the status code and the body.
fn http(port: u16, method: &str, path: &str, body: Option<(&str, &str)>) -> (u16, String) {
    let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
    let (ctype, payload) = body.unwrap_or(("application/json", ""));
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\n\r\n{payload}",
        payload.len()
    );
    s.write_all(req.as_bytes()).unwrap();
    let mut raw = String::new();
    s.read_to_string(&mut raw).unwrap();
    let status = raw.split_whitespace().nth(1).unwrap().parse().unwrap();
    (
        status,
        raw.split_once("\r\n\r\n")
            .map_or(String::new(), |p| p.1.to_string()),
    )
}

fn json(body: &str) -> serde_json::Value {
    serde_json::from_str(body.trim()).unwrap_or_else(|e| panic!("not JSON ({e}): {body:?}"))
}

#[test]
fn a_job_that_waited_before_a_restart_goes_before_a_newer_one() {
    let data = scratch("again");
    let run = spawn(&data, 0, None);
    let port = listening_port(&run);
    http(port, "POST", "/pause", Some(("application/json", "{}")));
    let ask = |extra: String| {
        let body = format!(
            r#"{{"kind":"script","cwd":"x","command":"a","requester":"t","win_pid":{}{extra}}}"#,
            std::process::id()
        );
        let (code, body) = http(port, "POST", "/acquire", Some(("application/json", &body)));
        assert_eq!(code, 200, "{body}");
        json(&body)
    };
    assert_eq!(ask(String::new())["position"], 1);
    // This test process must live a second, else its own age allows no waiting time.
    std::thread::sleep(std::time::Duration::from_millis(2100));
    assert_eq!(ask(String::new())["position"], 2);
    assert_eq!(ask(r#","waited_secs":0"#.into())["position"], 3);
    let old = ask(r#","waited_secs":99999"#.into());
    assert!(old["position"].as_u64().unwrap() <= 2, "{old}");
}

#[test]
fn a_job_asks_for_a_turn_runs_and_gives_it_back() {
    let data = scratch("flow");
    let run = spawn(&data, 0, None);
    let port = listening_port(&run);

    let (code, body) = http(port, "GET", "/health", None);
    assert_eq!((code, json(&body)["app"].as_str()), (200, Some("testdeck")));

    // A POST without a JSON content type is refused (a web page could send one without a preflight).
    let (code, _) = http(port, "POST", "/pause", Some(("text/plain", "")));
    assert_eq!(code, 415);

    let ask =
        r#"{"kind":"jest","cwd":"x","command":"jt.sh a.test.ts","requester":"t","suites":150}"#;
    let (code, body) = http(port, "POST", "/acquire", Some(("application/json", ask)));
    assert_eq!(code, 200, "{body}");
    let reply = json(&body);
    let ticket = reply["ticket"].as_u64().unwrap();
    // The one-second tick grants it; poll until then.
    let mut workers = None;
    for _ in 0..40 {
        let poll = format!(r#"{{"ticket":{ticket}}}"#);
        let (_, body) = http(port, "POST", "/acquire", Some(("application/json", &poll)));
        let r = json(&body);
        if r["status"] == "granted" {
            workers = r["workers"].as_u64();
            break;
        }
    }
    let workers = workers.expect("the job was never granted");
    assert!(workers >= 1, "{workers}");

    let t = format!(r#"{{"ticket":{ticket}}}"#);
    assert_eq!(
        http(port, "POST", "/heartbeat", Some(("application/json", &t))).0,
        200
    );
    let (_, status) = http(port, "GET", "/status", None);
    assert_eq!(
        json(&status)["running"].as_array().unwrap().len(),
        1,
        "{status}"
    );
    // What `slipway status` prints.
    let (code, said) = http(port, "GET", "/summary", None);
    assert_eq!(code, 200);
    assert!(said.starts_with("Slipway: 1 running, 0 waiting"), "{said}");
    assert!(said.contains("Runs: t, "), "{said}");
    assert!(said.contains("Room for another team: "), "{said}");
    // What `slipway clean` prints; a scratch run knows no repository.
    let (code, said) = http(port, "GET", "/clean", None);
    assert_eq!(code, 503);
    assert!(
        said.contains("no list of worktrees: no team-setup.env"),
        "{said}"
    );
    let done = format!(r#"{{"ticket":{ticket},"exit_code":0}}"#);
    assert_eq!(
        http(port, "POST", "/release", Some(("application/json", &done))).0,
        200
    );
    let (_, status) = http(port, "GET", "/status", None);
    assert!(
        json(&status)["running"].as_array().unwrap().is_empty(),
        "{status}"
    );
    drop(run);
    let _ = std::fs::remove_dir_all(&data);
}

/// The steps a command says it has: shown while its process lives, and no part of the queue.
#[test]
fn a_command_says_its_steps_and_the_summary_shows_them() {
    let data = scratch("plan");
    let run = spawn(&data, 0, None);
    let port = listening_port(&run);
    let say = |body: String| {
        let (code, said) = http(port, "POST", "/plan", Some(("application/json", &body)));
        assert_eq!((code, json(&said)["status"].as_str()), (200, Some("ok")));
    };
    let me = std::process::id();
    say(format!(
        r#"{{"win_pid":{me},"title":"Release gate","folder":"wb70-x","steps":[{{"name":"Build"}},{{"name":"Tests"}}]}}"#
    ));
    say(format!(r#"{{"win_pid":{me},"step":0,"state":"passed"}}"#));
    // A process nobody can find has no list.
    say(r#"{"win_pid":4000000000,"title":"gone","steps":[{"name":"a"}]}"#.to_string());
    let (_, said) = http(port, "GET", "/summary", None);
    assert!(
        said.contains("Steps of B70, Release gate: Build (passed); Tests (next)\n"),
        "{said}"
    );
    assert!(!said.contains("gone"), "{said}");
    assert!(
        said.starts_with("Slipway: 0 running, 0 waiting"),
        "a planned step is no job: {said}"
    );
    drop(run);
    let _ = std::fs::remove_dir_all(&data);
}

/// The turn to merge: one has it, the next is told who has it, a process that is gone holds nothing.
#[test]
fn one_landing_at_a_time_has_the_turn() {
    let data = scratch("landing");
    let run = spawn(&data, 0, None);
    let port = listening_port(&run);
    let ask = |pr: u32, pid: u32, more: &str| {
        let body = format!(r#"{{"pr":{pr},"win_pid":{pid}{more}}}"#);
        json(&http(port, "POST", "/landing", Some(("application/json", &body))).1)
    };
    let mut first = Command::new(EXE)
        .args(["--headless", "--port", "0"])
        .env("TESTDECK_DATA_DIR", data.join("other"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let me = std::process::id();
    let r = ask(11, first.id(), "");
    assert_eq!(r["status"], "yours", "{r}");
    assert_eq!(ask(11, first.id(), "")["turn"], r["turn"]);
    let r = ask(12, me, "");
    assert_eq!(
        (&r["status"], &r["position"], &r["holder"]),
        (&"waiting".into(), &1.into(), &11.into()),
        "{r}"
    );
    let (_, said) = http(port, "GET", "/summary", None);
    assert!(said.contains("Landing: #11 for "), "{said}");
    assert!(said.contains(", 1 waiting\n"), "{said}");
    // The first one is killed while the second waits for its turn.
    let killer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        first.kill().unwrap();
        first.wait().unwrap();
    });
    assert_eq!(ask(12, me, r#","wait":true"#)["status"], "yours");
    killer.join().unwrap();
    assert_eq!(ask(12, me, r#","done":true"#)["status"], "ok");
    let (_, said) = http(port, "GET", "/summary", None);
    assert!(!said.contains("Landing"), "{said}");
    drop(run);
    let _ = std::fs::remove_dir_all(&data);
}

/// E4: a taken port stops Slipway in plain words and starts no second queue.
#[test]
fn e4_a_taken_port_is_explained_and_no_second_queue_starts() {
    let holder = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = holder.local_addr().unwrap().port();
    let data = scratch("taken");
    let mut run = spawn(&data, port, None);
    let status = run.child.wait().unwrap();
    assert!(!status.success());
    let lines: Vec<String> = run.log.try_iter().collect();
    let text = lines.join("\n");
    assert!(text.contains(&format!("Port {port} is used by")), "{text}");
    assert!(
        text.contains("Try again") && text.contains("did not start a second queue"),
        "{text}"
    );
    // Nothing was created: no history, no config, no copy of anything.
    assert!(
        !data.join("history.db").exists(),
        "the refusal comes before any file is made"
    );
    // The holder still owns the port: no second listener took it.
    assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_err());
    drop(holder);
    let _ = std::fs::remove_dir_all(&data);
}

/// E3: the first start copies the Toolboks add-on's files once and leaves the source alone.
#[test]
fn e3_the_first_start_copies_the_old_data_and_leaves_the_source_alone() {
    let root = scratch("migrate");
    let old = root.join("old");
    std::fs::create_dir_all(&old).unwrap();
    std::fs::write(old.join("config.toml"), "cache_ttl_hours = 48\n").unwrap();
    std::fs::write(old.join("cache.db"), "").unwrap();
    let before: Vec<_> = ["config.toml", "cache.db"]
        .map(|n| std::fs::read(old.join(n)).unwrap())
        .into();
    let data = root.join("new");
    let run = spawn(&data, 0, Some(&old));
    let _ = listening_port(&run);
    assert!(data.join("cache.db").exists());
    let config = std::fs::read_to_string(data.join("config.toml")).unwrap();
    assert!(config.contains("cache_ttl_hours = 48"), "{config}");
    assert!(data.join("migrated-from-toolboks.txt").exists());
    let after: Vec<_> = ["config.toml", "cache.db"]
        .map(|n| std::fs::read(old.join(n)).unwrap())
        .into();
    assert_eq!(before, after, "the old folder is unchanged");
    assert_eq!(
        std::fs::read_dir(&old).unwrap().count(),
        2,
        "and gained no file"
    );
    drop(run);
    let _ = std::fs::remove_dir_all(&root);
}
