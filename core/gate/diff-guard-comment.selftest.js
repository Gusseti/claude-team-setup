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

  const lines = (...l) => `${l.join('\n')}\n`;
  pr({
    'next-env.d.ts': lines('/// <reference types="vite/client" />', '/// <reference path="./.next/types/routes.d.ts" />'),
    'tool.py': lines('#!/usr/bin/env python3', '# /// script', '# requires-python = ">=3.11"', '# dependencies = [', '#   "rich",', '# ]', '#', '# [tool.uv]', '# exclude-newer = "2024-01-01T00:00:00Z"', '# ///', 'import rich'),
    'src/a.mjs': lines(
      '/** @param {Row} row */', 'export const a = (row) => row;',
      '/** @typedef {{ id: number }} Row */',
      '/**', ' * @type {{', ' *   id: number,', ' *   name: string,', ' * }}', ' */', 'export let b;',
      '/**', ' * @template T', ' * @param {T[]} [items=[]]', ' * @returns {T}', ' */', 'export const c = (items) => items[0];',
    ),
    'src/lib.rs': lines('fn f(p: *const u8) -> u8 {', '    // SAFETY: the pointer comes from a live slice', '    unsafe { *p }', '}'),
  });
  assert.doesNotMatch(green(), /^COMMENT/m);

  const orders = [
    { 'src/env.test.js': lines('/**', ' * @jest-environment <rootDir>/support/env.js', ' * @jest-environment-options {"url": "http://localhost/"}', ' */', 'export const a = 1;') },
    { 'src/p.jsx': lines('// prettier-ignore-attribute (mouseover|click)', 'export const p = 1;') },
    { 'src/e.js': lines('// eslint-enable -- the block above needs the console', '/* eslint-enable no-console, no-alert -- the block above needs both */', 'export const e = 1;') },
    { 'fmt.py': lines('x = [1,2]  # fmt: skip  # noqa', 'y = [3,4]  # fmt: skip  # noqa: E231, E501  # type: ignore[misc]') },
  ];
  for (const files of orders) {
    pr(files);
    assert.doesNotMatch(green(), /^COMMENT/m);
  }
  pr({
    'src/env.test.js': lines('// @jest-environment jsdom and then we loop over the rows', 'export const a = 1;'),
    'src/p.jsx': lines('// prettier-ignore-attribute (this loops over the rows)', 'export const p = 1;'),
    'src/e.js': lines('// eslint-enable -- off for now', 'export const e = 1;'),
    'fmt.py': lines('x = [1,2]  # fmt: skip  # this loops over the rows'),
  });
  red([/^COMMENT src\/env\.test\.js:1:/m, /^COMMENT src\/p\.jsx:1:/m, /^COMMENT src\/e\.js:1:/m, /^COMMENT fmt\.py:1:/m]);

  pr({
    'tool.py': lines('# /// script', '# this loops over the rows', '# ///', 'x = 1'),
    'open.py': lines('# /// script', '# dependencies = []', 'x = 1'),
    'src/a.mjs': lines('/** @param {Row} row the row that we loop over */', 'export const a = (row) => row;'),
    'src/a.ts': lines('export const a = 1;', '/** @param {Row} row */', 'export const b = 2;'),
    'src/b.js': lines('// <reference types="x" />', 'export const b = 1;'),
  });
  red([/^COMMENT tool\.py:1: 3 added comment lines/m, /^COMMENT open\.py:1: 2 added comment lines/m, /^COMMENT src\/a\.mjs:1:/m, /^COMMENT src\/a\.ts:2:/m, /^COMMENT src\/b\.js:1:/m]);
});
