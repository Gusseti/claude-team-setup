//! Start with Windows: the value `Testdeck` (the old name of Slipway; a second name would start two copies) under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, set to the
//! quoted path of this exe plus `--hidden` (the window stays in the tray). Off by default; only the Settings page and
//! the tray menu change it.
use std::os::windows::ffi::OsStrExt;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows::Win32::System::Registry::{
    RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ,
};

fn run_key() -> PCWSTR {
    w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run")
}

fn name() -> PCWSTR {
    // The tests use a value of their own: they never touch the real one.
    #[cfg(test)]
    return w!("Testdeck-test");
    #[cfg(not(test))]
    w!("Testdeck")
}

/// Turns autostart on (pointing at the running exe) or off.
pub fn set(enabled: bool) -> anyhow::Result<()> {
    unsafe {
        if enabled {
            let exe = std::env::current_exe()?;
            let quote = "\"".encode_utf16();
            let value: Vec<u16> = quote
                .clone()
                .chain(exe.as_os_str().encode_wide())
                .chain(quote)
                .chain(" --hidden".encode_utf16())
                .chain([0])
                .collect();
            let bytes = (value.len() * 2) as u32;
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                run_key(),
                name(),
                REG_SZ.0,
                Some(value.as_ptr().cast()),
                bytes,
            )
            .ok()
            .map_err(|e| anyhow::anyhow!("{e}"))?;
        } else {
            let r = RegDeleteKeyValueW(HKEY_CURRENT_USER, run_key(), name());
            if r != ERROR_FILE_NOT_FOUND {
                r.ok().map_err(|e| anyhow::anyhow!("{e}"))?;
            }
        }
    }
    Ok(())
}

pub fn is_enabled() -> bool {
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            run_key(),
            name(),
            RRF_RT_REG_SZ,
            None,
            None,
            None,
        ) == ERROR_SUCCESS
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn it_is_off_until_turned_on_and_turns_off_again() {
        super::set(false).unwrap();
        assert!(
            !super::is_enabled(),
            "off by default: nothing writes the value at start"
        );
        super::set(true).unwrap();
        assert!(super::is_enabled());
        super::set(false).unwrap();
        assert!(!super::is_enabled());
        // Turning off twice is not an error.
        super::set(false).unwrap();
    }
}
