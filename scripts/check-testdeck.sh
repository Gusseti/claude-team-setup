#!/usr/bin/env bash
# check-testdeck.sh: the fast check of the Testdeck app's installer (owner 2026-12-18). It never builds the app: it runs a copy of
# install.sh and apps/testdeck/Cargo.toml in a temporary folder with a fake `cargo`, so the real apps/testdeck/target is never
# written. The Rust code has its own checks, in apps/testdeck: cargo fmt --check, cargo clippy, cargo test.
# Cases: --testdeck without --apply writes nothing; without Rust it says what to install and changes nothing; --apply builds once,
# installs the exe and makes the Start menu shortcut; a second --apply replaces the exe; a normal install run never builds the app
# and prints one line about it. Prints one line per failure and exit 1, else one summary line.
set -u
R="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
total=0; failed=0
ok() { total=$((total+1)); if [ "$2" != 0 ]; then failed=$((failed+1)); echo "FAIL: $1"; fi; }
case "$(uname -s 2>/dev/null)" in MINGW*|MSYS*|CYGWIN*) ;; *) echo "check-testdeck: SKIPPED (the installer of the Testdeck app is for Windows)"; exit 0 ;; esac
td="$T/repo"; mkdir -p "$td/apps/testdeck" "$T/fake" "$T/nohome"
cp "$R/install.sh" "$td/"; cp "$R/apps/testdeck/Cargo.toml" "$td/apps/testdeck/"
printf '#!/usr/bin/env bash\necho ran >> "%s/ran"\nmkdir -p target/release && echo exe > target/release/testdeck.exe\n' "$T/fake" > "$T/fake/cargo"; chmod +x "$T/fake/cargo"
tdi() { TESTDECK_INSTALL_DIR="$T/inst" TESTDECK_SHORTCUT_DIR="$T/lnk" CLAUDE_HOME="$T/claude" PATH="$T/fake:$PATH" bash "$td/install.sh" "$@" 2>&1; }

out="$(tdi --testdeck)"; rc=$?
[ $rc = 0 ] && echo "$out" | grep -q 'DRY RUN' && echo "$out" | grep -q 'testdeck.exe' && [ ! -e "$T/inst" ] && [ ! -e "$T/lnk" ] && [ ! -e "$T/fake/ran" ] && [ ! -e "$td/apps/testdeck/target" ]; ok "--testdeck without --apply prints the plan and builds and writes nothing" $?
out="$(TESTDECK_INSTALL_DIR="$T/inst" TESTDECK_SHORTCUT_DIR="$T/lnk" HOME="$T/nohome" PATH="/usr/bin:/bin" bash "$td/install.sh" --testdeck --apply 2>&1)"; rc=$?
[ $rc = 1 ] && echo "$out" | grep -q 'Rust is not installed' && echo "$out" | grep -q 'rustup.rs' && echo "$out" | grep -q 'Nothing was changed' && [ ! -e "$T/inst" ] && [ ! -e "$T/lnk" ]; ok "--testdeck --apply without Rust says what to install and changes nothing" $?
out="$(tdi --testdeck --apply)"; rc=$?
[ $rc = 0 ] && [ "$(cat "$T/inst/testdeck.exe" 2>/dev/null)" = exe ] && [ "$(wc -l < "$T/fake/ran" | tr -d ' ')" = 1 ] && { ! command -v powershell.exe >/dev/null 2>&1 || [ -f "$T/lnk/Testdeck.lnk" ]; } && [ ! -e "$T/claude" ]; ok "--testdeck --apply builds once, installs the exe, makes the Start menu shortcut and leaves CLAUDE_HOME alone" $?
tdi --testdeck --apply >/dev/null; [ $? = 0 ] && [ -z "$(ls "$T/inst" | grep -v '^testdeck.exe$')" ]; ok "--testdeck --apply again replaces the exe and leaves no temp file" $?
rm -f "$T/fake/ran"; out="$(tdi)"
[ ! -e "$T/fake/ran" ] && [ "$(echo "$out" | grep -c '^testdeck:')" = 1 ] && echo "$out" | grep -q 'bash install.sh --testdeck'; ok "a normal install run never builds Testdeck and prints one line about it" $?
# the app folder is complete: its licence, the lock file the installer builds with, and no Toolboks crate
[ -f "$R/apps/testdeck/LICENSE" ] && [ -f "$R/apps/testdeck/Cargo.lock" ] && ! grep -qi 'toolboks' "$R/apps/testdeck/Cargo.toml" "$R/apps/testdeck/Cargo.lock"; ok "apps/testdeck has its LICENSE and Cargo.lock and needs no Toolboks crate" $?
# the exe is never part of the installed rule files
grep -q 'apps/testdeck/target' "$R/apps/testdeck/.gitignore" 2>/dev/null || grep -q '^/target' "$R/apps/testdeck/.gitignore"; ok "the build folder of the app is ignored by git" $?
if [ "$failed" -gt 0 ]; then echo "check-testdeck: FAIL ($failed of $total)"; exit 1; fi
echo "check-testdeck: PASS ($total checks)"
