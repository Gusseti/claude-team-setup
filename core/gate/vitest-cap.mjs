// A vitest reporter that runner-vitest.mjs adds: it holds every project of the run to the workers the run was given
// (SLIPWAY_WORKERS). It runs after the config is read, so a smaller number of the project, and fileParallelism: false,
// stay, and a larger one in the config, on the command line or in VITEST_MAX_WORKERS does not.
// Vitest 2 sizes its pool from minWorkers and poolOptions too, and ends with an error when its smallest number is above
// its largest, so both are held.
export default class {
  onInit(vitest) {
    const most = Number(process.env.SLIPWAY_WORKERS);
    if (!(most > 0)) return;
    for (const config of [vitest.config, ...(vitest.projects ?? []).map((p) => p.config)]) {
      config.maxWorkers = Math.min(Number(config.maxWorkers) || most, most);
      config.minWorkers = Math.min(Number(config.minWorkers) || 1, config.maxWorkers);
      for (const [pool, kind] of [['forks', 'Forks'], ['vmForks', 'Forks'], ['threads', 'Threads'], ['vmThreads', 'Threads']]) {
        const own = config.poolOptions?.[pool];
        if (!own) continue;
        if (own[`max${kind}`]) own[`max${kind}`] = Math.min(Number(own[`max${kind}`]) || most, config.maxWorkers);
        if (own[`min${kind}`]) own[`min${kind}`] = Math.min(Number(own[`min${kind}`]) || 1, own[`max${kind}`] ?? config.maxWorkers);
      }
    }
  }
}
