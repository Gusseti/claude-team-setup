const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run } = require('./diff-guard-fixture.js');

run('diff-guard-comment.selftest', { 'src/a.ts': 'export const a = 1;\n' }, ({ pr, red, green, fwd, env }) => {
  pr({
    'src/a.ts': 'export const a = 1;\n// loops over the items\nexport const b = 2; // the second one\n/**\n * Adds.\n */\nexport const c = 3;\n',
    'src/b.tsx': 'export const B = () => (\n  <div>\n    <p>Don\'t stop</p>\n    {/* the list */}\n  </div>\n);\n',
  });
  const out = red([/^COMMENT src\/a\.ts:2: an added comment \("loops over the items"\)/m, /^COMMENT src\/a\.ts:3: an added comment \("the second one"\)/m, /^COMMENT src\/a\.ts:4: 3 added comment lines/m, /^COMMENT src\/b\.tsx:4: an added comment \("the list"\)/m]);
  assert.match(out, /diff-guard: FAIL, 4 findings/);

  const home = fwd('gate');
  fs.mkdirSync(home);
  for (const f of ['check-receipt.sh', 'config.sh', 'config.mjs', 'diff-guard.mjs', 'source-scan.mjs', 'test-proof.mjs', 'nap.sh', 'kill-tree.sh', 'checks.mjs']) {
    if (fs.existsSync(path.join(__dirname, f))) fs.copyFileSync(path.join(__dirname, f), `${home}/${f}`);
  }
  fs.mkdirSync(fwd('bin'));
  fs.writeFileSync(fwd('bin/gh'), '#!/usr/bin/env bash\ncase "$*" in *headRefOid*) git rev-parse HEAD ;; esac\n', { mode: 0o755 });
  const receipt = (...args) => {
    const r = spawnSync('bash', ['-c', 'export PATH="$(cd "$0" && pwd):$PATH"; exec bash "$@"', fwd('bin'), `${home}/check-receipt.sh`, ...args], { cwd: fwd('repo'), encoding: 'utf8', env });
    return { rc: r.status, out: r.stdout + r.stderr };
  };
  for (const args of [['--quick', '5'], ['--dry-run', '--all', '5', 'echo never']]) {
    const r = receipt(...args);
    assert.strictEqual(r.rc, 1, r.out);
    assert.match(r.out, /^COMMENT src\/a\.ts:2: /m, `check-receipt.sh ${args[0]} names file and line`);
    if (args.length > 2) assert.match(r.out, /^ {2}- COMMENT src\/a\.ts:2: [\s\S]*/m);
    assert.doesNotMatch(r.out, /never\n/);
  }

  pr({
    'src/a.ts': [
      '// SPDX-License-Identifier: MIT',
      'export const a = 1;',
      '// prettier-ignore',
      '/* webpackChunkName: "rows" */',
      '// @ts-expect-error the types of the package are wrong',
      '/* global window, document */',
      '/** @type {import("next").NextConfig} */',
      'const url = "http://x/*y*/"; const re = /\\/\\/ not one/; const t = `a // ${url} /* b */`;',
      '// why: the bank rejects a second post within one second',
      'const half = 1 / 2 / 3; const s = \'// no\';',
      '',
    ].join('\n'),
    'bin/run.mjs': '#!/usr/bin/env node\nexport default 1;\n',
    'src/b.tsx': 'export const B = () => <div>\n  <a href="http://x">http://x</a>\n  <br />\n</div>;\n',
  });
  assert.doesNotMatch(green(), /^COMMENT/m);
});
