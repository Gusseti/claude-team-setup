# gpu-turn.sh: the graphics card (issue #32). Source it; slots.sh does. A job says it uses the card with TD_GPU=1
# (`heavy.sh --gpu`, TEAM_TEST_GPU="1" of a project, Blender and Godot by name). With Slipway the app gives the card
# (scheduler.rs has the same rules); here is what the file queue does without it, as cargo-turn.sh does for a target folder:
#   - TEAM_GPU_JOBS card jobs at once (default 1), and the turn is taken before a place, so other jobs run beside them.
#   - A job waits while other programs fill the card (less than a fifth of its memory free, or 90 % busy while no job of
#     the queue holds it), at most 10 minutes (TEAM_GPU_WAIT_SECS), then it starts anyway.
#   - No card that can be read (no nvidia-smi, or it says nothing usable): all as without this file.
# A job that holds the card leaves a mark there, also one the app granted: the app and the file queue both count the
# marks of the others, so the card stays taken when the app goes away or comes back.
GPU_TURNS="${TMPDIR:-/tmp}/jt-slots/gpu"; GPU_TURN=""

# gpu_mark <command line>: sets TD_GPU=1 where it starts Blender, or a Godot that is not headless (it draws nothing
# then). The name counts where a command starts, and at the end of a path to an .exe (a path with spaces).
gpu_mark() {
  local l="${1,,}" q="[\"']" start end name
  start="(^|[;&|({])[[:space:]]*([a-z_][a-z0-9_]*=[^[:space:]]*[[:space:]]+)*(timeout[[:space:]]+[^[:space:]]+[[:space:]]+)?"
  end="($|[[:space:];&|)\"'])"
  for name in blender 'godot(4|-mono|4-mono|_v[a-z0-9_.-]+)?'; do
    [[ $l =~ $start($q[^\"\']*[\\/]|$q?([^[:space:];&|\"\']*[\\/])?)$name(\.exe)?$end || $l =~ [\\/]$name\.exe$end ]] || continue
    [[ $name != godot* || $l != *--headless* ]] || continue
    export TD_GPU=1
  done
}

# gpu_read: GPU_LOAD (percent), GPU_USED and GPU_TOTAL (MB) of the first card; fails where no card can be read.
# TEAM_NVIDIA_SMI stands in for the program (selftest only).
gpu_read() {
  local smi="${TEAM_NVIDIA_SMI:-nvidia-smi}" line
  command -v "$smi" >/dev/null 2>&1 || return 1
  line="$(timeout 5 "$smi" --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null)" || return 1
  line="${line%%$'\n'*}"; line="${line//[$' \r']/}"
  [[ $line =~ ^([0-9]+),([0-9]+),([0-9]+)$ ]] || return 1
  GPU_LOAD=${BASH_REMATCH[1]} GPU_USED=${BASH_REMATCH[2]} GPU_TOTAL=${BASH_REMATCH[3]}
}

gpu_words() {
  local u=$(( (GPU_USED * 10 + 512) / 1024 )) t=$(( (GPU_TOTAL * 10 + 512) / 1024 ))
  echo "$GPU_LOAD % busy, $((u / 10)).$((u % 10)) of $((t / 10)).$((t % 10)) GB of its memory used"
}

# gpu_full <card jobs of the queue that hold it>: their own load is no reason to wait.
gpu_full() { { [ "$1" = 0 ] && [ "$GPU_LOAD" -ge 90 ]; } || [ $(( (GPU_TOTAL - GPU_USED) * 5 )) -lt "$GPU_TOTAL" ]; }

# gpu_turn <what runs>: waits for the card and takes it. Fails when Slipway answered meanwhile and granted the run
# (it gives the card then).
gpu_turn() {
  [ "${TD_GPU:-}" = 1 ] && [ -z "$GPU_TURN" ] && gpu_read || return 0
  local max="${TEAM_GPU_JOBS:-1}" most="${TEAM_GPU_WAIT_SECS:-600}" d i held why key seen="" said=0 from="" job=""
  case "$max" in ''|*[!0-9]*|0) max=1 ;; esac
  mkdir -p "$GPU_TURNS" 2>/dev/null || return 0
  while :; do
    held=0; job=""
    for d in "$GPU_TURNS"/*; do
      _slot_reap "$d"; [ -d "$d" ] || continue
      held=$((held + 1)); { read -r job < "$d/job"; } 2>/dev/null
    done
    if [ "$held" -lt "$max" ]; then
      key=full
      if gpu_read && gpu_full "$held"; then [ -n "$from" ] || from=$SECONDS; else key=free; fi
      if [ "$key" = free ] || [ $((SECONDS - from)) -ge "$most" ]; then
        for ((i = 1; i <= max; i++)); do
          gpu_hold "$i" "${1:-}" || continue
          [ "$key" = free ] || echo "queue: the graphics card is still full ($(gpu_words)); the run starts anyway after $most s" >&2
          return 0
        done
      fi
      why="other programs fill it ($(gpu_words)); it starts anyway in $((most - (SECONDS - from))) s at the latest"
    else
      key="held $job"; why="another job holds it: $job"
    fi
    # A new reason prints at once, the same one every 2 minutes, so a wait is seen and stays a few lines.
    if [ "$key" != "$seen" ] || [ $((SECONDS - said)) -ge 120 ]; then
      echo "queue: waiting for the graphics card: $why" >&2; seen=$key; said=$SECONDS
    fi
    sleep 2
    _slot_td && return 1
  done
}

# gpu_hold <name> <what runs>: writes the mark and takes it as this run's; fails where the name is taken.
gpu_hold() {
  local d="$GPU_TURNS/$1" w=""
  mkdir "$d" 2>/dev/null || return 1
  { read -r w < "/proc/$$/winpid"; } 2>/dev/null
  echo $$ > "$d/pid"; echo "$w" > "$d/winpid"; printf '%s\n' "${2:0:120}" > "$d/job"
  GPU_TURN="$d"
}

gpu_turn_end() { [ -z "$GPU_TURN" ] || rm -rf "$GPU_TURN"; GPU_TURN=""; }

# The card for `slipway status` without the app: its load and memory and which job of the file queue holds it.
gpu_status() {
  gpu_read || return 0
  local d p job held=""
  for d in "$GPU_TURNS"/*; do
    p=""; job=""; { read -r p < "$d/pid"; read -r job < "$d/job"; } 2>/dev/null
    [ -z "$p" ] || ! kill -0 "$p" 2>/dev/null || held+="${held:+; }$job"
  done
  echo "Graphics card: $(gpu_words). ${held:+Held by: $held}${held:-No queued job holds it}."
}
