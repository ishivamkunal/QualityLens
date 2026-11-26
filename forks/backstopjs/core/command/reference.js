'use strict';
const path = require('node:path');
const fs = require('fs-extra');
const createBitmaps = require('../util/createBitmaps');
const engineErrors = require('../util/engineErrors');
const { shouldRunDocker, runDocker } = require('../util/runDocker');
const { update } = require('../qualitylens/baselines');
module.exports = {
  execute(config) {
    if (shouldRunDocker(config)) return runDocker(config, 'reference');
    return update(path.resolve(config.projectPath, config.bitmaps_reference), async stage => {
      const source = typeof config.args.config === 'object' ? config.args.config : require(config.backstopConfigFileName);
      const isolated = { ...config, args: { ...config.args, config: { ...source, paths: { ...source.paths, bitmaps_reference: stage } } }, bitmaps_reference: stage };
      if (!config.args.filter && !config.args.i) await fs.emptyDir(stage);
      await createBitmaps(isolated, true);
      await engineErrors(isolated);
    }, { action: 'reference' });
  }
};
