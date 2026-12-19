// testdeck-runner.js: the jest runner jt.sh passes when Testdeck can change a run's worker count (`/workers`).
// Jest's own runner starts a fixed number of workers and keeps it to the end, so a run that started on a busy PC stayed
// small after the PC came free (owner 2026-12-19). This one asks Testdeck every second and a half how many workers it
// may use, starts a worker when the number goes up and ends one between two test files when it goes down. A test file
// runs exactly as in jest's own runner: same worker code, same arguments, and a JEST_WORKER_ID no other live worker has.
// No answer from Testdeck keeps the last number.
'use strict';
const http = require('http');
const path = require('path');
const jestRunner = require.resolve('jest-runner', { paths: [require.resolve('jest', { paths: [process.cwd()] }), process.cwd()] });
const near = (name) => require(require.resolve(name, { paths: [jestRunner] }));
const Base = (() => { const m = require(jestRunner); return m.default || m; })();
const { Worker } = near('jest-worker');
const Emittery = (() => { const m = near('emittery'); return m.default || m; })();

const ASK_MS = 1500;
const ticket = Number(process.env.TD_TICKET) || 0;
const port = Number(process.env.TESTDECK_PORT) || 47123;

// The worker count Testdeck gives this run now; undefined when it does not answer.
const askWorkers = (left, busy) => new Promise((resolve) => {
  if (!ticket) { resolve(undefined); return; }
  const body = JSON.stringify({ ticket, left, busy });
  const req = http.request({ host: '127.0.0.1', port, path: '/workers', method: 'POST', timeout: 3000, agent: false, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (d) => { text += d; });
    res.on('end', () => { try { const n = JSON.parse(text).workers; resolve(Number.isInteger(n) && n > 0 ? n : undefined); } catch { resolve(undefined); } });
    res.on('error', () => resolve(undefined));
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => resolve(undefined));
  req.end(body);
});

class TestdeckRunner extends Base {
  #events = new Emittery();

  on(name, listener) {
    const off = [super.on(name, listener), this.#events.on(name, listener)];
    return () => off.forEach((f) => f());
  }

  async runTests(tests, watcher, options) {
    if (options.serial || tests.length < 2) return super.runTests(tests, watcher, options);
    const config = this._globalConfig;
    const resolvers = new Map();
    for (const { context } of tests) {
      if (!resolvers.has(context.config.id)) resolvers.set(context.config.id, { config: context.config, serializableModuleMap: context.moduleMap.toJSON() });
    }
    const color = process.stdout.isTTY ? { FORCE_COLOR: '1' } : {};
    const newWorker = (id) => {
      const w = new Worker(path.join(path.dirname(jestRunner), 'testWorker'), {
        enableWorkerThreads: config.workerThreads,
        exposedMethods: ['worker'],
        // Each worker is a pool of one, which would call itself worker 1; tests build database names from the id.
        forkOptions: { serialization: 'json', stdio: 'pipe', env: { ...process.env, ...color, JEST_WORKER_ID: String(id) } },
        idleMemoryLimit: typeof config.workerIdleMemoryLimit === 'number' ? config.workerIdleMemoryLimit : undefined,
        maxRetries: 3,
        numWorkers: 1,
        setupArgs: [{ serializableResolvers: [...resolvers.values()] }],
        workerGracefulExitTimeout: config.workerGracefulExitTimeout,
      });
      if (w.getStdout()) w.getStdout().pipe(process.stdout);
      if (w.getStderr()) w.getStderr().pipe(process.stderr);
      return w;
    };

    const queue = [...tests];
    const running = new Map(); // worker id -> its loop
    let allowed = Math.max(1, config.maxWorkers);
    let most = 0;
    let stopped = false;
    let forced = false;
    let finish;
    let fail;
    const done = new Promise((resolve, reject) => { finish = resolve; fail = reject; });

    const runOne = async (worker, test) => {
      try {
        if (watcher.isInterrupted()) throw new Error();
        await this.#events.emit('test-file-start', [test]);
        const promise = worker.worker({
          config: test.context.config,
          context: {
            ...this._context,
            changedFiles: this._context.changedFiles && [...this._context.changedFiles],
            sourcesRelatedToTestsInChangedFiles: this._context.sourcesRelatedToTestsInChangedFiles && [...this._context.sourcesRelatedToTestsInChangedFiles],
          },
          globalConfig: config,
          path: test.path,
        });
        if (promise.UNSTABLE_onCustomMessage) promise.UNSTABLE_onCustomMessage(([event, payload]) => this.#events.emit(event, payload));
        const result = await promise;
        await this.#events.emit('test-file-success', [test, result]);
      } catch (error) {
        await this.#events.emit('test-file-failure', [test, error]);
      }
    };
    const loop = async (id) => {
      const worker = newWorker(id);
      try {
        while (queue.length && !stopped && running.size <= allowed) await runOne(worker, queue.shift());
      } finally {
        // Free for the next one at once: ending a process takes a moment.
        running.delete(id);
        ending.add(id);
        const { forceExited } = await worker.end();
        ending.delete(id);
        forced ||= forceExited;
      }
    };
    const ending = new Set();
    const fill = () => {
      while (!stopped && queue.length && running.size < allowed) {
        let id = 1;
        while (running.has(id) || ending.has(id)) id += 1;
        const p = loop(id);
        running.set(id, p);
        most = Math.max(most, running.size);
        p.then(() => { fill(); if (!running.size && !ending.size) finish(); }, fail);
      }
    };
    watcher.on('change', (state) => { if (state.interrupted) { stopped = true; finish(); } });

    let timer;
    let asking = true;
    const ask = async () => {
      const n = await askWorkers(queue.length + running.size, running.size);
      if (!asking) return;
      if (n !== undefined && n !== allowed) { allowed = n; fill(); }
      timer = setTimeout(ask, ASK_MS);
    };
    fill();
    ask();
    try {
      await done;
      await Promise.allSettled([...running.values()]);
    } finally {
      asking = false;
      clearTimeout(timer);
    }
    process.stderr.write(`testdeck: workers ${Math.max(1, config.maxWorkers)} at the start, ${most} at most\n`);
    if (forced) console.error('A worker process has failed to exit gracefully and has been force exited. This is likely caused by tests leaking due to improper teardown. Try running with --detectOpenHandles to find leaks. Active timers can also cause this, ensure that .unref() was called on them.');
  }
}

module.exports = TestdeckRunner;
