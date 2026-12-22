"use strict";
const dns = require("dns/promises");
const net = require("net");
function privateAddress(address) {
  const a = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (a.startsWith("::ffff:")) return privateAddress(a.slice(7));
  if (net.isIP(a) === 6)
    return (
      a === "::" ||
      a === "::1" ||
      /^(fc|fd|fe[89ab]|ff)/.test(a) ||
      !/^[23]/.test(a)
    );
  const p = a.split(".").map(Number);
  return (
    net.isIP(a) !== 4 ||
    p[0] === 0 ||
    p[0] === 10 ||
    p[0] === 127 ||
    p[0] >= 224 ||
    (p[0] === 169 && p[1] === 254) ||
    (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && (p[1] === 168 || p[1] === 0)) ||
    (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
    (p[0] === 198 && (p[1] === 18 || p[1] === 19))
  );
}
async function validateUrl(raw, hosted = false, lookup = dns.lookup) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("A valid target URL is required");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error(
      "Only HTTP(S) URLs without embedded credentials are allowed",
    );
  if (hosted) {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = net.isIP(host)
      ? [{ address: host }]
      : await lookup(host, { all: true });
    if (!addresses.length || addresses.some((a) => privateAddress(a.address)))
      throw new Error(
        "Hosted mode cannot access private or reserved network targets",
      );
  }
  return url.href;
}
// Headers whose value is safe to keep on disk. Everything else in a headers
// map is a credential until proven otherwise: a custom name like X-Client-Key
// matches none of the secret-sounding words below, so key-name redaction alone
// used to leak it.
const SAFE_HEADERS = /^(accept|accept-charset|accept-encoding|accept-language|cache-control|content-length|content-type|if-modified-since|if-none-match|origin|pragma|referer|user-agent)$/i;

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== "object") return value;
  if (value.action === "fill" && Object.hasOwn(value, "value")) {
    const { value: ignored, ...rest } = value;
    return { ...redact(rest), value: "[REDACTED]" };
  }
  const result = {};
  for (const [k, v] of Object.entries(value)) {
    if (
      /authorization|cookie|password|secret|token|api[-_]?key/i.test(k) ||
      ["body", "postData"].includes(k)
    )
      result[k] = "[REDACTED]";
    else if (k === "headers" && v && typeof v === "object" && !Array.isArray(v)) {
      result[k] = Object.fromEntries(
        Object.entries(v).map(([name, val]) => [name, SAFE_HEADERS.test(name) ? val : "[REDACTED]"]),
      );
    } else if (k === "url" && typeof v === "string") {
      try {
        const u = new URL(v);
        u.username = "";
        u.password = "";
        for (const key of u.searchParams.keys())
          if (/token|key|secret|password|auth/i.test(key))
            u.searchParams.set(key, "[REDACTED]");
        result[k] = u.href;
      } catch {
        result[k] = "[INVALID URL]";
      }
    } else result[k] = redact(v);
  }
  // A Playwright-style { name: "Authorization", value: "…" } pair carries the
  // secret in its sibling `value`, so redact that field — but still recurse
  // into every other key. An API request is also `{ name, … }`; returning the
  // object early here used to persist its headers and body unredacted whenever
  // the request name looked secret ("secret", "token check", "api key", …).
  if (
    typeof value.name === "string" &&
    /authorization|cookie|password|secret|token|api[-_]?key/i.test(value.name) &&
    Object.hasOwn(value, "value")
  )
    result.value = "[REDACTED]";
  return result;
}
module.exports = { validateUrl, privateAddress, redact };
