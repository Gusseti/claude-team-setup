//! First start: bring the data of the Testdeck add-on of Toolboks over, once. The old folder is only read: nothing in
//! it is changed or deleted, and nothing the new folder already holds is overwritten.
use std::path::{Path, PathBuf};

/// The marker written when the copy is done, so it happens once and a file the user later deletes stays deleted.
const DONE: &str = "migrated-from-toolboks.txt";

/// The files that carry settings, history, cache and the known-red list. The history's `-shm` file is left out: it is
/// rebuilt when the database opens, and a copy of a running process's one would be wrong.
const FILES: [&str; 6] = [
    "history.db",
    "history.db-wal",
    "cache.db",
    "cache.db-wal",
    "known-red.txt",
    // Last: its presence in the old folder is what makes the data worth copying.
    "config.toml",
];

/// `%LOCALAPPDATA%\Toolboks\addon-data\toolboks.testdeck`, where the add-on kept its data.
pub fn toolboks_folder() -> Option<PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")?;
    Some(
        PathBuf::from(base)
            .join("Toolboks")
            .join("addon-data")
            .join("toolboks.testdeck"),
    )
}

/// What `first_start` did, for one line in the log.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The copy was done before.
    AlreadyDone,
    /// The old folder has no settings file: nothing to bring over.
    NothingToCopy,
    /// These files were copied; these were left alone because the new folder had them.
    Copied {
        copied: Vec<String>,
        kept: Vec<String>,
    },
}

/// Copies the add-on's files from `old` into `new` once. A file the new folder already has is kept as it is.
pub fn first_start(old: &Path, new: &Path) -> std::io::Result<Outcome> {
    if new.join(DONE).exists() {
        return Ok(Outcome::AlreadyDone);
    }
    if !old.join("config.toml").is_file() {
        return Ok(Outcome::NothingToCopy);
    }
    std::fs::create_dir_all(new)?;
    let (mut copied, mut kept) = (Vec::new(), Vec::new());
    for name in FILES {
        let from = old.join(name);
        if !from.is_file() {
            continue;
        }
        let to = new.join(name);
        if to.exists() {
            kept.push(name.to_string());
            continue;
        }
        // A temp name and a rename: a stop half-way never leaves a broken database under the real name.
        let part = new.join(format!("{name}.copying"));
        std::fs::copy(&from, &part)?;
        std::fs::rename(&part, &to)?;
        copied.push(name.to_string());
    }
    std::fs::write(
        new.join(DONE),
        format!(
            "Copied from {} once. The old folder was not changed.\n",
            old.display()
        ),
    )?;
    Ok(Outcome::Copied { copied, kept })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("testdeck-migrate-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn old_folder(root: &Path) -> PathBuf {
        let old = root.join("old");
        std::fs::create_dir_all(&old).unwrap();
        for (name, body) in [
            ("config.toml", "port = 47123\nram_per_worker_gb = 0.75\n"),
            ("history.db", "history"),
            ("history.db-wal", "wal"),
            ("history.db-shm", "shm"),
            ("cache.db", "cache"),
            ("known-red.txt", "a/b\n"),
        ] {
            std::fs::write(old.join(name), body).unwrap();
        }
        old
    }

    fn snapshot(dir: &Path) -> Vec<(String, Vec<u8>)> {
        let mut v: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| {
                let e = e.unwrap();
                (
                    e.file_name().to_string_lossy().into_owned(),
                    std::fs::read(e.path()).unwrap(),
                )
            })
            .collect();
        v.sort();
        v
    }

    #[test]
    fn the_first_start_copies_once_and_never_touches_the_old_folder() {
        let root = scratch("once");
        let old = old_folder(&root);
        let before = snapshot(&old);
        let new = root.join("new");
        let Outcome::Copied { copied, kept } = first_start(&old, &new).unwrap() else {
            panic!("nothing was copied")
        };
        assert!(kept.is_empty());
        for name in [
            "config.toml",
            "history.db",
            "history.db-wal",
            "cache.db",
            "known-red.txt",
        ] {
            assert!(copied.contains(&name.to_string()), "{name}");
            assert_eq!(
                std::fs::read(new.join(name)).unwrap(),
                std::fs::read(old.join(name)).unwrap()
            );
        }
        assert!(
            !new.join("history.db-shm").exists(),
            "the shm file is rebuilt, not copied"
        );
        assert_eq!(
            snapshot(&old),
            before,
            "the old folder is exactly as it was"
        );
        // A second start does nothing, also after the user deleted a copied file.
        std::fs::remove_file(new.join("known-red.txt")).unwrap();
        assert_eq!(first_start(&old, &new).unwrap(), Outcome::AlreadyDone);
        assert!(!new.join("known-red.txt").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn data_the_new_app_already_has_is_never_overwritten() {
        let root = scratch("keep");
        let old = old_folder(&root);
        let new = root.join("new");
        std::fs::create_dir_all(&new).unwrap();
        std::fs::write(new.join("config.toml"), "port = 4711\n").unwrap();
        std::fs::write(new.join("history.db"), "mine").unwrap();
        let Outcome::Copied { copied, kept } = first_start(&old, &new).unwrap() else {
            panic!("nothing was copied")
        };
        assert_eq!(kept, ["history.db", "config.toml"]);
        assert!(copied.contains(&"known-red.txt".to_string()));
        assert_eq!(
            std::fs::read_to_string(new.join("config.toml")).unwrap(),
            "port = 4711\n"
        );
        assert_eq!(
            std::fs::read_to_string(new.join("history.db")).unwrap(),
            "mine"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn no_old_settings_means_nothing_to_copy() {
        let root = scratch("none");
        let new = root.join("new");
        assert_eq!(
            first_start(&root.join("missing"), &new).unwrap(),
            Outcome::NothingToCopy
        );
        assert!(!new.exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
