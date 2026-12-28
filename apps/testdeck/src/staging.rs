//! The staging watch: every 5 minutes it asks which commit is deployed and whether the start page opens. It only reads,
//! only on staging, and says something only when it is wrong: one toast then, one when it is good again, and a line in
//! `slipway status` in between. The addresses come from team-setup.env, the machine's and each other project's own;
//! without `TEAM_VERSION_URL` it is off. `slipway land` waits for the deploy of its own merge itself.
use crate::lanes::{setup_value, windows_path};
use crate::projects::Projects;
use crate::state::AppState;
use crate::worktrees::{git, run};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

const EVERY: Duration = Duration::from_secs(5 * 60);
const ANSWER_TIME: Duration = Duration::from_secs(20);
/// One bad answer may be a restart of a deploy.
const BAD_ROUNDS: u32 = 2;
/// 45 minutes on the same old commit: a deploy takes about 10. Rounds and not a clock, so a PC that slept starts no alarm.
const OLD_ROUNDS: u32 = 9;

/// What is watched.
struct Site {
    version: String,
    page: Option<String>,
    repo: PathBuf,
    branch: String,
}

impl Site {
    /// None: the watch is off. `at` is the checkout of a second project; the machine's settings name their own.
    fn read(text: &str, at: Option<&Path>) -> Result<Option<Self>, String> {
        let get = |key: &str| setup_value(text, key).filter(|v| !v.is_empty());
        let Some(version) = get("TEAM_VERSION_URL") else {
            return Ok(None);
        };
        let page = get("TEAM_STAGING_PAGE");
        for url in std::iter::once(&version).chain(&page) {
            if !is_staging(url) {
                return Err(format!(
                    "it is not watched: {url} is not an https address of staging"
                ));
            }
        }
        let repo = match at {
            Some(root) => root.to_path_buf(),
            None => {
                let repo = get("TEAM_REPO").ok_or("it is not watched: TEAM_REPO is not set")?;
                windows_path(&repo)
            }
        };
        Ok(Some(Self {
            version,
            page,
            repo,
            branch: get("TEAM_INTEGRATION_BRANCH").unwrap_or_else(|| "staging".into()),
        }))
    }
}

/// Only an https address whose host says staging and not production is ever asked.
fn is_staging(url: &str) -> bool {
    let url = url.to_ascii_lowercase();
    let host = url
        .strip_prefix("https://")
        .and_then(|rest| rest.split(['/', '?', '#', '\\']).next());
    host.is_some_and(|h| {
        h.contains("staging") && !h.contains("prod") && !h.contains(['@', '{', '['])
    })
}

/// The answer of an address, or why there is none. A redirect is an answer and is not followed.
fn ask(url: &str) -> Result<String, String> {
    let mut curl = Command::new("curl");
    curl.args(["-q", "-g", "-fsS", "--proto", "=https", "--max-time"])
        .arg(ANSWER_TIME.as_secs().to_string())
        .args(["--url", url]);
    match run(curl, ANSWER_TIME + Duration::from_secs(5))? {
        (0, out) => Ok(out),
        (22, _) => Err("answers with an error".into()),
        (code, _) => Err(format!("does not answer (curl {code})")),
    }
}

/// The deployed commit in the answer of the version address.
fn deployed(answer: &str) -> Result<String, String> {
    let v: serde_json::Value = serde_json::from_str(answer).unwrap_or_default();
    ["commit", "sha"]
        .iter()
        .find_map(|key| v[*key].as_str())
        .filter(|c| c.len() >= 7 && c.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| "names no deployed commit".into())
}

/// The newest commit of the branch on the server, without changing the checkout.
fn newest(repo: &Path, branch: &str) -> Result<String, String> {
    let name = format!("refs/heads/{branch}");
    // A sign-in window every 5 minutes, or a hanging connection that outlives git, is worse than no answer.
    let quiet = ["-c", "credential.interactive=never"];
    let slow = ["-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=60"];
    let ask = ["ls-remote", "origin", &name];
    match git(repo, &[&quiet[..], &slow[..], &ask[..]].concat())? {
        (0, out) => out
            .split_whitespace()
            .next()
            .map(str::to_string)
            .ok_or_else(|| format!("no branch {branch}")),
        (code, _) => Err(format!("git ls-remote ended with {code}")),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Version,
    Page,
    OldCommit,
    /// The watch itself cannot see: only `slipway status` says it.
    Watch,
}

/// What the rounds before said, and what is wrong now.
#[derive(Default)]
struct Watch {
    version_bad: u32,
    page_bad: u32,
    branch_bad: u32,
    /// The deployed commit that is not the newest one, and for how many rounds.
    old: Option<(String, u32)>,
    wrong: Vec<(Kind, String)>,
}

/// One more bad round, or none.
fn count(before: &mut u32, bad: bool) -> bool {
    *before = if bad { *before + 1 } else { 0 };
    *before >= BAD_ROUNDS
}

impl Watch {
    /// One round: the newest commit of the branch, the deployed one and the start page (None: not watched).
    fn round(
        &mut self,
        newest: Result<String, String>,
        version: Result<String, String>,
        page: Option<Result<(), String>>,
    ) {
        let blind = count(&mut self.branch_bad, newest.is_err());
        if newest.is_err() && version.is_err() && !matches!(page, Some(Ok(()))) {
            // Nothing answers, GitHub neither: the network of this PC. What was wrong before stays, and the count of
            // bad answers starts again, so the first round after a sleep starts no alarm.
            (self.version_bad, self.page_bad) = (0, 0);
            self.wrong.retain(|(kind, _)| *kind != Kind::Watch);
            if blind {
                let why = "it cannot be looked at: neither it nor GitHub answers this PC";
                self.wrong.push((Kind::Watch, why.into()));
            }
            return;
        }
        let mut wrong = Vec::new();
        if count(&mut self.version_bad, version.is_err()) {
            let why = version.as_ref().err().map(String::as_str);
            let why = format!("the version address {}", why.unwrap_or_default());
            wrong.push((Kind::Version, why));
        }
        if let (Ok(commit), Ok(newest)) = (version, &newest) {
            let rounds = match &self.old {
                Some((before, n)) if *before == commit => n + 1,
                _ => 0,
            };
            if newest.starts_with(&commit) {
                self.old = None;
            } else {
                if rounds >= OLD_ROUNDS {
                    let minutes = u64::from(rounds) * EVERY.as_secs() / 60;
                    let newest = newest.get(..8).unwrap_or(newest);
                    let why = format!("{commit} has been deployed for {minutes} minutes while the branch is at {newest}");
                    wrong.push((Kind::OldCommit, why));
                }
                self.old = Some((commit, rounds));
            }
        } else {
            // An old commit stays old until an answer says otherwise.
            let before = self.wrong.iter().find(|(k, _)| *k == Kind::OldCommit);
            wrong.extend(before.cloned());
        }
        let page = page.unwrap_or(Ok(()));
        if count(&mut self.page_bad, page.is_err()) {
            wrong.extend(
                page.err()
                    .map(|e| (Kind::Page, format!("the start page {e}"))),
            );
        }
        if let (true, Err(why)) = (blind, newest) {
            let why = format!("its newest commit is not known: {why}");
            wrong.push((Kind::Watch, why));
        }
        self.wrong = wrong;
    }

    fn text(&self) -> Option<String> {
        let all: Vec<&str> = self.wrong.iter().map(|(_, why)| why.as_str()).collect();
        (!all.is_empty()).then(|| all.join("; "))
    }

    /// The toast after a round: something is wrong that was not wrong before, or all is good again.
    fn news(&self, before: &[(Kind, String)]) -> Option<(&'static str, String)> {
        let loud = |all: &[(Kind, String)]| -> Vec<Kind> {
            let kinds = all.iter().map(|(k, _)| *k);
            kinds.filter(|k| *k != Kind::Watch).collect()
        };
        let (before, now) = (loud(before), loud(&self.wrong));
        if now.iter().any(|k| !before.contains(k)) {
            return Some(("Staging needs a look", self.text().unwrap_or_default()));
        }
        (now.is_empty() && !before.is_empty()).then(|| ("Staging is good again", String::new()))
    }

    /// Asks once.
    fn look(&mut self, site: &Site) {
        let newest = newest(&site.repo, &site.branch);
        let version = ask(&site.version).and_then(|a| deployed(&a));
        let page = site.page.as_deref().map(|p| ask(p).map(|_| ()));
        self.round(newest, version, page);
    }
}

/// A site to watch: the main checkout of its project (empty for the machine's), the project's name, and the site.
type Watched = (PathBuf, String, Result<Option<Site>, String>);

/// The machine's site, from the text of its settings, and each other project's from its own.
fn sites(machine: Option<String>, projects: &Projects) -> Vec<Watched> {
    let mut all = Vec::new();
    let name = projects.list().into_iter().find(|p| p.machine);
    if let Some(text) = machine {
        let name = name.map(|p| p.name).unwrap_or_default();
        all.push((PathBuf::new(), name, Site::read(&text, None)));
    }
    for p in projects.list().into_iter().filter(|p| !p.machine) {
        let site = Site::read(&p.settings(), Some(&p.root));
        all.push((p.root, p.name, site));
    }
    all
}

/// The thread of the watch; blocks for ever. The settings are read each round.
pub fn watch(s: &AppState) {
    let mut watches: BTreeMap<PathBuf, Watch> = BTreeMap::new();
    loop {
        let projects = crate::projects::current(s);
        let text = s.lanes.config_file().map(std::fs::read_to_string);
        let machine = text.map(Result::unwrap_or_default);
        let mut wrong = Vec::new();
        let mut kept = BTreeMap::new();
        for (key, name, site) in sites(machine, &projects) {
            let mut watch = watches.remove(&key).unwrap_or_default();
            let before = watch.wrong.clone();
            // With one project nothing has to say which.
            let named = |text: &str| match projects.several() {
                true => format!("{name}: {text}"),
                false => text.to_string(),
            };
            match site {
                Ok(None) => continue,
                Err(why) => {
                    watch = Watch::default();
                    watch.wrong.push((Kind::Watch, why));
                }
                Ok(Some(site)) => {
                    watch.look(&site);
                    if let Some((title, body)) = watch.news(&before) {
                        match body.is_empty() && projects.several() {
                            true => crate::notify::toast(title, &name),
                            false => crate::notify::toast(title, &named(&body)),
                        }
                    }
                }
            }
            wrong.extend(watch.text().map(|t| named(&t)));
            kept.insert(key, watch);
        }
        watches = kept;
        s.lock().staging = (!wrong.is_empty()).then(|| wrong.join("; "));
        std::thread::sleep(EVERY);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NEW: &str = "99bdfddbb4c01122334455667788990011223344";

    fn ok(commit: &str) -> Result<String, String> {
        Ok(commit.into())
    }
    fn bad<T>() -> Result<T, String> {
        Err("does not answer (curl 28)".into())
    }

    #[test]
    fn only_https_addresses_of_staging_are_asked() {
        for good in [
            "https://api.staging.example.com/api/version",
            "https://STAGING.example.com",
        ] {
            assert!(is_staging(good), "{good}");
        }
        for no in [
            "https://api.example.com/version",
            "https://api.example.com/staging",
            "https://api.example.com?staging",
            "https://staging.prod.example.com/",
            "https://staging@host/",
            "http://staging.example.com/",
            "https://{api.example.com,x.staging}/",
            "--config staging",
            "",
        ] {
            assert!(!is_staging(no), "{no}");
        }
    }

    #[test]
    fn it_is_off_without_an_address_and_says_so_when_one_is_not_staging() {
        let base = "TEAM_REPO=\"C:/r\"\nTEAM_INTEGRATION_BRANCH=\"next\"\n";
        let read = |text: &str| Site::read(text, None);
        assert!(read(base).unwrap().is_none());
        let on = format!("{base}TEAM_VERSION_URL=\"https://staging.example.com/version\"\n");
        let site = read(&on).unwrap().unwrap();
        assert_eq!((site.branch.as_str(), site.page), ("next", None));
        let page = format!("{on}TEAM_STAGING_PAGE=\"https://app.example.com/\"\n");
        let why = read(&page).err().unwrap();
        assert!(why.contains("https://app.example.com/"), "{why}");
    }

    #[test]
    fn each_project_that_names_its_address_is_watched() {
        let (dir, _scratch) = crate::removal::tests::scratch("staging-projects");
        let mut projects = Projects::default();
        for (name, settings) in [
            (
                "shop",
                "TEAM_VERSION_URL=\"https://staging.example.com/version\"\n",
            ),
            ("tool", ""),
        ] {
            let root = dir.join(name);
            std::fs::create_dir_all(root.join(".git")).unwrap();
            crate::removal::tests::file(&root.join(crate::projects::FILE), settings);
            projects.see(&root.to_string_lossy());
        }
        let all = sites(None, &projects);
        let watched: Vec<_> = all
            .iter()
            .map(|(_, name, site)| (name.as_str(), matches!(site, Ok(Some(_)))))
            .collect();
        assert_eq!(watched, [("shop", true), ("tool", false)]);
    }

    #[test]
    fn the_deployed_commit_is_read_from_json() {
        let answer = r#"{"version":"1.2.3","commit":"99BDFDDB","environment":"staging"}"#;
        assert_eq!(deployed(answer).unwrap(), "99bdfddb");
        assert_eq!(deployed(r#"{"sha":"99bdfddb"}"#).unwrap(), "99bdfddb");
        for no in [
            "<html>",
            "{}",
            r#"{"commit":"unknown"}"#,
            r#"{"commit":""}"#,
        ] {
            assert!(deployed(no).is_err(), "{no}");
        }
    }

    /// A round, then what `slipway status` says and the title of the toast.
    fn round(
        w: &mut Watch,
        newest: Result<String, String>,
        version: Result<String, String>,
        page: Result<(), String>,
    ) -> (String, &'static str) {
        let before = w.wrong.clone();
        w.round(newest, version, Some(page));
        let news = w.news(&before).map_or("", |(title, _)| title);
        (w.text().unwrap_or_default(), news)
    }
    const LOOK: &str = "Staging needs a look";
    const GOOD: &str = "Staging is good again";
    const GONE: &str = "the version address does not answer (curl 28)";
    const PAGE: &str = "the start page does not answer (curl 28)";
    const OLD: &str = "aaaaaaaa has been deployed for 45 minutes while the branch is at 99bdfddb";

    fn quiet() -> (String, &'static str) {
        (String::new(), "")
    }

    /// A watch that told about an old commit.
    fn old() -> Watch {
        let mut w = Watch::default();
        for _ in 0..OLD_ROUNDS {
            assert_eq!(round(&mut w, ok(NEW), ok("aaaaaaaa"), Ok(())), quiet());
        }
        assert_eq!(
            round(&mut w, ok(NEW), ok("aaaaaaaa"), Ok(())),
            (OLD.into(), LOOK)
        );
        w
    }

    #[test]
    fn one_bad_answer_is_nothing_and_the_second_in_a_row_is_told_once() {
        let mut w = Watch::default();
        assert_eq!(round(&mut w, ok(NEW), bad(), bad()), quiet());
        assert_eq!(round(&mut w, ok(NEW), ok("99bdfddb"), Ok(())), quiet());
        assert_eq!(round(&mut w, ok(NEW), bad(), Ok(())), quiet());
        assert_eq!(round(&mut w, ok(NEW), bad(), bad()), (GONE.into(), LOOK));
        let both = format!("{GONE}; {PAGE}");
        assert_eq!(round(&mut w, ok(NEW), bad(), bad()), (both.clone(), LOOK));
        assert_eq!(round(&mut w, ok(NEW), bad(), bad()), (both, ""));
        assert_eq!(
            round(&mut w, ok(NEW), ok("99bdfddb"), bad()),
            (PAGE.into(), "")
        );
        assert_eq!(
            round(&mut w, ok(NEW), ok("99bdfddb"), Ok(())),
            (String::new(), GOOD)
        );
        assert_eq!(round(&mut w, ok(NEW), ok("99bdfddb"), Ok(())), quiet());
    }

    #[test]
    fn an_old_commit_stays_wrong_until_an_answer_names_another() {
        let mut w = old();
        assert_eq!(round(&mut w, ok(NEW), bad(), Ok(())), (OLD.into(), ""));
        assert_eq!(round(&mut w, bad(), ok("aaaaaaaa"), Ok(())).1, "");
        assert_eq!(
            round(&mut w, ok(NEW), bad(), Ok(())),
            (OLD.into(), ""),
            "one bad answer since"
        );
        let outage = round(&mut w, ok(NEW), bad(), Ok(()));
        assert_eq!(
            outage,
            (format!("{GONE}; {OLD}"), LOOK),
            "an outage on top is told"
        );
        // Another old commit: deploys go on, only behind the merges.
        assert_eq!(
            round(&mut w, ok(NEW), ok("bbbbbbbb"), Ok(())),
            (String::new(), GOOD)
        );
        assert_eq!(
            round(&mut old(), ok(NEW), ok("99bdfddb"), Ok(())),
            (String::new(), GOOD)
        );
    }

    #[test]
    fn without_a_network_nothing_is_told_and_nothing_is_forgotten() {
        let mut w = Watch::default();
        assert_eq!(round(&mut w, ok(NEW), bad(), bad()), quiet());
        assert_eq!(round(&mut w, bad(), bad(), bad()), quiet());
        let (text, news) = round(&mut w, bad(), bad(), bad());
        assert_eq!(
            (text.contains("cannot be looked at"), news),
            (true, ""),
            "{text}"
        );
        assert_eq!(
            round(&mut w, ok(NEW), bad(), bad()),
            quiet(),
            "the first round after it"
        );
        let mut w = old();
        assert_eq!(round(&mut w, bad(), bad(), bad()), (OLD.into(), ""));
    }

    #[test]
    fn a_branch_that_cannot_be_read_hides_no_outage() {
        let mut w = Watch::default();
        assert_eq!(round(&mut w, bad(), ok("99bdfddb"), bad()), quiet());
        let (text, news) = round(&mut w, bad(), ok("99bdfddb"), bad());
        assert_eq!(news, LOOK);
        assert!(text.starts_with(PAGE), "{text}");
        assert!(text.contains("its newest commit is not known"), "{text}");
        let (text, news) = round(&mut w, bad(), ok("99bdfddb"), Ok(()));
        assert_eq!(news, GOOD, "{text}");
    }

    #[test]
    fn the_newest_commit_comes_from_the_server() {
        let yard = crate::worktrees::tests::Yard::new("staging-watch");
        let head = crate::worktrees::tests::g(&yard.repo.main, &["rev-parse", "HEAD"]);
        assert_eq!(newest(&yard.repo.main, "staging").unwrap(), head);
        assert!(newest(&yard.repo.main, "gone").is_err());
    }
}
