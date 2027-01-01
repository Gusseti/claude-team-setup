# cargo-turn.sh: one cargo run at a time per target folder. cargo makes the second one wait by itself, but it would wait
# while it holds a place in the queue. Source it after slots.sh (for slot_take and _slot_reap); do not run it.
# cargo_slot_take <target folder>... takes the folders and the place, cargo_turn_end when the run is over; a holder that
# died is reaped.
CARGO_TURNS=()

cargo_turn() {
  # A run inside a place that is already held must not wait here: the holder of the folder may be waiting for that place.
  [ -z "${GATE_EXCL_HELD:-}${JT_SLOT_HELD:-}" ] || return 0
  _cargo_take "" "$@"
}

# _cargo_take <nowait or ""> <target folder>...: with nowait it fails, and keeps none, where a folder is taken.
_cargo_take() {
  local nowait="$1" root="${TMPDIR:-/tmp}/cargo-turn" dir lock said="" tries
  shift
  mkdir -p "$root" 2>/dev/null || return 0
  # In one order for everybody, so two runs cannot hold one folder each and wait for the other.
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    lock="$root/$(printf '%s' "$dir" | cksum | tr ' ' '-')"
    tries=0
    until mkdir "$lock" 2>/dev/null; do
      _slot_reap "$lock"
      if [ ! -d "$lock" ]; then tries=$((tries + 1)); [ "$tries" -lt 3 ] && continue; break; fi
      [ -z "$nowait" ] || { cargo_turn_end; return 1; }
      [ -n "$said" ] || { echo "queue: waiting for the cargo run that uses this target folder ($dir)" >&2; said=1; }
      sleep 2
    done
    [ -d "$lock" ] || continue
    echo $$ > "$lock/pid"
    CARGO_TURNS+=("$lock")
  done < <(printf '%s\n' "$@" | tr 'A-Z\\' 'a-z/' | tr -s / | sort -u)
  return 0
}

# A run takes its folders first, then its place. A card job takes them last, when it has the card and its place, so
# it keeps no cargo run waiting while it waits for the card. Where another run has a folder by then, it gives both
# back, waits for the folder and lines up again.
cargo_slot_take() {
  if [ -n "${GATE_EXCL_HELD:-}${JT_SLOT_HELD:-}" ] || [ "${TD_GPU:-}" != 1 ] || ! gpu_read; then
    cargo_turn "$@"; slot_take; return
  fi
  while :; do
    cargo_turn "$@"; cargo_turn_end   # waits until the folders are free and takes none
    slot_take
    ! _cargo_take nowait "$@" || break
    slot_give_back
  done
  unset TD_REQUEUE_OF
}

cargo_turn_end() {
  local lock
  for lock in "${CARGO_TURNS[@]}"; do rm -rf "$lock"; done
  CARGO_TURNS=()
}

# cargo_target_of <command line>: the folder its cargo builds into (a leading `cd <dir>` counts); nothing when unknown.
cargo_target_of() {
  local dir="$PWD" re="^[[:space:]]*cd[[:space:]]+(\"([^\"]+)\"|'([^']+)'|([^[:space:]&;]+))"
  [[ $1 =~ $re ]] && dir="${BASH_REMATCH[2]}${BASH_REMATCH[3]}${BASH_REMATCH[4]}"
  (cd "$dir" 2>/dev/null && cargo metadata --no-deps --format-version 1 2>/dev/null) | grep -o '"target_directory":"[^"]*"' | head -n 1 | cut -d'"' -f4
}
