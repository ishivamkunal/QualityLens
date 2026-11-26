'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { runtimeConfigPath } = require('../../../src/utils/project-paths');

// Resolve secrets only in the capture process, never in generated JSON/reports.
module.exports = (scenario, viewport, isReference) => {
  const config = JSON.parse(fs.readFileSync(runtimeConfigPath(), 'utf8'));
  if (isReference ? config.shieldApplyToReference === false : config.shieldApplyToTest === false) return {};
  const prefix = isReference && process.env.SHIELD_REF_USER ? 'SHIELD_REF' : 'SHIELD';
  const username = process.env[prefix + '_USER'];
  if (!username) return {};
  const origin = new URL(isReference ? (scenario.referenceUrl || scenario.url) : scenario.url).origin;
  return { httpCredentials: { username, password: process.env[prefix + '_PASS'] || '', origin } };
};
