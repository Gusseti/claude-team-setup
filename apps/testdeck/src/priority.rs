//! The priority file of the one who hands out the work: `priorities.txt` in Slipway's data folder, read at every
//! admission. One line per rule, `<name> = <number>`; the first line that fits decides, a higher number goes first, and
//! a job no line fits has 0. The name is that of a batch, a checkout or a folder, or a thread id. No client names a
//! number (owner 2026-12-23): only the quick checks of a landing go in front by themselves.
use crate::scheduler::Request;
use std::path::Path;

pub const FILE: &str = "priorities.txt";
/// The quick checks of a landing (`Request::first`) have at least this: they take minutes, and a red one saves the rest.
pub const FIRST: i32 = 9;

/// The rules of the file, names in lower case. No file and a line that is no rule count as nothing.
pub fn read(path: &Path) -> Vec<(String, i32)> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    text.trim_start_matches('\u{feff}')
        .lines()
        .filter(|line| !line.trim_start().starts_with('#'))
        .filter_map(|line| {
            let (name, number) = line.rsplit_once('=')?;
            let name = name.trim().to_lowercase().replace('\\', "/");
            Some((name, number.trim().parse().ok()?)).filter(|(name, _)| !name.is_empty())
        })
        .collect()
}

/// The priority of a request by the first rule that fits.
pub fn of(rules: &[(String, i32)], req: &Request) -> i32 {
    let ruled = by_rule(rules, req);
    if req.first {
        return ruled.max(FIRST);
    }
    ruled
}

fn by_rule(rules: &[(String, i32)], req: &Request) -> i32 {
    if rules.is_empty() {
        return 0;
    }
    let who = crate::naming::who(req).to_lowercase();
    let texts = [req.team(), &req.requester, &req.cwd].map(|t| t.to_lowercase().replace('\\', "/"));
    let fits = |name: &str| who == name || texts.iter().any(|t| names(t, name));
    rules.iter().find(|r| fits(&r.0)).map_or(0, |r| r.1)
}

/// Whether `name` stands in `text` as a whole word: `b10` is not in `b1096-link`, `b1096` is.
fn names(text: &str, name: &str) -> bool {
    text.match_indices(name).any(|(i, _)| {
        let edge = |c: Option<char>| c.is_none_or(|c| !c.is_alphanumeric());
        edge(text[..i].chars().next_back()) && edge(text[i + name.len()..].chars().next())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(requester: &str, cwd: &str, team: &str) -> Request {
        serde_json::from_value(serde_json::json!({
            "kind": "jest", "cwd": cwd, "command": "jt.sh a", "requester": requester, "team": team, "priority": 0
        }))
        .unwrap()
    }

    #[test]
    fn the_first_rule_that_fits_gives_the_priority() {
        let dir = crate::mirror::scratch_dir("priority");
        let dir = Path::new(&dir);
        std::fs::create_dir_all(dir).unwrap();
        let file = dir.join(FILE);
        assert!(read(&file).is_empty(), "no file");
        let text = "\u{feff}# fix batches first\r\nB1096 = 5\r\nhunt=-1\r\nthread:9 = 7\r\nnonsense\r\nx = y\r\n = 4\r\n";
        std::fs::write(&file, text).unwrap();
        let rules = read(&file);
        assert_eq!(rules.len(), 3, "{rules:?}");
        for (requester, cwd, team, want) in [
            ("b1096-link", "", "", 5),
            ("wB1096", "", "", 5),
            ("b10961", "", "", 0),
            ("repo", r"D:\repo\hunt\b1084", "", -1),
            ("repo", r"D:\repo\hunter", "", 0),
            ("repo", "", "mcp:thread:9", 7),
            ("repo", "", "", 0),
        ] {
            assert_eq!(
                of(&rules, &req(requester, cwd, team)),
                want,
                "{requester} {cwd} {team}"
            );
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
