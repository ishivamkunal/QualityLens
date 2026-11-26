'use strict';

// Chromium refuses to load some ports (ERR_UNSAFE_PORT). The OS can hand one
// out for port 0, which made browser tests fail at random; skip those.
const UNSAFE = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080]);

async function listenSafe(server, host = '127.0.0.1') {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, host, () => { server.off('error', reject); resolve(); }); });
    if (!UNSAFE.has(server.address().port)) return server;
    await new Promise((resolve) => server.close(resolve));
  }
  throw new Error('No browser-safe port found');
}

module.exports = { listenSafe, UNSAFE };
