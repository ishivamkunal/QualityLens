'use strict';
// Shared native algorithm yields to lazy-load and scroll-reveal observers.
const scrollLazy = require('backstopjs/core/qualitylens/lazy-load');
module.exports = page => scrollLazy(page, { timeout: 12000, dwellMs: 200 });
