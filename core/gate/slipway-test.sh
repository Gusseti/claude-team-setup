#!/usr/bin/env bash
# slipway test [<files>] [<options of jt.sh>]: runs test files; without files, those this worktree adds or changes
#
# Works from any folder of a worktree. A path may start at the current folder, the top of the worktree or the folder with the jest
# config; a folder means the test files in it. Which files need the real database it asks the project (TEAM_RELATED_TESTS_CMD, also
# used by check-receipt.sh); --rdb forces it. Files of both kinds make two runs.
# Every other option goes to jt.sh as it is (-t '<name>', --full). A list of the caller (--files-from <file>, its paths
# from the jest folder) also stays as it is: --rdb is then yours to give.
# Output and exit code are those of jt.sh; of two runs, the first that is not 0. 2: wrong use, nothing ran.
#
# A project without a jest config goes to runner.mjs: the command it names as TEAM_TEST_CMD in .claude/team-setup.env (its
# exit code says passed or not; `slipway why` shows the end of its log), else `cargo test` where there is a Cargo.toml, else `vitest run` where a package.json names
# vitest.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
stop() { echo "slipway: $*" >&2; exit 2; }
native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
unix() { case "$1" in [A-Za-z]:[\\/]*) cygpath -u "$1" ;; *) printf '%s' "${1//\\//}" ;; esac; }
abs() { (cd "$1" 2>/dev/null && { pwd -W 2>/dev/null || pwd; }); }   # one spelling of a folder, so that two can be compared
only_tests() { grep -E '\.(test|spec)\.[cm]?[jt]sx?$'; }
named=(); opts=(); rdb=""; full=(); list=""; asked=("$@")
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) sed -n '2,/^set /{/^#/s/^# \{0,1\}//p}' "${BASH_SOURCE[0]}"; exit 0 ;;
    --rdb) rdb=1 ;;
    --full) full=(--full) ;;
    --files-from) list="${2:-}"; [ -n "$list" ] || stop "--files-from takes a file"; shift ;;
    --files-from=*) list="${1#*=}" ;;
    # Takes several words, but never a test file.
    --selectProjects|--projects) opts+=("$1"); while [ $# -gt 1 ] && [[ $2 != -* ]] && ! only_tests <<< "$2" >/dev/null; do opts+=("$2"); shift; done ;;
    # The options jt.sh reads with a value.
    --config|-c|--rootDir|--maxWorkers|-w|--testTimeout|--reporters|-t|--testNamePattern|--cacheDirectory|--outputFile|--shard|--seed)
      opts+=("$1"); [ $# = 1 ] || { opts+=("$2"); shift; } ;;
    -*) opts+=("$1") ;;
    *) named+=("$1") ;;
  esac
  shift
done
top="$(git rev-parse --show-toplevel 2>/dev/null)" && top="$(abs "$top")" || stop "not inside a git worktree"
. "$here/config.sh"
# A project whose tests use the graphics card says so once (gpu-turn.sh).
[ "${TEAM_TEST_GPU:-}" != 1 ] || export TD_GPU=1
from="$(abs .)"
if [ -n "$list" ]; then
  list="$(unix "$list")"; [[ $list = /* ]] || list="$PWD/$list"
  opts+=(--files-from "$(native "$list")")
fi
cd "$top" || exit 2
# From here on a path starts at the top of the worktree.
files_of() { git -c core.quotePath=false ls-files -co --exclude-standard -- "$@" | while IFS= read -r f; do [ ! -e "$f" ] || printf '%s\n' "$f"; done; }
mapfile -t jest < <(files_of '*jest.config.*' | sed 's|^[^/]*$|./&|; s|/[^/]*$||' | sort -u)
# No jest here: the other runners, from the folder of the caller and with the caller's words.
[ "${#jest[@]}" -gt 0 ] || { cd "$from" && exec node "$here/runner.mjs" "${asked[@]}"; }
# jest_of <folder>: the nearest folder upwards with a jest config.
jest_of() {
  local d="$1" j
  while :; do
    for j in "${jest[@]}"; do [ "$j" != "$d" ] || { printf '%s' "$j"; return 0; }; done
    case "$d" in .) return 1 ;; */*) d="${d%/*}" ;; *) d=. ;; esac
  done
}
sub="${from#"$top"}"; sub="${sub#/}"
home="$(jest_of "${sub:-.}")" || home="$(jest_of "${TEAM_RELATED_RUN_DIR:-.}")" || { [ "${#jest[@]}" != 1 ] || home="${jest[0]}"; }

files=()
if [ "${#named[@]}" -gt 0 ]; then
  for n in "${named[@]}"; do
    p="$(unix "$n")"; found=""
    for d in "$from" . ${home:+"$home"} "${jest[@]}"; do
      f="$d/$p"; [[ $p != /* ]] || f="$p"
      [ -e "$f" ] || continue
      if [ -d "$f" ]; then f="$(abs "$f")/."; else f="$(abs "${f%/*}")/${f##*/}"; fi
      [[ $f = "$top"/* ]] || continue
      f="${f#"$top"/}"; [ "$f" = . ] || f="${f%/.}"
      if [ -d "$f" ] && [ -z "${JT_ALLOW_ALL:-}" ]; then
        for j in "${jest[@]}"; do [ "$f" != . ] && [[ $j/ != "$f"/* ]] || stop "$n holds the whole test suite of $j: name test files or a folder in it (the whole suite is gate.sh; JT_ALLOW_ALL=1 allows it)"; done
      fi
      if [ -d "$f" ]; then mapfile -t found < <(files_of ":(literal)$f" | only_tests); else found=("$f"); fi
      [ -z "${found[*]}" ] || break
    done
    [ -n "${found[*]}" ] || stop "no such test file: $n"
    files+=("${found[@]}")
  done
elif [ -z "$list" ]; then
  base="$(git merge-base "origin/$TEAM_INTEGRATION_BRANCH" HEAD 2>/dev/null)" || stop "no common commit with origin/$TEAM_INTEGRATION_BRANCH: name the test files"
  mapfile -t files < <({ git -c core.quotePath=false diff --name-only --no-renames --diff-filter=AM "$base"; git -c core.quotePath=false ls-files -o --exclude-standard; } | only_tests | sort -u)
  [ "${#files[@]}" -gt 0 ] || stop "this worktree adds or changes no test file: name the ones to run"
  echo "slipway: no file named, so this runs the ${#files[@]} test file(s) this worktree adds or changes" >&2
fi

dir=""
for f in "${files[@]}"; do
  case "$f" in */*) d="${f%/*}" ;; *) d=. ;; esac
  d="$(jest_of "$d")" || d="$home"
  [ -z "$dir" ] || [ "$dir" = "$d" ] || stop "the files belong to two jest folders, $d and $dir: name those of one"
  dir="$d"
done
dir="${dir:-$home}"
[ -n "$dir" ] || stop "more than one folder has a jest config (${jest[*]}): start this in the right one"

client=server/node_modules/.prisma/client/schema.prisma; schema=server/prisma/schema.prisma   # as in own-prisma-client.sh
# jt <--rdb or nothing> <files>: one run. jt.sh reads --rdb only as the first argument and --full only behind it.
jt() {
  local first=() names=() f up="" text l; [ -z "$1" ] || first=("$1"); shift
  [ "$dir" = . ] || up="$(printf '%s' "$dir" | sed 's|[^/]\{1,\}|..|g')/"
  for f; do if [ "$dir" = . ]; then names+=("$f"); elif [[ $f = "$dir"/* ]]; then names+=("${f#"$dir"/}"); else names+=("$up$f"); fi; done
  # Names are patterns for jest, and a command line has a limit: such names go in a list. Its name is its content, so jt.sh knows the run again.
  text="${names[*]}"
  if [ -z "$list" ] && [ $# -gt 0 ] && { [ ${#text} -gt 4000 ] || [[ $text = *[][\(\)+\$^{}*?\|]* ]]; }; then
    text="$(printf '%s\n' "${names[@]}")"; l="$TEAM_TMP_DIR/slipway-test"; mkdir -p "$l"; l="$l/$(printf '%s' "$text" | sha1sum | cut -c1-16).txt"
    printf '%s\n' "$text" > "$l"; names=(--files-from "$l")
  fi
  # The generated client of another schema makes false reds. Only a warning: the shared one may lag behind for a while.
  if [ "${first[*]}" = --rdb ] && [ -r "$client" ] && [ -r "$schema" ] && ! cmp -s <(tr -d ' \t\r' < "$client") <(tr -d ' \t\r' < "$schema"); then
    echo "slipway: the generated Prisma client is not from this worktree's schema.prisma; if this branch changes the schema, run slipway worktree --own-client" >&2
  fi
  # Names first: behind an option such as --selectProjects or --testPathIgnorePatterns=x jest reads them as its values.
  (cd "$dir" && exec bash "$here/jt.sh" "${first[@]}" "${full[@]}" "${names[@]}" "${opts[@]}")
}
[ -z "$rdb" ] || { jt --rdb "${files[@]}"; exit $?; }
[ "${#files[@]}" -gt 0 ] && [ -n "${TEAM_RELATED_TESTS_CMD:-}" ] || { jt "" "${files[@]}"; exit $?; }

# The answer is kept and used again while nothing it can come from has changed: the command (and a script of it outside the
# worktree), the question, the environment, HEAD and its branch, the refs the command can name (not every remote branch: each
# push of another team would throw the answer away), and the content of every tracked change and untracked file. Not seen: files git ignores. key_of <question words>.
key_of() {
  local state env w new="" ext=() refs=(refs/replace) b
  for b in "$TEAM_INTEGRATION_BRANCH" main master; do refs+=("refs/heads/$b" "refs/remotes/origin/$b"); done
  set -f
  for w in $TEAM_RELATED_TESTS_CMD; do
    w="${w#--*=}"; refs+=("refs/heads/$w" "refs/tags/$w" "refs/remotes/$w")
    case "$w" in /*|[A-Za-z]:*) [ ! -f "$w" ] || ext+=("$w") ;; esac
  done
  set +f
  local -x GIT_OPTIONAL_LOCKS=0
  # One call for the commit, the branch and every changed or untracked path; the content of those is read only when there are some.
  state="$(git -c core.quotePath=false status --porcelain=v2 --branch --no-ahead-behind --no-renames -uall)" || return 1
  while IFS= read -r w; do [[ $w != "? "* ]] || new+="${w#? }"$'\n'; done <<< "$state"
  env="$(export -p)"
  w="$(set -o pipefail; {
    printf '%s\n' "$top" "$TEAM_RELATED_TESTS_CMD" "$@" "$state"
    # Without what each shell, agent session or run sets anew.
    while IFS= read -r w; do
      case "${w#declare -x }" in _=*|SHLVL=*|PWD=*|OLDPWD=*|GIT_OPTIONAL_LOCKS=*|T3CODE_*|CLAUDE*|CODEX_*|TD_*|TESTDECK_*|JT_*|SLIPWAY_*|WT_*|TERM*) ;; *) printf '%s\n' "$w" ;; esac
    done <<< "$env"
    git for-each-ref --format='%(objectname) %(refname)' "${refs[@]}" &&
      { [[ $'\n'$state != *$'\n'[12u]" "* ]] || git diff HEAD --binary --no-ext-diff --no-textconv; } &&
      { [ -z "$new" ] || printf '%s' "$new" | git hash-object --stdin-paths; } &&
      { [ "${#ext[@]}" = 0 ] || sha1sum "${ext[@]}"; }
  } 2>/dev/null | sha1sum)" || return 1
  printf '%s' "${w%% *}"
}
# list_of <question words>: rdb.txt and plain.txt in $tmp, kept or asked for.
list_of() {
  local store="${TEAM_TMP_DIR:-$tmp}/slipway-test/related" key l k lines=() ok=""
  rm -f "$tmp"/*.txt
  key="$(key_of "$@")" || key=""
  if [ -n "$key" ] && [ -r "$store/$key" ]; then
    mapfile -t lines < "$store/$key"
    if [ "${#lines[@]}" -gt 0 ] && [ "${lines[-1]}" = ok ]; then
      : > "$tmp/rdb.txt"; : > "$tmp/plain.txt"
      for l in "${lines[@]}"; do case "$l" in "rdb "*|"plain "*) printf '%s\n' "${l#* }" >> "$tmp/${l%% *}.txt" ;; esac; done
      return 0
    fi
  fi
  bash -c "$TEAM_RELATED_TESTS_CMD --list --split \"\$@\"" _ "$(native "$tmp")" "$@" >/dev/null 2>&1 && [ -f "$tmp/plain.txt" ] && [ -f "$tmp/rdb.txt" ] || return 1
  [ -n "$key" ] || return 0
  lines=()
  for k in rdb plain; do while IFS= read -r l || [ -n "$l" ]; do lines+=("$k ${l%$'\r'}"); done < "$tmp/$k.txt"; done
  # Stored in the background, and only when the tree is still the one the question was asked about.
  ( trap '' HUP
    [ "$(key_of "$@")" = "$key" ] || exit 0
    mkdir -p "$store" && printf '%s\n' "${lines[@]}" ok > "$store/$key.$$" && mv -f "$store/$key.$$" "$store/$key"
    find "$store" -type f -mtime +2 -delete ) >/dev/null 2>&1 </dev/null &
  return 0
}

# The project's answer: first for these files, then, for a command that does not take test files, its list of this branch.
# A file in neither runs with --rdb, where every test can run (the rule of check-receipt.sh).
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
plain=(); real=(); left=("${files[@]}"); run="${TEAM_RELATED_RUN_DIR:-.}/"; run="${run#./}"
for ask in files branch; do
  [ "${#left[@]}" -gt 0 ] || break
  more=(); [ $ask = branch ] || more=(--files "${left[@]}")
  list_of "${more[@]}" || continue
  todo=("${left[@]}"); left=()
  for f in "${todo[@]}"; do
    if tr -d '\r' < "$tmp/rdb.txt" | grep -qxF -- "${f#"$run"}"; then real+=("$f")
    elif tr -d '\r' < "$tmp/plain.txt" | grep -qxF -- "${f#"$run"}"; then plain+=("$f")
    else left+=("$f"); fi
  done
done
[ "${#left[@]}" = 0 ] || echo "slipway: the project does not say whether ${#left[@]} test file(s) need the real database, so they run with --rdb" >&2
real+=("${left[@]}"); rc=0; r=0
[ "${#plain[@]}" = 0 ] || jt "" "${plain[@]}" || rc=$?
[ "${#real[@]}" = 0 ] || jt --rdb "${real[@]}" || r=$?
# The totals above this line are only those of the second run.
said() { if [ "$1" = 0 ]; then printf PASS; else printf 'RED (exit %s)' "$1"; fi; }
[ "${#plain[@]}" = 0 ] || [ "${#real[@]}" = 0 ] || echo "slipway: two runs: without the real database $(said $rc), with it $(said $r)"
[ $rc != 0 ] || rc=$r
exit $rc
