//! Who holds the broker port, in plain words. Two queues on one PC would each hand out the whole machine, so the
//! second one never starts: it says what holds the port and what to turn off.
use std::net::{Ipv4Addr, TcpListener};

/// What listens on the port.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Owner {
    /// The Testdeck add-on that runs inside Toolboks.
    Toolboks,
    /// Another copy of this app (the exe file is named `testdeck.exe`, and it is not inside Toolboks).
    OtherTestdeck(String),
    /// Some other program, by its exe name.
    Program(String),
    /// A program whose name could not be read (another user's, or one that ended meanwhile).
    Unknown,
}

/// Which kind of holder the exe path of the listening process points to.
pub fn classify(image: Option<&str>) -> Owner {
    let Some(image) = image else {
        return Owner::Unknown;
    };
    let lower = image.to_lowercase().replace('/', "\\");
    let name = lower.rsplit('\\').next().unwrap_or(&lower).to_string();
    if lower.contains("\\toolboks\\") || name.starts_with("toolboks") {
        Owner::Toolboks
    } else if name == "testdeck.exe" {
        Owner::OtherTestdeck(image.to_string())
    } else {
        Owner::Program(name)
    }
}

/// The text the window shows when the port is taken.
pub fn message(port: u16, owner: &Owner) -> String {
    let tail = "Testdeck did not start a second queue and changed nothing.";
    match owner {
        Owner::Toolboks => format!(
            "Port {port} is used by the Testdeck add-on inside Toolboks. Only one queue can run on a PC. In Toolboks, \
             open the Add-ons page and turn the Testdeck add-on off (or remove it), then press Try again. {tail}"
        ),
        Owner::OtherTestdeck(path) => format!(
            "Port {port} is used by another copy of Testdeck ({path}). Look for its icon in the tray area of the \
             taskbar, right-click it and choose Quit, then press Try again. {tail}"
        ),
        Owner::Program(name) => format!(
            "Port {port} is used by {name}. Close that program, or give Testdeck another port in Settings and in the \
             TESTDECK_PORT variable of the scripts, then press Try again. {tail}"
        ),
        Owner::Unknown => format!(
            "Port {port} is used by a program Testdeck cannot name. It may be the Testdeck add-on of Toolboks, \
             another copy of Testdeck, or something else. Turn the Toolboks add-on off, quit other copies from the \
             tray, then press Try again. {tail}"
        ),
    }
}

/// None when `port` is free; else the plain-words reason. Port 0 (any free port) is always free.
pub fn check(port: u16) -> Option<String> {
    if port == 0 {
        return None;
    }
    match TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
        Ok(_probe) => None,
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse || e.raw_os_error() == Some(10013) => {
            let owner = classify(crate::winproc::listener_image(port).as_deref());
            Some(message(port, &owner))
        }
        // Any other failure is left to the real bind, which reports it.
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_holder_is_told_apart_by_its_exe() {
        let at = |p: &str| classify(Some(p));
        assert_eq!(
            at(r"C:\Users\a\AppData\Local\Toolboks\addons\testdeck\testdeck.exe"),
            Owner::Toolboks
        );
        assert_eq!(
            at(r"C:\Program Files\Toolboks\toolboks.exe"),
            Owner::Toolboks
        );
        assert!(matches!(
            at(r"C:\Users\a\AppData\Local\Testdeck\testdeck.exe"),
            Owner::OtherTestdeck(_)
        ));
        assert_eq!(at(r"C:\x\node.exe"), Owner::Program("node.exe".into()));
        assert_eq!(classify(None), Owner::Unknown);
    }

    #[test]
    fn every_message_says_what_to_turn_off_and_that_nothing_started() {
        for owner in [
            Owner::Toolboks,
            Owner::OtherTestdeck("x".into()),
            Owner::Program("node.exe".into()),
            Owner::Unknown,
        ] {
            let m = message(47123, &owner);
            assert!(m.contains("47123") && m.contains("Try again"), "{m}");
            assert!(m.contains("did not start a second queue"), "{m}");
        }
        let m = message(47123, &Owner::Toolboks);
        assert!(
            m.contains("Toolboks") && m.contains("turn the Testdeck add-on off"),
            "{m}"
        );
    }
}
