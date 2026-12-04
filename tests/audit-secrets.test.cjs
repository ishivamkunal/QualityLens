'use strict';

// Lighthouse's result carries its settings, and those settings can contain an
// Authorization header in the legacy all-origins mode. Nothing persisted may
// contain that value.
const test = require('node:test');
const assert = require('node:assert/strict');
const { stripLhrCredentials } = require('../engines/audit/lighthouse-runner');

test('the persisted LHR never carries the Authorization header', () => {
  const secret = 'Basic ' + Buffer.from('alice:s3cret-password').toString('base64');
  const lhr = {
    requestedUrl: 'https://shop.test/',
    categories: { performance: { score: 0.9 } },
    configSettings: { formFactor: 'desktop', extraHeaders: { Authorization: secret } },
  };
  const safe = stripLhrCredentials(lhr);
  assert.equal(safe.configSettings.extraHeaders, null);
  assert.equal(JSON.stringify(safe).includes('s3cret-password'), false);
  assert.equal(JSON.stringify(safe).includes(secret), false);
  // The original result stays intact for the in-memory calculations.
  assert.equal(lhr.configSettings.extraHeaders.Authorization, secret);
  assert.equal(stripLhrCredentials({ configSettings: { formFactor: 'desktop' } }).configSettings.extraHeaders, undefined);
});
