'use strict';
// Selected, hash-checked approvals and version restoration are native engine commands.
module.exports = { execute: config => require('../qualitylens/baselines').approve(config) };
