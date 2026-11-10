"use strict";
// Design-system gates that need no browser: the token scale, the "no magic
// numbers" rule, colour contrast, token coverage and the CSS payload budget.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const assets = path.join(__dirname, "..", "studio", "assets");
const read = (name) => fs.readFileSync(path.join(assets, name), "utf8");
const tokens = read("tokens.css");
const components = read("components.css");
const layout = read("platform.css");

function block(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(
    `(?:^|\\n)\\s*${escaped}\\s*\\{([\\s\\S]*?)\\}`,
  ).exec(css);
  assert.ok(match, `expected a ${selector} block in tokens.css`);
  return match[1];
}
function declarations(source) {
  const map = new Map();
  for (const [, name, value] of source.matchAll(
    /(--[a-z0-9-]+)\s*:\s*([^;]+);/g,
  ))
    map.set(name, value.trim());
  return map;
}

const light = declarations(block(tokens, ":root"));
const dark = new Map([
  ...light,
  ...declarations(block(tokens, ':root[data-theme="dark"]')),
]);

function rgb(hex) {
  const value = hex.trim().replace("#", "");
  const full =
    value.length === 3
      ? value
          .split("")
          .map((c) => c + c)
          .join("")
      : value;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
}
const channel = (c) =>
  c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
function luminance(hex) {
  const [r, g, b] = rgb(hex).map(channel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("spacing scale is a documented 4px grid", () => {
  const expected = {
    "--space-1": "4px",
    "--space-2": "8px",
    "--space-3": "12px",
    "--space-4": "16px",
    "--space-5": "20px",
    "--space-6": "24px",
    "--space-7": "32px",
    "--space-8": "40px",
    "--space-9": "48px",
    "--space-10": "64px",
  };
  for (const [name, value] of Object.entries(expected))
    assert.equal(light.get(name), value, `${name} should be ${value}`);
});

test("type, radius, elevation and motion scales are defined", () => {
  for (const name of [
    "--text-2xs",
    "--text-xs",
    "--text-sm",
    "--text-base",
    "--text-md",
    "--text-lg",
    "--text-xl",
    "--text-2xl",
    "--text-3xl",
    "--text-display",
    "--radius-sm",
    "--radius-lg",
    "--radius-full",
    "--shadow-sm",
    "--shadow-lg",
    "--duration-fast",
    "--ease-out",
  ])
    assert.ok(light.has(name), `${name} should be defined in tokens.css`);
});

test("component and layout stylesheets use no magic px spacing", () => {
  const offenders = [];
  const property =
    /(?:^|[;{\s])(padding|margin|gap|row-gap|column-gap)(?:-(?:top|right|bottom|left))?\s*:\s*([^;{}]+)/g;
  for (const [file, css] of [
    ["components.css", components],
    ["platform.css", layout],
  ])
    for (const match of css.matchAll(property))
      if (/\d+px/.test(match[2]))
        offenders.push(`${file}: ${match[1]}: ${match[2].trim()}`);
  assert.deepEqual(
    offenders,
    [],
    `spacing must come from tokens:\n${offenders.join("\n")}`,
  );
});

test("no colour literals outside tokens.css", () => {
  const offenders = [];
  for (const [file, css] of [
    ["components.css", components],
    ["platform.css", layout],
  ])
    for (const match of css.matchAll(
      /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g,
    ))
      offenders.push(`${file}: ${match[0]}`);
  assert.deepEqual(offenders, []);
});

test("every custom property resolves to a token", () => {
  const defined = new Set(declarations(tokens).keys());
  const missing = new Set();
  for (const [file, css] of [
    ["components.css", components],
    ["platform.css", layout],
  ])
    for (const match of css.matchAll(/var\(\s*(--[a-z0-9-]+)/g))
      if (!defined.has(match[1])) missing.add(`${file}: ${match[1]}`);
  assert.deepEqual([...missing], []);
});

test("every text/background pair meets 4.5:1 in light and dark", () => {
  const pairs = [
    ["--text", "--surface"],
    ["--text", "--bg"],
    ["--text", "--surface-inset"],
    ["--text-muted", "--surface"],
    ["--text-muted", "--bg"],
    ["--text-muted", "--surface-inset"],
    ["--text-subtle", "--surface"],
    ["--text-subtle", "--bg"],
    ["--accent", "--surface"],
    ["--accent", "--bg"],
    ["--accent-contrast", "--accent"],
    ["--accent-soft-text", "--accent-soft"],
    ["--success-text", "--success-bg"],
    ["--danger-text", "--danger-bg"],
    ["--warning-text", "--warning-bg"],
    ["--info-text", "--info-bg"],
    ["--nav-text", "--nav-bg"],
    ["--nav-muted", "--nav-bg"],
    ["--nav-text-strong", "--nav-active"],
    ["--nav-accent", "--nav-active"],
  ];
  const failures = [];
  for (const [theme, set] of [
    ["light", light],
    ["dark", dark],
  ])
    for (const [fg, bg] of pairs) {
      const ratio = contrast(set.get(fg), set.get(bg));
      if (ratio < 4.5)
        failures.push(
          `${theme} ${fg} on ${bg} = ${ratio.toFixed(2)}:1 (${set.get(fg)} on ${set.get(bg)})`,
        );
    }
  assert.deepEqual(failures, []);
});

test("the workspace CSS payload stays within budget", () => {
  const raw =
    Buffer.byteLength(tokens) +
    Buffer.byteLength(components) +
    Buffer.byteLength(layout);
  const gzip =
    zlib.gzipSync(tokens).length +
    zlib.gzipSync(components).length +
    zlib.gzipSync(layout).length;
  assert.ok(raw <= 64000, `raw CSS ${raw}B exceeds the 64000B budget`);
  assert.ok(gzip <= 16000, `gzip CSS ${gzip}B exceeds the 16000B budget`);
});
