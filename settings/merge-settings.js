// merge-settings.js <template> <settings.json> <apply|dry|check> [backup dir]: merges the team template into a Claude Code
// settings.json (owner 2026-11-29: settings.json comes from this repository). Called by install.sh.
//   hooks: every entry of the template is added, or changed to the template's form when the same script stands there in
//          another one. An entry of a script of this setup that the template does not have at that event and matcher is
//          taken out; entries of the machine's own stay. So is an entry of a script named in `removedHooks`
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

// hooks. An entry is known by its script under .claude/hooks/ and the words after it, in either form (`command` alone, or with `args`).
const bs = String.fromCharCode(92);
const words = h => [h.command, ...(h.args || [])].join(' ');
const key = h => { const x = words(h).split(bs).join('/'); const i = x.indexOf('/.claude/hooks/'); return i < 0 ? x : 'hooks:' + x.slice(i + 15).replace(/["']/g, '').trim(); };
const script = h => key(h).split(/\s+/)[0];
const home = require('os').homedir().split(bs).join('/');
if (!isObj(cur.hooks)) cur.hooks = {};
const wanted = new Map(), ours = new Set();
for (const [ev, groups] of Object.entries(t.hooks || {})) for (const g of groups) for (const h of (g.hooks || [])) {
  if (h.args) h.args = h.args.map(a => a.replace('$HOME', home));
  wanted.set([ev, g.matcher || '', key(h)].join('|'), h);
  ours.add(script(h));
  // The checks run-checks.js runs: a single entry of one would run it a second time.
  if (script(h) === 'hooks:run-checks.js') for (const n of key(h).split(/\s+/).slice(1)) ours.add('hooks:' + n);
}
// An entry of our scripts stays only where the template has it, and in the template's form.
for (const [ev, groups] of Object.entries(cur.hooks)) for (const x of groups) {
  x.hooks = (x.hooks || []).flatMap(o => {
    if (!ours.has(script(o))) return [o];
    const id = [ev, x.matcher || '', key(o)].join('|'), h = wanted.get(id), at = ev + ' [' + (x.matcher || '') + '] ' + words(o);
    if (!h) { changes.push('remove hook ' + at + ' (not in the template)'); return []; }
    wanted.delete(id);
    if (!same(o, h)) changes.push('change hook ' + at);
    return [h];
  });
}
for (const [id, h] of wanted) {
  const [ev, ...rest] = id.split('|'), matcher = rest.slice(0, -1).join('|');
  cur.hooks[ev] = cur.hooks[ev] || [];
  let dst = cur.hooks[ev].find(x => (x.matcher || '') === matcher);
  if (!dst) { dst = matcher ? { matcher, hooks: [] } : { hooks: [] }; cur.hooks[ev].push(dst); }
  dst.hooks.push(h); changes.push('hook ' + ev + ' [' + matcher + '] ' + words(h));
}

// hooks this setup no longer has: their file is gone, so a left entry would fail on every event.
for (const [ev, groups] of Object.entries(cur.hooks)) {
  for (const x of groups) x.hooks = (x.hooks || []).filter(o => { const gone = (t.removedHooks || []).some(n => key(o) === 'hooks:' + n); if (gone) changes.push('remove hook ' + ev + ' [' + (x.matcher || '') + '] ' + words(o) + ' (no longer part of the setup)'); return !gone; });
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
