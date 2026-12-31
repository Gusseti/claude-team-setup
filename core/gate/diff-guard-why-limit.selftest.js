const { run } = require('./diff-guard-fixture.js');

const whys = (n) => Array.from({ length: n }, (_, i) => `// why: the bank names field ${i} this way\nconst a${i} = ${i};\n`).join('');

run('diff-guard-why-limit.selftest', { 'a.js': 'const z = 1;\n' }, ({ pr, red, green }) => {
  pr({ 'a.js': whys(3), 'b.js': whys(3) });
  red([/^COMMENT-LIMIT b\.js:5: 6 added why: lines in this PR, more than 5 are not allowed$/m]);
  pr({ 'a.js': whys(3), 'b.js': whys(2) });
  green();
});
