'use strict';

// URL userinfo is a password. It must be removed from every URL-bearing form
// field before a setup, a runtime config or a report is written to disk.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeFormDataUrls, parseUrls, stripUrlCredentials } = require('../studio/config-generator');

const SECRET = 's3cret-password';

test('every URL-bearing form field is sanitized', () => {
  const form = {
    siteName: 'demo',
    urlsRaw: `https://alice:${SECRET}@shop.test/a\nhttps://shop.test/b`,
    testUrlsRaw: `http://bob:${SECRET}@stage.test/a`,
    testBaseUrl: `https://carol:${SECRET}@stage.test`,
    auditUrls: [`https://dave:${SECRET}@shop.test/a`],
    siteGroups: [{ key: 'a', hosts: ['shop.test'], compareOrigin: `https://eve:${SECRET}@stage.test` }],
    shieldAuth: { username: 'alice', password: SECRET },
  };
  const clean = sanitizeFormDataUrls(form);
  const { shieldAuth, ...urlsOnly } = clean;
  assert.equal(JSON.stringify(urlsOnly).includes(SECRET), false);
  assert.equal(clean.urlsRaw, 'https://shop.test/a\nhttps://shop.test/b');
  assert.equal(clean.testUrlsRaw, 'http://stage.test/a');
  assert.equal(clean.testBaseUrl, 'https://stage.test/');
  assert.deepEqual(clean.auditUrls, ['https://shop.test/a']);
  assert.equal(clean.siteGroups[0].compareOrigin, 'https://stage.test/');
  // Non-URL fields are untouched; dedicated password fields are a separate
  // concern handled by stripPasswords before saving a setup.
  assert.equal(clean.shieldAuth.password, SECRET);
  assert.equal(form.urlsRaw.includes(SECRET), true, 'the caller payload is not mutated');
});

test('parseUrls strips credentials without dropping the URL', () => {
  assert.deepEqual(parseUrls(`https://alice:${SECRET}@shop.test/a`), ['https://shop.test/a']);
  assert.equal(stripUrlCredentials('not a url'), 'not a url');
});
