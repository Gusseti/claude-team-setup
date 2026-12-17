import test from 'node:test';
import assert from 'node:assert/strict';
import { mask, oneLine } from '../mask.mjs';

// Fake secrets only. Each must disappear from the output.
const SECRETS = [
  ['password=hunter2hunter2', 'hunter2hunter2'],
  ['PASSWD: "correct horse battery"', 'correct horse'],
  ['{"password":"s3cr3t-value","user":"a"}', 's3cr3t-value'],
  ['{"api_key": "abcd1234efgh"}', 'abcd1234efgh'],
  ['export GITHUB_TOKEN=ghx_notrealvalue99', 'notrealvalue99'],
  ['mysql --password hunter2hunter2 -h db', 'hunter2hunter2'],
  ['mysql --password=hunter2hunter2 -h db', 'hunter2hunter2'],
  ["mysql -u root -p'hunter2hunter2' db", 'hunter2hunter2'],
  ['curl -u admin:hunter2hunter2 https://x.test', 'hunter2hunter2'],
  ['Authorization: Bearer abcdef0123456789abcdef', 'abcdef0123456789abcdef'],
  ['Authorization: Basic dXNlcjpwYXNzd29yZA==', 'dXNlcjpwYXNzd29yZA'],
  ['sk-abcdefghijklmnop12345678', 'abcdefghijklmnop12345678'],
  ['sk_live_abcdefgh12345678', 'abcdefgh12345678'],
  ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'abcdefghijklmnopqrstuvwxyz'],
  ['gho_abcdefghijklmnopqrstuvwxyz0123456789', 'abcdefghijklmnopqrstuvwxyz'],
  ['ghu_abcdefghijklmnopqrstuvwxyz0123456789', 'abcdefghijklmnopqrstuvwxyz'],
  ['ghs_abcdefghijklmnopqrstuvwxyz0123456789', 'abcdefghijklmnopqrstuvwxyz'],
  ['github_pat_11ABCDEFG0abcdefghijklmnop_zz', 'abcdefghijklmnop'],
  ['xoxb-123456789012-abcdefghijkl', 'abcdefghijkl'],
  ['AKIA' + 'ABCDEFGHIJKLMNOP', /* in two parts: GitHub refuses a push with a whole key shape */ 'ABCDEFGHIJKLMNOP'],
  ['AIzaSyA1234567890abcdefghijklmnopqrstuv', '1234567890abcdefghijklmnopqrstuv'],
  ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.abcdef123456', 'eyJzdWIiOiJ4In0'],
  ['git clone https://user:hunter2hunter2@example.test/r.git', 'hunter2hunter2'],
  ['-----BEGIN RSA PRIVATE KEY-----\nMIIabc\ndef\n-----END RSA PRIVATE KEY-----', 'MIIabc'],
  ['-----BEGIN PRIVATE KEY-----\nMIIcutoffabc', 'MIIcutoffabc'],
  ['mail jane.doe@example.test now', 'jane.doe@example.test'],
  ['key 3f2a9c4e8b1d7a6f5e0c9b8a7d6e5f4a3b2c1d0e9f8a7b6c', '3f2a9c4e8b1d7a6f5e0c9b8a7d6e5f4a'],
  ['blob qZ8vN3xK0pLm7TgR2yHs9WdFa1BcEu4JiO6Xt5Vk', 'qZ8vN3xK0pLm7TgR2yHs9WdFa1BcEu4J'],
  ['DB_PASS=Winter2026x', 'Winter2026x'],
  ['{"pass":"Winter2026x"}', 'Winter2026x'],
  ['ENCRYPTION_KEY=Winter2026x', 'Winter2026x'],
  ['AccountKey=Winter2026x;Endpoint=y', 'Winter2026x'],
  ['SESSION=Winter2026x', 'Winter2026x'],
  ['passord: Winter2026x', 'Winter2026x'],
  ['the password is Winter2026x', 'Winter2026x'],
  ['curl -d "{\\"password\\":\\"Winter 2026x\\"}" x', '2026x'],
  ['mysql -uroot -pWinter2026x db', 'Winter2026x'],
  ['sshpass -p Winter2026x ssh host', 'Winter2026x'],
  ['redis-cli -h h -a Winter2026x ping', 'Winter2026x'],
  ['curl --user admin:Winter2026x https://x.test', 'Winter2026x'],
  ["curl -u 'admin:Winter 2026x' https://x.test", '2026x'],
  ['Cookie: connect.sid=Winter2026x; theme=dark', 'Winter2026x'],
  ['Set-Cookie: session=Winter2026x', 'Winter2026x'],
  ["-H 'Authorization: ApiKey Winter2026x' https://x.test", 'Winter2026x'],
  ['Authorization: Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'],
  ['password=Win,ter&2026x', '2026x'],
  ['password="Winter 2026x and the rest is cut', '2026x'],
  ['glpat-Winter2026xabc', 'Winter2026x'],
  ['postgres://app:Win/ter2026x@db.test/x', 'ter2026x'],
  ['postgres://app:Win@ter2026x@db.test/x', 'ter2026x'],
  ['**Password:** Winter2026x', 'Winter2026x'],
  ['<password>Winter2026x</password>', 'Winter2026x'],
  ['authorization_code=Winter2026x', 'Winter2026x'],
  ['AUTHORIZATION_HEADER=Winter2026x', 'Winter2026x'],
  ['authorization="Win\\"ter2026x"', 'ter2026x'],
  ['Cookie: a="b"; c=Winter2026x', 'Winter2026x'],
  ['dbPass: Winter2026x', 'Winter2026x'],
  ['docker login -u me -p Winter2026x', 'Winter2026x'],
  ['the password `Winter2026x` works', 'Winter2026x'],
  ['password is: Winter2026x', 'Winter2026x'],
  ['passordet er Winter2026x', 'Winter2026x'],
  ['{\\"password\\":\\"Win\\\\\\"ter2026x\\"}', 'ter2026x'],
];

for (const [input, secret] of SECRETS) {
  test(`hides: ${input.slice(0, 30).replace(/\n/g, ' ')}`, () => {
    assert.ok(!mask(input).includes(secret), mask(input));
    assert.ok(mask(input).includes('***'));
  });
}

test('keeps normal text, paths, UUIDs and a SHA after "commit"', () => {
  const keep = [
    'run the tests in core/office/test and fix the server',
    'open /very/long/path/to/some/deeply/nested/folder/with/many/segments/file.mjs',
    'C--Users-someone--scratch-open-staging-https-github-com-name',
    'id 123e4567-e89b-12d3-a456-426614174000 ok',
    'basic information about the page',
    'max_tokens: 4000',
    'tests 58, pass: 58, fail: 0',
    'bypass: the old way',
    'docker run -p 3306:3306 mysql:8',
    'open http://127.0.0.1:4777/api/day',
    'keyboard: press Enter',
    'mkdir -p dir/sub && ls -p',
    'commit 3f2a9c4e8b1d7a6f5e0c9b8a7d6e5f4a3b2c1d0e done',
  ];
  for (const t of keep) assert.equal(mask(t), t);
});

test('a SHA without the word "commit" is hidden', () => {
  assert.ok(!mask('x 3f2a9c4e8b1d7a6f5e0c9b8a7d6e5f4a3b2c1d0e').includes('3f2a9c4e'));
});

test('oneLine masks before it cuts: a secret over the 160 edge does not leak', () => {
  const text = 'a'.repeat(150) + ' password=hunter2hunter2 tail';
  const out = oneLine(text, 160);
  assert.ok(out.length <= 160);
  assert.ok(!out.includes('hunter2'), out);
  const edge = 'x'.repeat(140) + ' ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4';
  assert.ok(!oneLine(edge, 160).includes('ghp_A1b2'));
});

test('oneLine gives one line of at most 160 characters', () => {
  const out = oneLine('line one\n\n  line   two\t' + 'w '.repeat(300));
  assert.ok(!/\s{2}|\n/.test(out));
  assert.ok(out.length <= 160);
  assert.equal(oneLine(null), '');
});

test('linear time on long hostile input', () => {
  const inputs = ['a'.repeat(2e6), 'password='.repeat(3e5), '-'.repeat(2e6), 'a-'.repeat(1e6), 'x@'.repeat(1e6), '-----BEGIN PRIVATE KEY-----'.repeat(1e5)];
  const t0 = performance.now();
  for (const s of inputs) oneLine(s);
  assert.ok(performance.now() - t0 < 1500, `took ${performance.now() - t0} ms`);
});
