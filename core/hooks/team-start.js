#!/usr/bin/env node
// Tells the Slipway app that a batch thread is started, and that it is done (owner 2026-12-23). So its Jobs page shows the
// team while it still reads its issues and has no worktree and no job, and drops the worktrees a finished team leaves
// behind. The end is the report of the batch to the Master (`orchestrate.md`, Report). For show only: it never refuses, never changes the call, and without
// the app, or with an older one, nothing happens. Runs through run-checks.js after role-guard.js, so a refused launch is
// not reported. Self-check: node team-start.selftest.js
'use strict';
const http = require('http');

/** "B70" for a launch whose title or first words name a batch, as the Master writes them; else ''. */
function batchOf(input) {
  const t = (input && input.tool_input) || {};
  const text = (v) => (typeof v === 'string' ? v : '');
  const found = /^\s*batch\s+b(\d{2,5})\b/i.exec(text(t.title)) || /^\s*(?:master\s+)?batch\s+b(\d{2,5})\b/i.exec(text(t.message) || text(t.prompt));
  return found ? `B${found[1]}` : '';
}

/** "B70" for a message that starts with "Report B70: done", or with the free forms batches write ("B70 done:"); else ''. */
function doneOf(input) {
  const { message } = (input && input.tool_input) || {};
  const found = /^\W*(?:report\s+)?(?:batch\s+)?b(\d{2,5})\b\W{0,4}(?:is\s+)?done\b/i.exec(typeof message === 'string' ? message : '');
  return found ? `B${found[1]}` : '';
}

function tell(team, step = 'reading', port = process.env.TESTDECK_PORT || 47123) {
  return new Promise((done) => {
    const body = JSON.stringify({ step, team });
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) };
    const req = http.request({ host: '127.0.0.1', port, path: '/change', method: 'POST', headers, timeout: 1000 }, (res) => { res.resume(); res.on('end', done); res.on('error', done); });
    req.on('timeout', () => req.destroy());
    req.on('error', () => done());
    req.on('close', () => done());
    req.end(body);
  });
}

async function hook(input) {
  const sent = /t3_thread_send$/.test((input && input.tool_name) || '');
  const team = sent ? doneOf(input) : batchOf(input);
  if (team) await tell(team, sent ? 'done' : 'reading');
  return null;
}

module.exports = { batchOf, doneOf, tell, hook };
