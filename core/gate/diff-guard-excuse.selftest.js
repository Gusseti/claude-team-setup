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
});
