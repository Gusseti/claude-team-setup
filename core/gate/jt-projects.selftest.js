// Self-check for jt-projects.js: node jt-projects.selftest.js (no jest needed: a stand-in glob matcher).
const assert = require('assert');
const { owners } = require('./jt-projects');

// Stand-in for picomatch: "**/<dir>/**/<anything>" matches a path that has /<dir>/ in it.
const glob = (g) => { const dir = g.split('/')[1]; return (f) => f.includes('/' + dir + '/'); };
const projects = [
  { displayName: 'alpha', testMatch: ['**/alpha/**/*.test.js'] },
  { displayName: { name: 'beta', color: 'blue' }, testMatch: ['**/beta/**/*.test.js'] },
  { displayName: 'both', testMatch: ['**/shared/**/*.test.js'] },
  { displayName: 'regex', testRegex: 'gamma[\\\\/].+\\.test\\.ts$' },
  { testMatch: ['**/nameless/**/*.test.js'] },
];
const R = '/w/tests';
assert.deepStrictEqual(owners(projects, R, [`${R}/alpha/a.test.js`], glob), ['alpha']);
assert.deepStrictEqual(owners(projects, R, [`${R}/alpha/a.test.js`, `${R}/beta/b.test.js`], glob), ['alpha', 'beta'], 'a name inside displayName');
assert.deepStrictEqual(owners(projects, R, [`${R}/gamma/c.test.ts`], glob), ['regex'], 'testRegex');
assert.strictEqual(owners(projects, R, [`${R}/alpha/a.test.js`, `${R}/elsewhere/x.test.js`], glob), null, 'a file without an owner: no selection');
assert.strictEqual(owners(projects, R, [`${R}/nameless/n.test.js`], glob), null, 'an owner without a name: no selection');
// A file two projects match selects both, so it runs wherever jest would run it.
const two = [{ displayName: 'one', testMatch: ['**/x/**'] }, { displayName: 'two', testMatch: ['**/x/**'] }];
assert.deepStrictEqual(owners(two, R, [`${R}/x/t.test.js`], glob), ['one', 'two']);
// Files found by a path pattern: one that no project owns is left out, one with a nameless owner still stops the selection.
assert.deepStrictEqual(owners(projects, R, [], glob, [`${R}/alpha/a.test.js`, `${R}/alpha-notes/readme.md`]), ['alpha'], 'a found file without an owner is left out');
assert.strictEqual(owners(projects, R, [], glob, [`${R}/alpha/a.test.js`, `${R}/nameless/n.test.js`]), null, 'a found file with a nameless owner');
assert.strictEqual(owners(projects, R, [`${R}/elsewhere/x.test.js`], glob, [`${R}/elsewhere/x.test.js`]), null, 'a given file without an owner, found by a pattern too');
console.log('jt-projects selftest: ok');
