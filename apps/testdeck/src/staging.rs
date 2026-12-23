//! The staging watch: every 5 minutes it asks which commit is deployed and whether the start page opens. It only reads,
//! only on staging, and says something only when it is wrong: one toast then, one when it is good again, and a line in
//! `slipway status` in between. The addresses come from team-setup.env; without `TEAM_VERSION_URL` it is off.
//! `slipway land` waits for the deploy of its own merge itself.
use crate::lanes::setup_value;
use crate::state::AppState;
use crate::worktrees::{git, run, Repo};
use std::path::Path;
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
    repo: Repo,
}

impl Site {
    /// None: the watch is off.
    fn read(text: &str) -> Result<Option<Self>, String> {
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
        let repo = Repo::read(text)?;
        Ok(Some(Self {
            version,
            page,
            repo,
        }))
    }
}

/// Only an https address whose host says staging and not production is ever asked.
fn is_staging(url: &str) -> bool {
    let url = url.to_ascii_lowercase();
    let host = url
        .strip_prefix("https://")
        .and_then(|rest| rest.split(['/', '?', '#', '\\']).next());
    host.is_some_and(|h| h.contains("staging") && !h.contains("prod") && !h.contains('@'))
}

/// The answer of an address, or why there is none. A redirect is an answer and is not followed.
fn ask(url: &str) -> Result<String, String> {
    let mut curl = Command::new("curl");
    curl.args(["-q", "-fsS", "--proto", "=https", "--max-time"])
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
    match git(repo, &["ls-remote", "origin", &name])? {
        (0, out) => out
            .split_whitespace()
            .next()
            .map(str::to_string)
            .ok_or_else(|| format!("no branch {branch}")),
        (code, _) => Err(format!("git ls-remote ended with {code}")),
    }
}

/// What the rounds before said.
#[derive(Default)]
struct Watch {
    version_bad: u32,
    page_bad: u32,
    /// The deployed commit that is not the newest one, and for how many rounds.
    old: Option<(String, u32)>,
}

impl Watch {
    /// One round: the newest commit of the branch, the deployed one and the start page. What is wrong, if anything.
    fn round(
        &mut self,
        newest: &str,
        version: Result<String, String>,
        page: Result<(), String>,
    ) -> Option<String> {
        let mut wrong = Vec::new();
        self.page_bad = if page.is_ok() { 0 } else { self.page_bad + 1 };
        self.version_bad = if version.is_ok() {
            0
        } else {
            self.version_bad + 1
        };
        match version {
            Err(why) if self.version_bad >= BAD_ROUNDS => {
                wrong.push(format!("the version address {why}"))
            }
            Err(_) => {}
            Ok(commit) if newest.starts_with(&commit) => self.old = None,
            Ok(commit) => {
                let rounds = match &self.old {
                    Some((before, n)) if *before == commit => n + 1,
                    _ => 0,
                };
                if rounds >= OLD_ROUNDS {
                    wrong.push(format!(
                        "{commit} has been deployed for {} minutes while the branch is at {}",
                        u64::from(rounds) * EVERY.as_secs() / 60,
                        newest.get(..8).unwrap_or(newest)
                    ));
                }
                self.old = Some((commit, rounds));
            }
        }
        if let (Err(why), true) = (page, self.page_bad >= BAD_ROUNDS) {
            wrong.push(format!("the start page {why}"));
        }
        (!wrong.is_empty()).then(|| wrong.join("; "))
    }
}

/// Asks once. Err: this PC cannot say (no network), so the answer of the last round stays.
fn look(site: &Site, watch: &mut Watch) -> Result<Option<String>, String> {
    // First what is not staging: when that does not answer, the network of this PC is what is wrong.
    let newest = newest(&site.repo.main, &site.repo.base)?;
    let version = ask(&site.version).and_then(|a| deployed(&a));
    let page = site.page.as_deref().map_or(Ok(()), |p| ask(p).map(|_| ()));
    Ok(watch.round(&newest, version, page))
}

/// Keeps the new answer. The toast to show, only when it turned from good to wrong or back.
fn note(s: &AppState, wrong: Option<String>) -> Option<(&'static str, String)> {
    let before = std::mem::replace(&mut s.lock().staging, wrong.clone());
    match (before, wrong) {
        (None, Some(why)) => Some(("Staging needs a look", why)),
        (Some(_), None) => Some(("Staging is good again", String::new())),
        _ => None,
    }
}

/// The thread of the watch; blocks for ever. The settings are read each round.
pub fn watch(s: &AppState) {
    let mut watch = Watch::default();
    loop {
        let text = s.lanes.config_file().map(std::fs::read_to_string);
        let wrong = match text.map(|t| Site::read(&t.unwrap_or_default())) {
            None | Some(Ok(None)) => Ok(None),
            Some(Err(why)) => Ok(Some(why)),
            Some(Ok(Some(site))) => look(&site, &mut watch),
        };
        match wrong {
            Ok(wrong) => {
                if let Some((title, body)) = note(s, wrong) {
                    eprintln!("slipway: {title}: {body}");
                    crate::notify::toast(title, &body);
                }
            }
            Err(e) => eprintln!("slipway: staging was not looked at: {e}"),
        }
        std::thread::sleep(EVERY);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{AppState, Deps};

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
            "--config staging",
            "",
        ] {
            assert!(!is_staging(no), "{no}");
        }
    }

    #[test]
    fn it_is_off_without_an_address_and_says_so_when_one_is_not_staging() {
        let base =
            "TEAM_REPO=\"C:/r\"\nTEAM_SHARED_INSTALL_WORKTREE=\"w\"\nTEAM_INTEGRATION_BRANCH=\"next\"\n";
        assert!(Site::read(base).unwrap().is_none());
        let on = format!("{base}TEAM_VERSION_URL=\"https://staging.example.com/version\"\n");
        let site = Site::read(&on).unwrap().unwrap();
        assert_eq!((site.repo.base.as_str(), site.page), ("next", None));
        let page = format!("{on}TEAM_STAGING_PAGE=\"https://app.example.com/\"\n");
        let why = Site::read(&page).err().unwrap();
        assert!(why.contains("https://app.example.com/"), "{why}");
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

    #[test]
    fn one_bad_answer_is_nothing_and_the_second_in_a_row_is_wrong() {
        let mut w = Watch::default();
        assert_eq!(w.round(NEW, bad(), bad()), None);
        assert_eq!(w.round(NEW, ok("99bdfddb"), Ok(())), None);
        assert_eq!(
            w.round(NEW, bad(), Ok(())),
            None,
            "counted from the start again"
        );
        let why = w.round(NEW, bad(), bad()).unwrap();
        assert_eq!(why, "the version address does not answer (curl 28)");
        let why = w.round(NEW, ok("99bdfddb"), bad()).unwrap();
        assert_eq!(why, "the start page does not answer (curl 28)");
        assert_eq!(w.round(NEW, ok("99bdfddb"), Ok(())), None);
    }

    #[test]
    fn an_old_commit_is_wrong_after_45_minutes_unless_a_deploy_came() {
        let mut w = Watch::default();
        for _ in 0..OLD_ROUNDS {
            assert_eq!(w.round(NEW, ok("aaaaaaaa"), Ok(())), None);
        }
        let mut other = Watch {
            old: w.old.clone(),
            ..Watch::default()
        };
        let why = w.round(NEW, ok("aaaaaaaa"), Ok(())).unwrap();
        assert_eq!(
            why,
            "aaaaaaaa has been deployed for 45 minutes while the branch is at 99bdfddb"
        );
        assert_eq!(w.round(NEW, ok("99bdfddb"), Ok(())), None);
        assert_eq!(w.old, None);
        // Another old commit: deploys go on, only behind the merges.
        assert_eq!(other.round(NEW, ok("bbbbbbbb"), Ok(())), None);
        // An answer that is missing in between does not start the count again.
        assert_eq!(other.round(NEW, bad(), Ok(())), None);
        assert_eq!(other.old, Some(("bbbbbbbb".into(), 0)));
    }

    #[test]
    fn it_tells_once_when_it_goes_wrong_and_once_when_it_is_good_again() {
        let s = AppState::new(Default::default(), None, Deps::fake());
        assert_eq!(note(&s, None), None);
        let told = note(&s, Some("the start page is gone".into())).unwrap();
        assert_eq!(told.1, "the start page is gone");
        assert_eq!(note(&s, Some("something else".into())), None);
        assert_eq!(s.lock().staging.as_deref(), Some("something else"));
        assert_eq!(note(&s, None).unwrap().0, "Staging is good again");
        assert_eq!(note(&s, None), None);
    }

    #[test]
    fn the_newest_commit_comes_from_the_server() {
        let yard = crate::worktrees::tests::Yard::new("staging-watch");
        let head = crate::worktrees::tests::g(&yard.repo.main, &["rev-parse", "HEAD"]);
        assert_eq!(newest(&yard.repo.main, "staging").unwrap(), head);
        assert!(newest(&yard.repo.main, "gone").is_err());
    }
}
