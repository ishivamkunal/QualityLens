'use strict';

/**
 * src/network-profiles.js
 *
 * Network throttling profiles for mobile device testing.
 * Simulates real-world latency, upload/download bandwidth, and offline states via Playwright route control.
 */

const NETWORK_PROFILES = {
  'none': {
    label: 'No Throttling (Native)',
    description: 'Full unthrottled network connection',
    value: 'none',
  },
  'slow-3g': {
    label: 'Slow 3G',
    description: '~400 Kbps down, ~400 Kbps up, 400ms latency',
    value: 'slow-3g',
    downloadThroughput: (400 * 1024) / 8,
    uploadThroughput: (400 * 1024) / 8,
    latency: 400,
  },
  'fast-3g': {
    label: 'Fast 3G',
    description: '~1.5 Mbps down, ~750 Kbps up, 150ms latency',
    value: 'fast-3g',
    downloadThroughput: (1.5 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
    latency: 150,
  },
  '4g': {
    label: '4G LTE',
    description: '~4 Mbps down, ~3 Mbps up, 50ms latency',
    value: '4g',
    downloadThroughput: (4 * 1024 * 1024) / 8,
    uploadThroughput: (3 * 1024 * 1024) / 8,
    latency: 50,
  },
  'offline': {
    label: 'Offline Mode',
    description: 'Simulate disconnected network state',
    value: 'offline',
    offline: true,
  },
};

async function applyNetworkThrottling(page, profileKey) {
  if (!profileKey || profileKey === 'none' || !NETWORK_PROFILES[profileKey]) return;

  const profile = NETWORK_PROFILES[profileKey];

  // Chromium: shape latency and bandwidth for real through the DevTools
  // protocol. Other engines fall back to request delay below.
  try {
    const session = await page.context().newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Network.emulateNetworkConditions', {
      offline: !!profile.offline,
      latency: profile.latency || 0,
      downloadThroughput: profile.offline ? 0 : (profile.downloadThroughput || -1),
      uploadThroughput: profile.offline ? 0 : (profile.uploadThroughput || -1),
    });
    return { method: 'cdp', profile: profileKey };
  } catch (_) { /* not Chromium — use routing */ }

  if (profile.offline) {
    await page.route('**', route => route.abort('internetdisconnected'));
    return;
  }

  const { latency } = profile;

  await page.route('**', async (route, request) => {
    if (request.url().startsWith('data:') || request.url().startsWith('blob:')) {
      await route.continue();
      return;
    }

    if (latency > 0) {
      await new Promise(r => setTimeout(r, latency));
    }

    try {
      await route.continue();
    } catch (_) {
      await route.abort('internetdisconnected');
    }
  });
}

module.exports = { NETWORK_PROFILES, applyNetworkThrottling };
