//! One Slipway per data folder in a Windows session, through a named mutex that keeps the old name of the app, so a
//! copy from before the new name counts too. The default data folder has one fixed
//! name; a scratch folder (`TESTDECK_DATA_DIR`, tests, a second copy on another port) gets its own, so it never blocks
//! the real one. The name differs from the one the Toolboks add-on uses: a running Toolboks add-on is reported by the
//! port check, in plain words, not as "already running".
use std::path::Path;
use windows::core::HSTRING;
use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
use windows::Win32::System::Threading::CreateMutexW;

/// True when this process is the only Slipway for `data_dir`. The mutex handle stays open until the process exits.
pub fn acquire(data_dir: &Path) -> bool {
    unsafe {
        match CreateMutexW(None, true, &HSTRING::from(mutex_name(data_dir))) {
            Ok(_handle) => GetLastError() != ERROR_ALREADY_EXISTS,
            // Without a mutex we cannot tell; starting beats refusing to start.
            Err(_) => true,
        }
    }
}

fn mutex_name(data_dir: &Path) -> String {
    if std::env::var_os("TESTDECK_DATA_DIR").is_none() {
        return "Local\\Testdeck-app".into();
    }
    // Backslashes are not allowed in a mutex name after the namespace; a hash keeps the name short.
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    data_dir.to_string_lossy().to_lowercase().hash(&mut h);
    format!("Local\\Testdeck-app-{:016x}", h.finish())
}
