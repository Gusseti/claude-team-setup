//! What every removal shares, whether a rule or a click asked for it: what the live programs use, the walk that never
//! follows a link, the rename that proves nobody holds a folder, and the log with one line per removed thing.
use crate::state::AppState;
use std::collections::HashSet;
use std::ffi::OsString;
use std::fs::Metadata;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// The end of the name of a folder that is being deleted. Only Slipway gives it, after every check has passed; what a
/// crash or a program that opened a file in it leaves is deleted at the next cleanup.
pub const REMOVED: &str = ".testdeck-removed";
/// The log starts again at this size; the one before is kept as `removed.old.log`.
const LOG_MAX: u64 = 2 << 20;

/// Lowercase, backslash form for comparing paths (Windows paths ignore case).
pub fn norm(p: &Path) -> PathBuf {
    PathBuf::from(lower(&p.to_string_lossy()))
}

fn lower(s: &str) -> String {
    s.to_lowercase().replace('/', "\\")
}

/// `p` is `root` or lies below it.
pub fn under(p: &Path, root: &Path) -> bool {
    norm(p).starts_with(norm(root))
}

/// The temp folder that `TMP`, else `TEMP`, names: a full path, and no drive as a whole. Without one, nothing in a temp
/// folder is removed; `std::env::temp_dir` would answer with the user's or the Windows folder.
pub fn temp_folder(tmp: Option<OsString>, temp: Option<OsString>) -> Option<PathBuf> {
    tmp.into_iter()
        .chain(temp)
        .map(PathBuf::from)
        .find(|p| p.is_absolute() && p.parent().is_some())
}

/// What is said when there is none.
pub const NO_TEMP: &str = "TMP and TEMP name no full path, so nothing in a temp folder is removed.";

/// `temp_folder` of this process.
pub fn own_temp_folder() -> Option<PathBuf> {
    temp_folder(std::env::var_os("TMP"), std::env::var_os("TEMP"))
}

/// A junction, a symlink or a mount point.
pub fn is_link(md: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if md.file_attributes() & 0x400 != 0 {
            return true; // FILE_ATTRIBUTE_REPARSE_POINT
        }
    }
    md.file_type().is_symlink()
}

pub fn unix(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// What the programs of this PC and the jobs of the queue name: working folders, program files and command lines.
#[derive(Clone, Debug, Default)]
pub struct Live {
    texts: HashSet<String>,
}

impl Live {
    /// Every process but this one. A full snapshot: call it off the UI thread.
    pub fn processes() -> Self {
        let mut sys = System::new();
        let kind = ProcessRefreshKind::nothing()
            .with_cmd(UpdateKind::Always)
            .with_cwd(UpdateKind::Always)
            .with_exe(UpdateKind::Always);
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
        let mut live = Self::default();
        let me = std::process::id();
        for (_, p) in sys.processes().iter().filter(|(pid, _)| pid.as_u32() != me) {
            for part in p.cmd() {
                live.add(&part.to_string_lossy());
            }
            for path in p.cwd().into_iter().chain(p.exe()) {
                live.add(&path.to_string_lossy());
            }
        }
        live
    }

    /// The processes, and the running and waiting jobs.
    pub fn now(s: &AppState) -> Self {
        let mut live = Self::processes();
        live.add_jobs(s);
        live
    }

    pub fn add_jobs(&mut self, s: &AppState) {
        let c = s.lock();
        let running = c.sched.running.iter().map(|r| &r.req);
        for r in running.chain(c.sched.queue.iter().map(|q| &q.req)) {
            self.add(&r.cwd);
            self.add(&r.command);
        }
    }

    pub fn add(&mut self, text: &str) {
        if !text.is_empty() {
            self.texts.insert(lower(text));
        }
    }

    /// A program or job names `path` or something below it, as a Windows path or as Git Bash writes it.
    pub fn uses(&self, path: &Path) -> bool {
        let path = lower(&path.to_string_lossy());
        let path = path.trim_end_matches('\\');
        // "c:\x" is "/c/x" in Git Bash.
        let bash = match path.split_once(":\\") {
            Some((drive, rest)) if drive.len() == 1 => format!("\\{drive}\\{rest}"),
            _ => path.to_string(),
        };
        self.texts.iter().any(|t| names(t, path) || names(t, &bash))
    }

    /// A program or job says `word` somewhere: the id of a session.
    pub fn mentions(&self, word: &str) -> bool {
        let word = lower(word);
        !word.is_empty() && self.texts.iter().any(|t| t.contains(&word))
    }
}

/// The last look at the programs, so a long list of removals does not read every process for each one.
#[derive(Default)]
pub struct Look(Option<(Instant, Live)>);

impl Look {
    /// At most 5 seconds old. A program that starts later is caught by the rename.
    pub fn programs(&mut self) -> Live {
        let fresh = |l: &(Instant, Live)| l.0.elapsed() < Duration::from_secs(5);
        if !self.0.as_ref().is_some_and(fresh) {
            self.0 = Some((Instant::now(), Live::processes()));
        }
        self.0.as_ref().map(|l| l.1.clone()).unwrap_or_default()
    }
}

/// What the automatic removal did, for the window.
#[derive(Clone, Debug, Default)]
pub struct Removals {
    /// Local minutes of the last run, and how many things and bytes it removed.
    pub last: Option<(u32, usize, u64)>,
    /// Why no worktree is removed until Slipway starts again: the shared install lost something.
    pub stopped: Option<String>,
}

/// `text` holds `path` as a whole: `...\w1` is not named by `...\w10`.
fn names(text: &str, path: &str) -> bool {
    text.match_indices(path).any(|(i, _)| {
        let next = text[i + path.len()..].chars().next();
        next.is_none_or(|c| !(c.is_alphanumeric() || matches!(c, '-' | '_' | '.')))
    })
}

/// What lies in a folder. Links are listed and not entered.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Survey {
    pub size: u64,
    pub files: u64,
    /// The newest write of a file or folder.
    pub last: Option<SystemTime>,
    pub links: Vec<PathBuf>,
    /// Folders below the first one that are git repositories or worktrees of their own.
    pub repos: Vec<PathBuf>,
}

impl Survey {
    pub fn newest(&self) -> u64 {
        self.last.map_or(0, unix)
    }
}

/// Reads the whole tree. A folder that cannot be read is an error: nobody knows what is in it.
pub fn survey(root: &Path) -> std::io::Result<Survey> {
    let first = std::fs::symlink_metadata(root)?;
    let mut s = Survey {
        last: first.modified().ok(),
        ..Survey::default()
    };
    if is_link(&first) {
        s.links.push(root.to_path_buf());
        return Ok(s);
    }
    if first.is_file() {
        (s.size, s.files) = (first.len(), 1);
        return Ok(s);
    }
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for e in std::fs::read_dir(&dir)? {
            let e = e?;
            let md = e.metadata()?;
            if e.file_name() == ".git" && dir != root {
                s.repos.push(dir.clone());
            }
            if is_link(&md) {
                s.links.push(e.path());
                continue;
            }
            s.last = s.last.max(md.modified().ok());
            if md.is_dir() {
                stack.push(e.path());
            } else {
                s.size += md.len();
                s.files += 1;
            }
        }
    }
    s.links.sort();
    Ok(s)
}

/// Moves a folder. It fails, and changes nothing, when a program works in the folder or has a file in it open, or when
/// `to` exists. `std::fs::rename` may use rules that move an open folder, so Windows is asked directly.
pub fn rename(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::HSTRING;
        use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS};
        let wide = |p: &Path| HSTRING::from_wide(&p.as_os_str().encode_wide().collect::<Vec<_>>());
        let (from, to) = (wide(from), wide(to));
        // SAFETY: both strings live until the call returns.
        unsafe { MoveFileExW(&from, &to, MOVE_FILE_FLAGS(0)) }
            .map_err(|e| std::io::Error::from_raw_os_error(e.code().0 & 0xffff))
    }
    #[cfg(not(windows))]
    {
        std::fs::rename(from, to)
    }
}

/// Removes the link itself, never what it points to.
pub fn unlink(link: &Path) -> std::io::Result<()> {
    if !is_link(&std::fs::symlink_metadata(link)?) {
        return Err(std::io::Error::other("not a link"));
    }
    std::fs::remove_dir(link).or_else(|_| std::fs::remove_file(link))
}

/// `<name>.testdeck-removed` beside `path`.
pub fn removed_name(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(REMOVED);
    path.with_file_name(name)
}

/// Deletes a file, a link or a folder. A folder is renamed first, so a program that works in it keeps it whole.
pub fn remove(path: &Path) -> std::io::Result<()> {
    let md = std::fs::symlink_metadata(path)?;
    if is_link(&md) {
        return unlink(path);
    }
    if !md.is_dir() {
        // Refused while somebody has the file open: what a program writes after the delete would be lost.
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let mut alone = std::fs::OpenOptions::new();
            alone.read(true).share_mode(0).open(path)?;
        }
        return std::fs::remove_file(path);
    }
    if path.to_string_lossy().ends_with(REMOVED) {
        return std::fs::remove_dir_all(path);
    }
    let gone = removed_name(path);
    if gone.exists() {
        std::fs::remove_dir_all(&gone)?;
    }
    rename(path, &gone)?;
    // `remove_dir_all` removes a link inside the folder and does not enter it.
    std::fs::remove_dir_all(&gone)
}

/// Writes the log line of a removed thing beside config.toml. A Slipway without a config file (tests) has no log.
pub fn log(s: &AppState, path: &Path, bytes: u64, why: &str) {
    let Some(file) = log_file(s) else { return };
    let line = format!("{}\n", line(path, bytes, why));
    if std::fs::metadata(&file).is_ok_and(|m| m.len() > LOG_MAX) {
        let _ = std::fs::rename(&file, file.with_file_name("removed.old.log"));
    }
    let written = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&file)
        .and_then(|mut f| f.write_all(line.as_bytes()));
    if let Err(e) = written {
        eprintln!("testdeck: cannot write {}: {e}: {line}", file.display());
    }
}

pub fn log_file(s: &AppState) -> Option<PathBuf> {
    let config = s.lock().config_path.clone()?;
    Some(config.with_file_name("removed.log"))
}

fn line(path: &Path, bytes: u64, why: &str) -> String {
    let mb = bytes as f64 / f64::from(1 << 20);
    format!(
        "{}\t{}\t{mb:.1} MB\t{}",
        crate::winproc::local_time(),
        path.display(),
        why.replace(['\n', '\r', '\t'], " ")
    )
}

/// SHA-1 in hex: the names of the jest caches of `jt.sh` are made with it.
pub fn sha1(text: &str) -> String {
    use windows::Win32::Security::Cryptography::{BCryptHash, BCRYPT_SHA1_ALG_HANDLE};
    let mut out = [0u8; 20];
    // SAFETY: the pseudo handle needs no opening, and both slices live until the call returns.
    let status = unsafe { BCryptHash(BCRYPT_SHA1_ALG_HANDLE, None, text.as_bytes(), &mut out) };
    assert!(status.is_ok(), "SHA-1 is part of Windows: {status:?}");
    out.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::BufRead;

    pub(crate) fn scratch(tag: &str) -> (PathBuf, crate::mirror::Scratch) {
        let d = std::env::temp_dir().join(format!("testdeck-rm-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        // The long, real spelling: %TEMP% may hold a short 8.3 name, and git answers with the long one.
        let d = std::fs::canonicalize(&d).unwrap();
        let d = PathBuf::from(d.to_string_lossy().trim_start_matches(r"\\?\"));
        (d.clone(), crate::mirror::Scratch(d))
    }

    pub(crate) fn file(p: &Path, text: &str) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    pub(crate) fn junction(link: &Path, target: &Path) {
        std::fs::create_dir_all(link.parent().unwrap()).unwrap();
        // mklink reads a / as the start of a switch.
        let slashes = |p: &Path| p.to_string_lossy().replace('/', "\\");
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(slashes(link))
            .arg(slashes(target))
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
    }

    /// Sets the times of everything in `root` (links left out) to `secs` ago.
    pub(crate) fn age(root: &Path, secs: u64) {
        use std::os::windows::fs::OpenOptionsExt;
        let when = SystemTime::now() - std::time::Duration::from_secs(secs);
        let mut all = vec![root.to_path_buf()];
        let mut i = 0;
        while i < all.len() {
            if all[i].is_dir() {
                for e in std::fs::read_dir(&all[i]).unwrap().flatten() {
                    if !is_link(&e.metadata().unwrap()) {
                        all.push(e.path());
                    }
                }
            }
            i += 1;
        }
        for p in all.iter().rev() {
            // Windows opens a folder only with the backup flag.
            let mut open = std::fs::File::options();
            open.write(true).custom_flags(0x0200_0000);
            open.open(p).unwrap().set_modified(when).unwrap();
        }
    }

    /// A program whose working folder is `dir`, ended when dropped.
    pub(crate) struct Sleeper {
        child: std::process::Child,
        /// Kept open: ping ends when nobody can read it.
        _out: std::io::BufReader<std::process::ChildStdout>,
    }
    impl Sleeper {
        pub(crate) fn within(dir: &Path) -> Self {
            let mut child = std::process::Command::new("ping")
                .args(["-n", "60", "127.0.0.1"])
                .current_dir(dir)
                .stdout(std::process::Stdio::piped())
                .spawn()
                .unwrap();
            // It holds its folder only once it runs: wait for its first words.
            let mut out = std::io::BufReader::new(child.stdout.take().unwrap());
            while out.fill_buf().unwrap().is_empty() {}
            Self { child, _out: out }
        }
    }
    impl Drop for Sleeper {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    #[test]
    fn a_folder_somebody_works_in_or_reads_is_not_moved_or_deleted() {
        let (t, _guard) = scratch("held");
        let dir = t.join("held");
        file(&dir.join("sub").join("a.txt"), "x");
        let whole = || dir.join("sub").join("a.txt").exists() && !removed_name(&dir).exists();
        {
            let _program = Sleeper::within(&dir.join("sub"));
            assert!(remove(&dir).is_err(), "a program works in it");
            assert!(whole());
        }
        {
            let _open = std::fs::File::open(dir.join("sub").join("a.txt")).unwrap();
            assert!(remove(&dir).is_err(), "a file in it is open");
            assert!(whole());
        }
        remove(&dir).unwrap();
        assert!(!dir.exists() && !removed_name(&dir).exists());

        let single = t.join("task.output");
        file(&single, "x");
        {
            let _open = std::fs::File::open(&single).unwrap();
            assert!(remove(&single).is_err(), "somebody has it open");
            assert!(single.exists());
        }
        remove(&single).unwrap();
        assert!(!single.exists());
    }

    #[test]
    fn a_link_goes_without_what_it_points_to() {
        let (t, _guard) = scratch("link");
        let shared = t.join("shared");
        file(&shared.join("precious.txt"), "x");
        let dir = t.join("dir");
        file(&dir.join("a.txt"), "x");
        junction(&dir.join("inner"), &shared);
        junction(&t.join("outer"), &shared);
        assert_eq!(survey(&dir).unwrap().links, [dir.join("inner")]);
        remove(&dir).unwrap();
        remove(&t.join("outer")).unwrap();
        assert!(unlink(&shared).is_err(), "a real folder is not a link");
        assert!(!dir.exists() && !t.join("outer").exists());
        assert!(shared.join("precious.txt").exists());
    }

    #[test]
    fn a_program_names_a_folder_only_as_a_whole() {
        let mut live = Live::default();
        live.add(r"node D:/Work/.claude/worktrees/w1/tests/jest.js");
        live.add("/c/Users/x/w2");
        assert!(live.uses(Path::new(r"d:\work\.claude\worktrees\W1")));
        assert!(live.uses(Path::new(r"C:\users\X\w2")));
        assert!(!live.uses(Path::new(r"D:\Work\.claude\worktrees\w")));
        live.add(r"cd D:\Work\w10 && D:\Work\w1-old D:\Work\w1.bak");
        assert!(!live.uses(Path::new(r"D:\Work\w1")));
        let (t, _guard) = scratch("live");
        assert!(!Live::processes().uses(&t));
        let _program = Sleeper::within(&t);
        assert!(Live::processes().uses(&t), "its working folder");
    }

    #[test]
    fn the_log_line_and_the_hash() {
        let l = line(Path::new(r"D:\x"), 3 << 19, "merged,\nand quiet");
        let parts: Vec<&str> = l.split('\t').collect();
        assert_eq!(parts[1..], [r"D:\x", "1.5 MB", "merged, and quiet"]);
        assert_eq!(parts[0].len(), "2026-12-23 14:05:09".len(), "{l}");
        // printf '%s' abc | sha1sum
        assert_eq!(sha1("abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
    }
}
