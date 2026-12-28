// The runner for every tool without one of its own (see runner.mjs): the project names the command in TEAM_TEST_CMD, and
// its exit code says whether it passed. It runs from the top of the worktree with bash. File names and options given to
// `slipway test` go behind it; without them it runs as it is written. SLIPWAY_WORKERS is how many workers it was given.
export default {
  tool: 'command',
  used: (ctx) => !!ctx.cfg('TEAM_TEST_CMD'),
  plan(ctx) {
    const cmd = ctx.cfg('TEAM_TEST_CMD');
    const more = [...ctx.args.map((a) => (a.startsWith('-') ? a : ctx.file(a) ?? a)), ...ctx.rest];
    return {
      label: cmd,
      command: [cmd, ...more].join(' '),
      steps: [{ cwd: ctx.top, argv: ['bash', '-c', more.length ? `${cmd} "$@"` : cmd, 'slipway', ...more] }],
      notes: [more.length ? `TEAM_TEST_CMD with what you named: ${cmd} ${more.join(' ')}` : `TEAM_TEST_CMD runs as it is written, for everything: ${cmd}`],
    };
  },
  workers: () => ({}),
  read: () => null,
};
