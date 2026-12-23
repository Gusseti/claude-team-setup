#!/usr/bin/env node
'use strict';
const http = require('http');
const { batchOf, doneOf, tell, hook } = require('./team-start.js');
let bad = 0;
const ok = (name, pass) => { if (!pass) { bad++; console.log(`FAIL ${name}`); } };
const of = (tool_input) => batchOf({ tool_input });

ok('the title', of({ title: 'Batch B70: #1 #2 lists', message: 'x' }) === 'B70');
ok('the first words of the message', of({ message: 'Master batch B1144. Take these issues' }) === 'B1144');
ok('a batch named later is no start', of({ title: 'Clean the disk', message: 'After batch B70 is done' }) === '');
ok('no input', batchOf(undefined) === '' && of({ title: 5 }) === '');

const done = (message) => doneOf({ tool_input: { message } });
for (const text of ['Report B70: done\nPR: #1 merged', '**Report B70: done**', 'Report B70: done. All is merged', 'B70 done: #5 landed', 'Batch B70 is done: all merged', 'Report B70: DONE']) {
  ok(`done: ${text}`, done(text) === 'B70');
}
for (const text of ['Report B70: blocked', 'B70, one question. After the review is done', 'B70: not done yet', 'The work of B70 is done', 'Report CORE: done', '']) {
  ok(`not done: ${text}`, done(text) === '');
}

const got = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => { got.push(`${req.method} ${req.url} ${body}`); res.end('{}'); });
});
server.listen(0, '127.0.0.1', async () => {
  const { port } = server.address();
  process.env.TESTDECK_PORT = String(port);
  ok('it never answers the call', (await hook({ tool_input: { title: 'Batch B70: x' } })) === null);
  await hook({ tool_input: { title: 'Something else' } });
  ok('one report, of the batch', got.length === 1 && got[0] === 'POST /change {"step":"reading","team":"B70"}');
  const send = (message) => hook({ tool_name: 'mcp__t3-code__t3_thread_send', tool_input: { message } });
  ok('nor the message', (await send('Report B70: done')) === null);
  await send('Batch B70: go on');
  ok('one report of the end', got.length === 2 && got[1] === 'POST /change {"step":"done","team":"B70"}');
  server.closeAllConnections();
  server.close(async () => {
    await tell('B70', 'done', port);
    console.log(bad ? `team-start selftest: ${bad} failed` : 'team-start selftest: all passed');
    process.exit(bad ? 1 : 0);
  });
});
