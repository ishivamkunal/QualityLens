'use strict';
// Shared native algorithm yields to lazy-load and scroll-reveal observers.
const scrollLazy = require('backstopjs/core/qualitylens/lazy-load');
const { DEFAULTS } = require('./defaults');

module.exports = (page, options = {}) =>
  scrollLazy(page, {
    timeout: options.timeout || DEFAULTS.lazyLoadTimeoutMs,
    dwellMs: options.dwellMs || 200,
  });
