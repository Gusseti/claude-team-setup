// A vitest reporter that runner-vitest.mjs adds: it holds every project of the run to the workers the run was given
// (SLIPWAY_WORKERS). It runs after the config is read, so a smaller number of the project, and fileParallelism: false,
// stay, and a larger one in the config, on the command line or in VITEST_MAX_WORKERS does not.
export default class {
  onInit(vitest) {
    const most = Number(process.env.SLIPWAY_WORKERS);
    if (!(most > 0)) return;
    for (const config of [vitest.config, ...(vitest.projects ?? []).map((p) => p.config)]) config.maxWorkers = Math.min(Number(config.maxWorkers) || most, most);
  }
}
