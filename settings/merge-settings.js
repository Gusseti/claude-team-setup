// merge-settings.js <template> <settings.json> <apply|dry|check> [backup dir]: merges the team template into a Claude Code
// settings.json (owner 2026-11-29: settings.json comes from this repository). Called by install.sh.
//   hooks: every entry of the template that is missing is added (same command, or the same script name under .../hooks/,
//          counts as present); entries of the machine's own stay. A template entry `run-checks.js a.js b.js` replaces the
//          single entries of a.js and b.js under the same event and matcher. An entry of a script named in `removedHooks`
//          (a hook this setup no longer has) is taken out.
//   enabledPlugins, extraKnownMarketplaces and each key of "settings": the values the template names are set; for an
//          object value only its named entries, so a machine's own entries (a local marketplace, another plugin) stay.
//   Every other key (theme, notifications, autoMode, ...) is left as the machine has it.
// apply writes (backup first, then a temp file renamed over the target); dry prints what apply would change; check prints
// one line per difference and nothing when the file matches. Exit 3: the target is not valid JSON (it is not touched).
'use strict';
const fs = require('fs');
const path = require('path');
const [tpl, target, mode, bk] = process.argv.slice(2);
const t = JSON.parse(fs.readFileSync(tpl, 'utf8'));
let cur = {};
if (fs.existsSync(target)) {
  try { cur = JSON.parse(fs.readFileSync(target, 'utf8')); } catch (e) {
    console.error('install: settings.json is not valid JSON; not touching it'); process.exit(3);
  }
}
const changes = [];
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// hooks
const bs = String.fromCharCode(92);
const key = c => { const x = String(c).split(bs).join('/'); const i = x.indexOf('/hooks/'); return i < 0 ? x : 'hooks:' + x.slice(i + 7).replace(/["']/g, '').trim(); };
if (!isObj(cur.hooks)) cur.hooks = {};
const have = new Set();
for (const [ev, groups] of Object.entries(cur.hooks)) for (const g of groups) for (const h of (g.hooks || [])) have.add(ev + '|' + (g.matcher || '') + '|' + key(h.command));
for (const [ev, groups] of Object.entries(t.hooks || {})) {
  for (const g of groups) {
    const fresh = (g.hooks || []).filter(h => !have.has(ev + '|' + (g.matcher || '') + '|' + key(h.command)));
    if (!fresh.length) continue;
    cur.hooks[ev] = cur.hooks[ev] || [];
    let dst = cur.hooks[ev].find(x => x.matcher === g.matcher);
    if (!dst) { dst = Object.assign({}, g, { hooks: [] }); cur.hooks[ev].push(dst); }
    for (const h of fresh) { dst.hooks.push(h); have.add(ev + '|' + (g.matcher || '') + '|' + key(h.command)); changes.push('hook ' + ev + ' [' + (g.matcher || '') + '] ' + h.command); }
  }
}

// run-checks.js runs the named checks in one process: their single entries would run them a second time.
for (const [ev, groups] of Object.entries(t.hooks || {})) for (const g of groups) for (const h of (g.hooks || [])) {
  const [first, ...names] = key(h.command).split(/\s+/);
  if (first !== 'hooks:run-checks.js') continue;
  for (const x of cur.hooks[ev] || []) {
    if ((x.matcher || '') !== (g.matcher || '')) continue;
    x.hooks = (x.hooks || []).filter(o => { const old = names.some(n => key(o.command) === 'hooks:' + n); if (old) changes.push('remove hook ' + ev + ' [' + (g.matcher || '') + '] ' + o.command + ' (run-checks.js runs it)'); return !old; });
  }
}

// hooks this setup no longer has: their file is gone, so a left entry would fail on every event.
for (const [ev, groups] of Object.entries(cur.hooks)) {
  for (const x of groups) x.hooks = (x.hooks || []).filter(o => { const gone = (t.removedHooks || []).some(n => key(o.command) === 'hooks:' + n); if (gone) changes.push('remove hook ' + ev + ' [' + (x.matcher || '') + '] ' + o.command + ' (no longer part of the setup)'); return !gone; });
  cur.hooks[ev] = groups.filter(x => x.hooks.length);
  if (!cur.hooks[ev].length) delete cur.hooks[ev];
}

// team values
const team = Object.assign({ enabledPlugins: t.enabledPlugins, extraKnownMarketplaces: t.extraKnownMarketplaces }, t.settings || {});
for (const [k, v] of Object.entries(team)) {
  if (v === undefined) continue;
  if (isObj(v)) {
    if (!isObj(cur[k])) cur[k] = {};
    for (const [s, sv] of Object.entries(v)) if (!same(cur[k][s], sv)) { cur[k][s] = sv; changes.push('set ' + k + '.' + s + ' = ' + JSON.stringify(sv)); }
  } else if (!same(cur[k], v)) { cur[k] = v; changes.push('set ' + k + ' = ' + JSON.stringify(v)); }
}

if (mode === 'check') { for (const c of changes) console.log('settings settings.json: ' + c); process.exit(0); }
if (!changes.length) { console.log('settings: nothing to add, settings.json already has every team hook and value'); process.exit(0); }
console.log((mode === 'apply' ? 'settings: merged ' : 'settings: would merge ') + changes.length + ' change' + (changes.length === 1 ? '' : 's') + ' into settings.json');
for (const c of changes) console.log('          + ' + c);
if (mode !== 'apply') process.exit(0);
if (fs.existsSync(target) && bk) { fs.mkdirSync(bk, { recursive: true }); fs.copyFileSync(target, path.join(bk, 'settings.json')); }
const tmp = target + '.new.' + process.pid;
fs.writeFileSync(tmp, JSON.stringify(cur, null, 2) + '\n');
fs.renameSync(tmp, target);
