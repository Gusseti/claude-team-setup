// PreToolUse(Bash): machine-wide test queue (owner rule 2026-11-17).
// A raw heavy command (jest, next build, tsc, eslint, playwright test, npm test/typecheck/build/lint/smoke:browser) is rewritten to run inside
// ~/.claude/gate/heavy.sh, so it waits for a queue slot; raw jest also gets the queue's worker count.
// Every other command goes through unchanged: the hook prints nothing.
// Hook decides (Slipway, PROMPT.md Phase 3 item 4): for a wrapped command or one that already calls jt.sh/heavy.sh,
// ask Slipway's /status. Cores free and queue empty, or queued: run in the background (owner 2026-12-07: a foreground
// call over 5 minutes lets a subagent's prompt cache expire, and the next request re-writes the whole context). The agent
// waits as the house rule "Waiting for a command" says: a subagent with await.sh, a main thread by ending
// its turn (owner 2026-12-11; its cache lives 1 hour). Slipway down: as before.
const http = require('http');

const HEAVY = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:npx\s+(?:jest|next\s+build|tsc|eslint|playwright\s+test)\b|next\s+build\b|tsc\b|npm\s+(?:run\s+)?(?:test|typecheck|build|lint)\b|npm\s+run\s+(?:typecheck:\S+|smoke:browser\b))/;
// A browser run that stays open until somebody ends it (a held stack, the UI or debug mode) would keep its turn all that time.
const OPEN_ENDED = /\b(?:smoke:browser|playwright\s+test)\b.*\s--(?:hold|ui|debug)\b/;
const SKIP = /slipway(?:\.sh)?\s+test\b|slipway-test\.sh|jt\.sh|heavy\.sh|gate\.sh|rdb-lock|--listTests|--version|--help|--showConfig/;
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

// `pipefail`: the inner shell fails when any part of a pipe fails, as the shell of a chain step does.
function wrap(cmd, pipefail) {
  const segments = segmentsOf(cmd);
  const inside = (line) => {
    const inner = WORKER_FLAG.test(line) ? line : line.replace(/\bnpx\s+jest\b/g, 'npx jest --maxWorkers=${JT_WORKERS:-2}');
    return `bash ~/.claude/gate/heavy.sh bash ${pipefail ? '-o pipefail ' : ''}-c '${inner.replace(/'/g, "'\\''")}'`;
  };
  if (!segments.some((s) => CHAIN_CALL.test(s))) {
    if (SKIP.test(cmd) || !segments.some((s) => HEAVY.test(s)) || segments.some((s) => OPEN_ENDED.test(s))) return null;
    return inside(cmd);
  }
  // `slipway chain` gives each of its steps a turn itself and must not hold one while they wait for theirs: the line is
  // not wrapped as a whole, only each other heavy part of it.
  let out = '';
  let at = 0;
  for (const s of segments) {
    if (!HEAVY.test(s) || SKIP.test(s) || OPEN_ENDED.test(s)) continue;
    let part = s;
    // The closing bracket of a subshell is not part of the command.
    while (part.endsWith(')') && part.split('(').length < part.split(')').length) part = part.slice(0, -1).trimEnd();
    const from = cmd.indexOf(part, at);
    out += cmd.slice(at, from) + inside(part);
    at = from + part.length;
  }
  return at ? out + cmd.slice(at) : null;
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

// A segment that runs jt.sh/heavy.sh, slipway test or slipway chain (optionally behind env vars, timeout or bash), not one that only mentions it (echo, grep).
// Needs "bash <path>" or a path with a slash, so a regex alternative like grep "a|jt.sh" (split on its |) is no call.
const CALLS_GATE_SEG = /^\(?\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:timeout\s+\S+\s+)?(?:(?:bash\s+\S*?|\S*\/)(?:jt|heavy|slipway-test|slipway-chain)\.sh\b|(?:bash\s+)?(?:\S*\/)?slipway(?:\.sh)?\s+(?:test|chain)\b)/;
const callsGate = (cmd) => segmentsOf(cmd).some((s) => CALLS_GATE_SEG.test(s));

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
  t('npm run smoke:browser:local -- --hold', false); t('npm run build && npm run smoke:browser:local -- --build --hold', false); t('npx playwright test --ui', false);
  t('node my-recording.mjs', false); t('npx playwright install chromium', false); t('grep -n "npx playwright test" README.md', false);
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
  // Only the part that calls the chain is left alone: its name elsewhere, and what stands beside it, wait for a turn.
  t("git commit -m 'use slipway chain' && npm run build", true); t('grep -rn "slipway chain" core; npx jest a', true); t('cat core/gate/slipway-chain.sh && npm run lint', true);
  const HEAVY_SH = 'bash ~/.claude/gate/heavy.sh bash -c';
  for (const [c, want] of [
    ["slipway chain 'npm run build' && npm run lint", `slipway chain 'npm run build' && ${HEAVY_SH} 'npm run lint'`],
    ["(cd client && npm run build) && bash ~/.claude/gate/slipway.sh chain 'a b' 2>&1 | tail -3", `(cd client && ${HEAVY_SH} 'npm run build') && bash ~/.claude/gate/slipway.sh chain 'a b' 2>&1 | tail -3`],
  ]) if (wrap(c) !== want) { console.error('FAIL chain part', c, wrap(c)); process.exitCode = 1; }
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
  console.log(process.exitCode ? 'self-test FAIL' : 'self-test ok');
  process.exit(process.exitCode || 0);
}
