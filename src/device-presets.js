'use strict';

/**
 * src/device-presets.js
 *
 * Device descriptor registry for emulated browser contexts.
 * A descriptor does not establish physical-device or installed Safari coverage.
 */

let playwrightDevices = {};
try {
  const pw = require('playwright');
  playwrightDevices = pw.devices || {};
} catch (_) {}

// Fallback device descriptors if playwright module is lazily loaded or bundled
const FALLBACK_DESCRIPTORS = {
  'iPhone 15': {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  },
  'iPhone 15 Pro Max': {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    viewport: { width: 430, height: 932 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  },
  'iPhone SE (3rd generation)': {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
    viewport: { width: 375, height: 667 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
  'iPad Pro 11': {
    userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    viewport: { width: 834, height: 1194 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
  'Pixel 8': {
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UD1A.230803.022; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.144 Mobile Safari/537.36',
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
  },
  'Pixel 8 Pro': {
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro Build/UD1A.230803.022; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.144 Mobile Safari/537.36',
    viewport: { width: 412, height: 960 },
    deviceScaleFactor: 3.5,
    isMobile: true,
    hasTouch: true,
  },
  'Samsung Galaxy S24': {
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.144 Mobile Safari/537.36',
    viewport: { width: 360, height: 780 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  },
  'Galaxy Fold': {
    userAgent: 'Mozilla/5.0 (Linux; Android 13; SM-F936B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/112.0.0.0 Mobile Safari/537.36',
    viewport: { width: 280, height: 653 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  }
};

const SUPPORTED_DEVICES = [
  'iPhone 15',
  'iPhone 15 Pro Max',
  'iPhone SE (3rd generation)',
  'iPad Pro 11',
  'Pixel 8',
  'Pixel 8 Pro',
  'Samsung Galaxy S24',
  'Galaxy Fold'
];

function isIOSDevice(deviceName) {
  return /iphone|ipad|ipod/i.test(deviceName);
}

function getEngineForDevice(deviceName) {
  return isIOSDevice(deviceName) ? 'webkit' : 'chromium';
}

function getDeviceDescriptor(deviceName) {
  const desc = playwrightDevices[deviceName] || FALLBACK_DESCRIPTORS[deviceName];
  if (!desc) return null;
  return {
    name: deviceName,
    engine: getEngineForDevice(deviceName),
    viewport: { ...desc.viewport },
    userAgent: desc.userAgent,
    deviceScaleFactor: desc.deviceScaleFactor || 2,
    isMobile: desc.isMobile !== false,
    hasTouch: desc.hasTouch !== false,
    description: `${desc.viewport.width}×${desc.viewport.height}, ${desc.deviceScaleFactor || 2}x Retina`,
  };
}

function getAllDevicePresets() {
  return SUPPORTED_DEVICES.map(name => ({
    name,
    ...getDeviceDescriptor(name),
  })).filter(d => d.viewport);
}

module.exports = {
  getDeviceDescriptor,
  getAllDevicePresets,
  SUPPORTED_DEVICES,
  isIOSDevice,
  getEngineForDevice,
};
