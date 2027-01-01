// PreToolUse(Bash): machine-wide test queue (owner rule 2026-11-17).
// A raw heavy command (jest, vitest, next build, tsc, eslint, playwright test, npm test/typecheck/build/lint/smoke:browser, cargo test/build/check/clippy) is rewritten to run inside
// ~/.claude/gate/heavy.sh, so it waits for a queue slot; raw jest also gets the queue's worker count.
// A Blender or Godot call that ends by itself is wrapped too, where a graphics card can be read (gate/gpu-turn.sh).
// Every other command goes through unchanged: the hook prints nothing.
// Hook decides (Slipway, PROMPT.md Phase 3 item 4): for a wrapped command or one that already calls jt.sh/heavy.sh,
// ask Slipway's /status. Cores free and queue empty, or queued: run in the background (owner 2026-12-07: a foreground
// call over 5 minutes lets a subagent's prompt cache expire, and the next request re-writes the whole context). The agent
// waits as the house rule "Waiting for a command" says: a subagent with await.sh, a main thread by ending
// its turn (owner 2026-12-11; its cache lives 1 hour). Slipway down: as before.
const http = require('http');
const { spawnSync } = require('child_process');

const HEAVY = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:npx\s+(?:jest|next\s+build|tsc|eslint|playwright\s+test)\b|next\s+build\b|tsc\b|npm\s+(?:run\s+)?(?:test|typecheck|build|lint)\b|npm\s+run\s+(?:typecheck:\S+|smoke:browser\b)|(?:(?:npx|pnpm|yarn)(?:\s+exec)?\s+)?(?:\S*node_modules[\\/]\.bin[\\/])?vitest(?![\w.-])(?!\s+(?:list|init)(?![\w./-]))|cargo(?:\s+(?:\+\S+|(?:--color|--config|-Z)\s+[^-\s]\S*|-[\w-]+(?:=\S+)?))*\s+(?:test|t|nextest|build|b|check|c|clippy|bench|doc|d|tauri\s+build)(?![\w.-]))/;
// A browser run that stays open until somebody ends it (a held stack, the UI or debug mode) would keep its turn all that time,
// as would Vitest's watch mode (below).
const OPEN_ENDED = /\b(?:smoke:browser|playwright\s+test)\b.*\s--(?:hold|ui|debug)\b/;
// Watch mode, of a part that itself starts vitest: a word about it elsewhere in the line changes nothing.
const VITEST_OPEN = /^\(?\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:(?:npx|pnpm|yarn)(?:\s+exec)?\s+)?(?:\S*node_modules[\\/]\.bin[\\/])?vitest(?![\w.-])(?:\s+(?:watch|dev)(?![\w./-])|.*\s(?:-w|--watch|--ui|--standalone)(?![\w=-]))/;
// A program that stays open behind a cargo build would hold the queue place and the target folder until somebody ends it.
const CARGO = /^\(?\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*cargo\b/;
const CARGO_OPEN = /^\(?\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:cargo(?:\s+(?:\+\S+|(?:--color|--config|-Z)\s+[^-\s]\S*|-[\w-]+(?:=\S+)?))*\s+(?:run|r|watch|tauri\s+dev)(?![\w.-])|["']?(?:\S*[\\/])?(?:target|\$\{?CARGO_TARGET_DIR\}?)[\\/](?:\S*[\\/])?(?:debug|release)[\\/])/;
const SKIP = /slipway(?:\.sh)?\s+test\b|slipway-test\.sh|jt\.sh|heavy\.sh|gate\.sh|rdb-lock|--listTests|--version|--help|--showConfig/;
// Blender and Godot at the start of a part, also behind a quoted path.
const CARD_PROG = /^\(?\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:timeout\s+\S+\s+)?(?:(["'])(?:(?:(?!\1).)*[\\/])?(blender|godot(?:4|-mono|4-mono|_v[\w.-]+)?)(?:\.exe)?\1|(?:[^\s"']*[\\/])?(blender|godot(?:4|-mono|4-mono|_v[\w.-]+)?)(?:\.exe)?)(?=\s|\)|$)/i;
// Only the calls that end by themselves: a window somebody works in would hold the card until it is closed.
const BLENDER_ENDS = /\s(?:-b|--background)(?=\s|\)|$)/;
const GODOT_ENDS = /\s(?:--quit|--quit-after|--export-(?:release|debug|pack)|-s|--script|--import|--check-only|--build-solutions|--doctool)(?=[\s=)]|$)/;
function cardJob(segment) {
  const m = CARD_PROG.exec(segment);
  if (!m) return false;
  const rest = segment.slice(m[0].length);
  if ((m[2] || m[3]).toLowerCase() === 'blender') return BLENDER_ENDS.test(rest);
  return GODOT_ENDS.test(rest) && !/\s--headless(?=\s|\)|$)/.test(rest);
}
/** Whether this PC has a card nvidia-smi can read; without one nothing is wrapped for the card. */
function readableCard() {
  const r = spawnSync(process.env.TEAM_NVIDIA_SMI || 'nvidia-smi', ['--query-gpu=utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
  return r.status === 0 && /^\s*\d+,\s*\d+,\s*\d+/.test(r.stdout);
}
const WORKER_FLAG = /--maxWorkers|\s-w\s|--runInBand|\s-i(\s|$)/;
// A part of a command line that calls `slipway chain`, not one that only names it (a commit message, a search).
const CHAIN_CALL = /^\(?\s*(?:(?:[A-Za-z_][A-Za-z0-9_]*=\S*|timeout\s+\S+|nohup|env|time|command|exec|if|then|do|else|!|\{)\s+)*(?:(?:ba)?sh\s+-\w*c\s+["']\s*)?(?:bash\s+)?["']?(?:\S*[\\/])?(?:slipway(?:\.sh|\.ps1)?["']?\s+chain\b|slipway-chain\.sh\b)/i;

// Command segments split on && || ; | and newlines outside quotes, so a | inside grep "a|b" is not a pipe.
function segmentsOf(cmd) {
  const out = []; let cur = ''; let q = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) { if (c === q) q = null; else if (c === '\\' && q === '"') { cur += c + (cmd[++i] ?? ''); continue; } cur += c; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === ';' || c === '|' || c === '\n' || (c === '&' && cmd[i + 1] === '&')) { out.push(cur.trim()); cur = ''; if (cmd[i + 1] === c) i++; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

/**
 * 'alone' when a command line calls `slipway chain`, 'beside' when it also holds a raw heavy command, else ''. The line is
 * read by role-guard's segments(): a name in quotes, in a comment or in text a heredoc writes to a file is no call.
 */
function chainUse(cmd) {
  if (!/slipway/i.test(cmd)) return '';
  const parts = require('./role-guard.js').segments(cmd, false);
  if (!parts.some((s) => CHAIN_CALL.test(s))) return '';
  return parts.some((s) => HEAVY.test(s) && !SKIP.test(s)) ? 'beside' : 'alone';
}
const BESIDE = 'test queue: run slipway chain in a call of its own, or put the other command in as a step.';

// `pipefail`: the inner shell fails when any part of a pipe fails, as the shell of a chain step does.
function wrap(cmd, pipefail, hasCard = readableCard) {
  // A line with a chain call is never rewritten: the chain gives each step a turn and must hold none itself.
  if (chainUse(cmd) || SKIP.test(cmd)) return null;
  const segments = segmentsOf(cmd);
  if (segments.some((s) => OPEN_ENDED.test(s) || VITEST_OPEN.test(s))) return null;
  if (!segments.some((s) => HEAVY.test(s)) && !(segments.some(cardJob) && hasCard())) return null;
  if (segments.some((s) => CARGO.test(s)) && segments.some((s) => CARGO_OPEN.test(s))) return null;
  let inner = cmd;
  if (!WORKER_FLAG.test(cmd)) inner = inner.replace(/\bnpx\s+jest\b/g, 'npx jest --maxWorkers=${JT_WORKERS:-2}');
  return `bash ~/.claude/gate/heavy.sh bash ${pipefail ? '-o pipefail ' : ''}-c '${inner.replace(/'/g, "'\\''")}'`;
}

// The wait loop of the old house rule, `timeout 270 bash -c 'until grep -qF "[exited with code" <file>; do sleep 5; done'`, becomes
// await.sh, which starts no program while it waits (owner 2026-12-22). Every file has to end; another loop stays as it is.
const LOOP = /\btimeout (\d+) bash -c (["'])until ((?:(?!\2)[^\n]|(?<=\\)")+?); do sleep \d+(?:\.\d+)?; done\2/g;
const LOOK = /^grep -qF (?:"|'|\\")\[exited with code(?:"|'|\\") (?:"([^"'\\]+)"|'([^"'\\]+)'|\\"([^"'\\]+)\\"|([^\s"'\\;|&]+))$/;
// Whether a command starts at `end`: not inside quotes (there the loop is only text), and after a separator.
function startsCommand(cmd, end) {
  let q = null; let from = 0;
  for (let i = 0; i < end; i++) {
    const c = cmd[i];
    if (c === '\\' && q !== "'") { i++; continue; }
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (/[;|&\n(]/.test(c)) from = i + 1;
  }
  return !q && /^\s*(?:(?:do|then|else|\{)\s+)?$/.test(cmd.slice(from, end));
}
function quietWait(cmd) {
  if (cmd.includes('<<')) return null; // the loop can be the text of a file
  const out = cmd.replace(LOOP, (loop, secs, quote, looks, at) => {
    if (!startsCommand(cmd, at)) return loop;
    const files = looks.split(' && ').map((l) => {
      const m = LOOK.exec(l.trim());
      const f = m && (m[1] || m[2] || m[3] || m[4]);
      // In single quotes a $ belongs to the inner shell, and a quoted ~, * or {a,b} would no longer expand.
      if (!f || /[`~*?{[]/.test(f) || (quote === "'" && f.includes('$'))) return null;
      return m[4] && f.includes('$') ? f : `"${f}"`; // an unquoted variable can hold several paths
    });
    return files.includes(null) ? loop : `bash ~/.claude/gate/await.sh -q -s ${secs} ${files.join(' ')}`;
  });
  return out === cmd ? null : out;
}

// A segment that runs jt.sh/heavy.sh or slipway test (optionally behind env vars, timeout or bash), not one that only mentions it (echo, grep).
// Needs "bash <path>" or a path with a slash, so a regex alternative like grep "a|jt.sh" (split on its |) is no call.
const CALLS_GATE_SEG = /^\(?\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:timeout\s+\S+\s+)?(?:(?:bash\s+\S*?|\S*\/)(?:jt|heavy|slipway-test)\.sh\b|(?:bash\s+)?(?:\S*\/)?slipway(?:\.sh)?\s+test\b)/;
const callsGate = (cmd) => !!chainUse(cmd) || segmentsOf(cmd).some((s) => CALLS_GATE_SEG.test(s));

// Slipway's /status, or null when it does not answer within 300 ms.
function status(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/status' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => { try { resolve(res.statusCode === 200 ? JSON.parse(body) : null); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    setTimeout(() => { req.destroy(); resolve(null); }, 300).unref();
  });
}

// The tool-input fields to change and an optional note for the agent, or null when nothing changes.
// `sub`: the caller is a subagent (its cache lives 5 minutes and nothing wakes it); a main thread ends its turn instead.
function decide(st, toolInput, sub) {
  if (!st || toolInput.run_in_background) return null;
  const queue = Array.isArray(st.queue) ? st.queue : [];
  const running = Array.isArray(st.running) ? st.running : [];
  // `free_cores`: the cores a new test run could get now (it needs 2). A broker without the field is judged by
  // JT_SLOTS (default 2), 1 in user mode.
  const slots = st.user_mode ? 1 : Number(process.env.JT_SLOTS) || 2;
  const free = typeof st.free_cores === 'number' ? st.free_cores >= 2 : running.length < slots;
  const blocked = st.paused || st.gate_asking || running.some((r) => r.kind === 'gate');
  const wait = !sub
    ? 'do other work that does not need it, else end your turn (in T3 Code first call t3_background_wait with its task id); you are woken when it ends, so never poll it'
    : 'wait with ONE foreground call of at most 270 s, repeated until it ends: bash ~/.claude/gate/await.sh <output file>';
  if (free && !blocked && queue.length === 0) return toolInput.timeout ? null : { input: { run_in_background: true }, note: `This command runs in the background ${sub ? ' so your prompt cache does not expire' : ''}; ${wait}.` };
  return {
    input: { run_in_background: true },
    note: `Queued in Slipway (position ${queue.length + 1}); this command runs in the background; ${wait}.`,
  };
}

/** The hook answer for a tool call, or null (also called by run-checks.js). */
async function hook(input) {
  const cmd = input?.tool_input?.command;
  if (typeof cmd === 'string' && chainUse(cmd) === 'beside') return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: BESIDE } };
  const wrapped = typeof cmd === 'string' ? wrap(cmd) : null;
  const heavy = !!wrapped || (typeof cmd === 'string' && callsGate(cmd));
  const d = heavy ? decide(await status(Number(process.env.TESTDECK_PORT || 47123)), input.tool_input, !!input.agent_id) : null;
  const quiet = !wrapped && !d && typeof cmd === 'string' ? quietWait(cmd) : null;
  if (quiet) return { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...input.tool_input, command: quiet } } };
  if (!wrapped && !d) return null;
  const out = { hookSpecificOutput: { hookEventName: 'PreToolUse' } };
  if (wrapped) {
    Object.assign(out.hookSpecificOutput, {
      permissionDecisionReason: 'test queue: heavy command runs through ~/.claude/gate/heavy.sh',
      updatedInput: { ...input.tool_input, command: wrapped },
    });
  }
  if (d) {
    const h = out.hookSpecificOutput;
    h.updatedInput = { ...(h.updatedInput || input.tool_input), ...d.input };
    if (d.note) h.additionalContext = d.note;
  }
  return out;
}

module.exports = { hook, segmentsOf, CHAIN_CALL };
if (require.main === module && process.argv[2] === '--wrap') {
  // For `slipway chain`: the command line on stdin, as it has to run, on stdout.
  let cmd = '';
  process.stdin.on('data', (d) => (cmd += d));
  process.stdin.on('end', () => process.stdout.write(wrap(cmd, true) || cmd));
} else if (require.main === module && process.argv[2] !== '--self-test') {
  let raw = '';
  process.stdin.on('data', (d) => (raw += d));
  process.stdin.on('end', async () => {
    let input;
    try { input = JSON.parse(raw); } catch { process.exit(0); }
    const out = await hook(input);
    if (out) process.stdout.write(JSON.stringify(out));
    process.exit(0);
  });
} else if (require.main === module) {
  const t = (c, want) => { const got = wrap(c); if (!!got !== want) { console.error('FAIL', c, got); process.exitCode = 1; } };
  t('npx jest foo', true); t('cd tests && npx jest foo', true); t('npm run typecheck', true); t('cd client && npx next build', true);
  t('git status', false); t('bash ~/.claude/gate/jt.sh foo', false); t('git commit -m "run npx jest"', false); t('npx jest --listTests', false);
  t('npx playwright test a.pw.ts', true); t('cd tests && npm run smoke:browser', true); t('cd tests && E2E_X=1 npm run smoke:browser:local -- --mode extended', true);
  for (const c of ['npx vitest run', 'npx vitest', 'cd app && npx vitest run tests/dev/a.test.ts', 'CI=1 vitest related --run src/a.ts', './node_modules/.bin/vitest run', 'pnpm exec vitest run', 'npm run test:rules', "npx vitest run --exclude 'tests/balance/**' --watch=false"]) t(c, true);
  for (const c of ['npx vitest watch', 'npx vitest dev', 'npx vitest --ui', 'npx vitest -w', 'npx vitest list', 'npx vitest --version', 'npm install -D vitest', 'grep vitest package.json', 'git commit -m "npx vitest run"']) t(c, false);
  // A word about vitest beside a heavy command does not take that command out of the queue.
  for (const c of ['git commit -m "no vitest --watch here" && npx jest foo', 'grep -rn vitest src -w && npx tsc --noEmit', 'npx vitest list.test.ts', 'npx vitest list && npx vitest run']) t(c, true);
  t('npm run smoke:browser:local -- --hold', false); t('npm run build && npm run smoke:browser:local -- --build --hold', false); t('npx playwright test --ui', false);
  for (const c of ['cargo test', 'cargo test -p sim -- --nocapture', 'cd apps/x && cargo +nightly build --release', 'RUST_BACKTRACE=1 cargo clippy --all-targets', 'cargo check', 'cargo nextest run', 'cargo t', 'cargo b --release', 'cargo c', 'cargo -q test', 'cargo --locked test', 'cargo --color never test', 'cargo tauri build', 'cargo build && ./run.sh', 'cargo --config a.toml test', 'cargo -Z unstable-options build', 'cargo test && cargo --config run.toml check']) t(c, true);
  const slow = Date.now();
  t(`cargo ${'--config=x '.repeat(40)}tree`, false);
  if (Date.now() - slow > 500) { console.error('FAIL slow pattern'); process.exitCode = 1; }
  for (const c of ['cargo build && cargo run', 'cargo build --release && ./target/release/app.exe', 'cargo check && cargo tauri dev', 'cargo build && cargo watch -x test', '(cd a && cargo build && cargo r)', 'cargo build && cargo -q run', 'cargo build && cargo --locked run', 'cargo build -r && "$CARGO_TARGET_DIR/release/app.exe"']) t(c, false);
  for (const c of ['cargo run', 'cargo fmt', 'cargo metadata', 'cargo add serde', 'cargo test --help', 'cargo build-sbf', 'cargo clean', 'cargo tauri dev', 'cargo tree', 'grep -n "cargo test" a.md', 'git commit -m "cargo test"']) t(c, false);
  t('node my-recording.mjs', false); t('npx playwright install chromium', false); t('grep -n "npx playwright test" README.md', false);
  // Blender and Godot calls that end by themselves, on a PC with a card; without one, and for all else, as before.
  const c = (cmd, want, card = true) => { const got = wrap(cmd, false, () => card); if (!!got !== want) { console.error('FAIL card', cmd, got); process.exitCode = 1; } };
  for (const x of ['blender -b scene.blend -a', 'blender --background --python bake.py', '"C:/Program Files/Blender 4/blender.exe" -b a.blend -f 1', "'/opt/my apps/godot' --path . --quit-after 100", 'cd game && godot --path . --export-release web out/x.html', 'GODOT=1 timeout 60 ./tools/Godot_v4.3-stable_win64.exe -s t.gd', 'godot4 --import']) { c(x, true); c(x, false, false); }
  for (const x of ['blender scene.blend', 'blender', 'godot -e', 'godot --path game', 'godot --headless --script t.gd', 'blender -b --version', 'grep -rn "blender -b" .', 'git commit -m "blender -b"', 'echo godot --quit', 'ls blender && rm -b x', 'bash ~/.claude/gate/heavy.sh --gpu blender -b a.blend']) c(x, false);
  if (!wrap('npx jest a').includes('--maxWorkers=${JT_WORKERS:-2}')) { console.error('FAIL workers'); process.exitCode = 1; }
  const g = (c, want) => { if (callsGate(c) !== want) { console.error('FAIL callsGate', c); process.exitCode = 1; } };
  g('bash ~/.claude/gate/jt.sh foo', true); g('cd tests && timeout 120 bash ~/.claude/gate/jt.sh x', true); g('X=1 bash heavy.sh npx tsc', true);
  g('(cd tests && bash ~/.claude/gate/jt.sh a)', true); g('echo "jt.sh now refuses" >> mem.md', false); g('grep -n jt.sh README.md', false); g('cp jt.sh jt.sh.bak', false);
  g('git ls-files | grep -E "client|slots.sh|jt.sh"', false);
  t('grep -iE "tsc|jt\\.sh|npm run typecheck" a.md | head', false); t('cd server && npm run typecheck | tail -3', true); g('bash jt.sh a', true); g('~/.claude/gate/jt.sh a', true);
  // slipway test is a jt.sh call, by every way to type it. slipway check is judged as check-receipt.sh is: not itself, but a raw heavy command beside it.
  for (const c of ['slipway test a.test.ts', 'cd tests && slipway test', 'X=1 timeout 120 slipway test --rdb a', 'bash ~/.claude/gate/slipway.sh test a', '~/.local/bin/slipway test a', 'bash ~/.claude/gate/slipway-test.sh a', '(slipway test a) 2>&1 | tail -5']) { g(c, true); t(`npm run typecheck; ${c}`, false); }
  for (const c of ['slipway check 5', "slipway check --full 5 --check 'cd server && npx tsc'", 'bash ~/.claude/gate/slipway.sh check', 'bash ~/.claude/gate/check-receipt.sh --quick 5']) { g(c, false); t(c, false); t(`cd server && npm run typecheck && ${c}`, true); }
  for (const c of ['slipway why', 'slipway status', 'slipway land 5', 'slipway packages', 'slipway why test', 'echo slipway test', 'grep -rn "slipway test" core', 'git commit -m "slipway test"']) g(c, false);
  for (const c of ['why', 'status', 'land 5', 'packages']) t(`npm run typecheck; slipway ${c}`, true);
  g("slipway chain 'npm run build' 'slipway test a'", true); g('bash ~/.claude/gate/slipway-chain.sh a', true); t("slipway chain 'npm run build' 'npx jest a'", false);
  // A line that calls the chain is never rewritten. With a raw heavy command beside the call it is refused.
  const chain = (c, want) => { if (chainUse(c) !== want || (want && wrap(c) !== null)) { console.error('FAIL chain', c, chainUse(c), wrap(c)); process.exitCode = 1; } };
  for (const c of ["slipway chain 'npm run build' 'slipway test a'", "cd client && slipway chain 'npm run build' 2>&1 | tail -5", "bash ~/.claude/gate/slipway.sh chain 'a b' > chain.log", '"$HOME/.local/bin/slipway" chain "npx jest a"',
    "bash core/gate/slipway-chain.sh 'npm run build'", "slipway chain 'a b' && cat > f.md <<'EOF'\nnpm run build\nEOF", "slipway chain 'cat <<EOF\nnpm run build\nEOF'"]) chain(c, 'alone');
  for (const c of ["slipway chain 'npm run build' && npm run build", "git commit -m 'fix npm run build' && npm run build && slipway chain 'a b'", "npm run build & slipway chain 'a b'", "(cd client && npm run build); slipway chain 'a b'",
    "slipway chain 'a b'\nnpx jest a", "bash -c 'npm run build' && slipway chain 'a b'"]) chain(c, 'beside');
  // The name alone is no call, and such a line is queued as before, whole and unchanged inside.
  for (const c of ["git commit -m 'use slipway chain' && npm run build", 'grep -rn "slipway chain" core; npx jest a', 'cat core/gate/slipway-chain.sh && npm run lint', "cat > f.md <<'EOF'\nslipway chain 'a b'\nEOF\nnpm run build", 'npm run build # then slipway chain']) {
    chain(c, '');
    const as = c.replace(/\bnpx jest\b/g, 'npx jest --maxWorkers=${JT_WORKERS:-2}').replace(/'/g, "'\\''");
    if (wrap(c) !== `bash ~/.claude/gate/heavy.sh bash -c '${as}'`) { console.error('FAIL whole line', c, wrap(c)); process.exitCode = 1; }
  }
  if (!wrap('npm run build | cat', true).includes('heavy.sh bash -o pipefail -c ')) { console.error('FAIL pipefail'); process.exitCode = 1; }
  const dt = (st, ti, want) => { const got = JSON.stringify(decide(st, ti)?.input ?? null); if (got !== want) { console.error('FAIL decide', got, want); process.exitCode = 1; } };
  dt(null, {}, 'null'); dt({ running: [], queue: [] }, {}, '{"run_in_background":true}'); dt({ running: [], queue: [] }, { timeout: 5 }, 'null');
  dt({ running: [{}, {}], queue: [] }, {}, '{"run_in_background":true}'); dt({ running: [], queue: [{ why: 'x' }] }, {}, '{"run_in_background":true}');
  dt({ running: [{}, {}, {}], queue: [], free_cores: 8 }, {}, '{"run_in_background":true}'); dt({ running: [], queue: [], free_cores: 1 }, {}, '{"run_in_background":true}');
  dt({ running: [{}, {}], queue: [] }, { run_in_background: true }, 'null');
  const note = (sub) => decide({ running: [], queue: [{}] }, {}, sub).note;
  if (!/await\.sh/.test(note(true)) || /await\.sh/.test(note(false)) || !/end your turn/.test(note(false))) { console.error('FAIL wait note'); process.exitCode = 1; }
  const w = (c, want) => { const got = quietWait(c); if (got !== want) { console.error('FAIL quietWait', c, got); process.exitCode = 1; } };
  const A = 'bash ~/.claude/gate/await.sh -q -s 270';
  w(`timeout 270 bash -c 'until grep -qF "[exited with code" C:/t/a.output; do sleep 5; done'; tail -n 30 C:/t/a.output`, `${A} "C:/t/a.output"; tail -n 30 C:/t/a.output`);
  w(`O=/t/a; timeout 270 bash -c "until grep -qF '[exited with code' $O; do sleep 5; done"; cat $O`, `O=/t/a; ${A} $O; cat $O`);
  w(`timeout 270 bash -c "until grep -qF '[exited with code' '$O'; do sleep 3; done"`, `${A} "$O"`);
  w(`timeout 270 bash -c 'until grep -qF "[exited with code" "C:/t b/a"; do sleep 5; done'`, `${A} "C:/t b/a"`);
  w(`timeout 270 bash -c "until grep -qF '[exited with code' /t/a && grep -qF '[exited with code' /t/b; do sleep 5; done"`, `${A} "/t/a" "/t/b"`);
  w(`timeout 270 bash -c "until grep -qF \\"[exited with code\\" /t/a; do sleep 5; done"`, `${A} "/t/a"`);
  // As text it stays: in a file, a message, a search, another shell. After a separator it is a command.
  const L = `timeout 270 bash -c 'until grep -qF "[exited with code" /t/a; do sleep 5; done'`;
  for (const c of [`cat > r.md <<'EOF'\n${L}\nEOF`, `git commit -m "use ${L}"`, `ssh h "${L.replace(/"/g, '\\"')}"`, `echo ${L}`]) w(c, null);
  w(`grep -rn "timeout 270 bash -c 'until grep -qF '[exited with code' /t/a; do sleep 5; done'" core`, null);
  w(`cd /t && ${L} || echo late`, `cd /t && ${A} "/t/a" || echo late`); w(`for i in 1 2; do ${L}; done`, `for i in 1 2; do ${A} "/t/a"; done`);
  w(L.replace('/t/a', '/t/{a,b}'), null);
  // Others are left alone: one of two files, another text, a variable of the inner shell, a pattern, another test.
  w(`timeout 270 bash -c "until grep -qF '[exited with code' /t/a || grep -qF '[exited with code' /t/b; do sleep 5; done"`, null);
  w(`timeout 270 bash -c "until grep -qF 'Tests:' /t/a; do sleep 5; done"`, null); w(`timeout 270 bash -c 'until grep -qF "[exited with code" $O; do sleep 5; done'`, null);
  w(`timeout 270 bash -c 'until grep -qF "[exited with code" ~/a; do sleep 5; done'`, null); w(`timeout 9 bash -c 'until [ -s a.log ]; do sleep 5; done'`, null); w('git status', null);
  hook({ tool_input: { command: "npm run build & slipway chain 'a b'" } }).then((o) => {
    const h = o?.hookSpecificOutput;
    if (h?.permissionDecision !== 'deny' || !/in a call of its own/.test(h.permissionDecisionReason) || h.updatedInput) { console.error('FAIL refusal', JSON.stringify(o)); process.exitCode = 1; }
    console.log(process.exitCode ? 'self-test FAIL' : 'self-test ok');
    process.exit(process.exitCode || 0);
  });
}
