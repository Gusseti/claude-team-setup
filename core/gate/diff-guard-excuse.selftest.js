const assert = require('node:assert');
const { run } = require('./diff-guard-fixture.js');

run('diff-guard-excuse.selftest', { 'a.js': 'const a = 1;\n' }, ({ pr, red, green }) => {
  const words = ['for now', 'workaround', 'temporary', 'TODO', 'FIXME', 'hack', 'out of scope', 'pre-existing', 'good enough'];
  pr({ 'a.js': words.map((w, i) => `// why: the server needs it ${w}\nconst a${i} = ${i};\n`).join('') });
  const out = red([]);
  words.forEach((w, i) => assert.match(out, new RegExp(`^COMMENT-WHY a\\.js:${i * 2 + 1}: a why: line with an excuse \\("${w}"\\)`, 'm'), w));

  pr({ 'a.js': `// why:\nconst b = 1;\n// why: needed\nconst c = 1;\n// why: ${'the bank says so '.repeat(8)}\nconst d = 1;\n// why: the bank says so\n// why: and so does the tax office\nconst e = 1;\n` });
  red([/a\.js:1: a why: line without a reason/, /a\.js:3: a why: line without a reason/, /a\.js:5: a why: line of \d+ characters, at most 120/, /a\.js:8: why: is one line/]);

  pr({ 'a.js': '// why: the hackathon page is served from this path\nconst a = 1;\n' });
  green();

  const variants = ['WORK AROUND', 'workarounds', 'out-of-scope', 'hacks', 'hacky', 'TODOs', 'FIXMEs'];
  pr({ 'a.js': variants.map((w, i) => `// why: the server needs it ${w}\nconst a${i} = ${i};\n`).join('') });
  const close = red([]);
  variants.forEach((w, i) => assert.match(close, new RegExp(`^COMMENT-WHY a\\.js:${i * 2 + 1}: a why: line with an excuse \\("${w}"\\)`, 'm'), w));

  const spaced = (list) => list.map((c, i) => `${c}\nconst a${i} = ${i};\n`).join('');
  const free = [
    '// prettier-ignore this loops over the items for now',
    '// eslint-enable loops over the rows',
    '// noinspection loops the rows',
    '// cspell: loops the rows',
    '// @ts-ignore TODO fix later',
    '// Copyright 2024 we loop over the items here for now, TODO',
    '// licensed to loop over rows',
    '/** @type {Row} */ // @ts-check loops over the rows',
  ];
  pr({ 'b.js': spaced(free), 'c.js': 'switch (z) {\n  case 1:// loops over the rows\n}\n' });
  const words2 = red([/^COMMENT c\.js:2: an added comment \("loops over the rows"\)/m]);
  free.forEach((c, i) => assert.match(words2, new RegExp(`^COMMENT b\\.js:${i * 2 + 1}: an added comment`, 'm'), c));

  pr({
    'b.js': spaced([
      '// prettier-ignore', '/* eslint-enable no-console, @next/next/no-img-element */', '// noinspection JSUnusedGlobalSymbols,JSCheckFunctionSignatures',
      '// cspell:words todo hacks', '// cspell:disable-next-line', '// @ts-ignore the package has no types', '// @ts-check',
      '// Copyright (c) 2024 The Authors', '// Licensed under the Apache License, Version 2.0', '// licensed under MIT',
      '/* Licensed to the Apache Software Foundation (ASF) under one */', '/** @type {import("./todo").Todo} */', '/* global todo */',
    ]),
    'c.js': 'const u = <a>see https://x.example and file://y</a>;\n',
  });
  green();
});
