"use strict";

/**
 * egress-proxy.js — the only way out of a QualityLens server.
 *
 * A server that opens any address a person types can be pointed at the
 * machines beside it: a database, a router, the cloud's metadata service.
 * Checking the address beforehand is not enough, because a page can redirect
 * and a name can resolve differently a moment later (DNS rebinding).
 *
 * So every browser, crawler and link check goes through this proxy. For each
 * connection it looks the name up once, refuses unless every address is
 * public, and connects to the address it checked. In the supplied Docker
 * setup the scanner's network has no other route, so nothing can go around it.
 *
 *   QL_EGRESS_PORT    listening port (3128)
 *   QL_EGRESS_HOST    listening address (0.0.0.0 in its own container)
 *   QL_EGRESS_PORTS   ports a website may use (80,443,8080,8443)
 *   QL_ALLOW_NETWORKS private ranges this server may test, e.g. 10.20.0.0/16
 *                     (your staging network). Loopback and link-local, which
 *                     includes cloud metadata, are never allowed.
 */

const dns = require("node:dns/promises");
const http = require("node:http");
const net = require("node:net");
const { privateAddress } = require("../platform/security");

const NEVER = new net.BlockList();
NEVER.addSubnet("127.0.0.0", 8, "ipv4");
NEVER.addSubnet("169.254.0.0", 16, "ipv4");
NEVER.addSubnet("0.0.0.0", 8, "ipv4");
NEVER.addAddress("::1", "ipv6");
NEVER.addAddress("::", "ipv6");
NEVER.addSubnet("fe80::", 10, "ipv6");
// Cloud metadata over IPv6 (AWS) sits inside a private range someone may allow.
NEVER.addAddress("fd00:ec2::254", "ipv6");

/** "10.20.0.0/16, fd12::/32" as a BlockList; throws on anything malformed. */
function parseNetworks(text) {
  const list = new net.BlockList();
  for (const item of String(text || "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [address, bits] = item.split("/");
    const family = net.isIP(address);
    const prefix = Number(bits);
    if (!family || !Number.isInteger(prefix) || prefix < 1 || prefix > (family === 4 ? 32 : 128))
      throw new Error(`QL_ALLOW_NETWORKS: "${item}" is not a network like 10.20.0.0/16`);
    list.addSubnet(address, prefix, family === 4 ? "ipv4" : "ipv6");
  }
  return list;
}

/** ::ffff:10.0.0.1 is 10.0.0.1 wearing a coat. */
function unwrap(address) {
  const a = address.toLowerCase().replace(/^\[|\]$/g, "");
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (dotted) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
  if (hex) {
    const n = (parseInt(hex[1], 16) * 65536 + parseInt(hex[2], 16)) >>> 0;
    return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
  }
  return a;
}

function createPolicy({ allowNetworks = "", ports = "80,443,8080,8443", lookup = dns.lookup } = {}) {
  const allowed = parseNetworks(allowNetworks);
  const okPorts = new Set(String(ports).split(",").map((p) => Number(p.trim())).filter((p) => p > 0 && p < 65536));

  function permits(address) {
    const a = unwrap(address);
    const family = net.isIP(a) === 6 ? "ipv6" : "ipv4";
    if (!net.isIP(a) || NEVER.check(a, family)) return false;
    return !privateAddress(a) || allowed.check(a, family);
  }

  /** The address to connect to, or an Error saying why not. */
  async function resolve(host, port) {
    if (!okPorts.has(Number(port))) throw new Error(`port ${port} is not allowed`);
    const name = String(host).replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (net.isIP(name)) {
      if (!permits(name)) throw new Error("private or reserved address");
      return unwrap(name);
    }
    let found;
    try { found = await lookup(name, { all: true }); } catch (_) { throw Object.assign(new Error("the name does not resolve"), { status: 502 }); }
    // One private answer among public ones is how rebinding starts: refuse all.
    if (!found.length || !found.every((a) => permits(a.address))) throw new Error("private or reserved address");
    const pick = found.find((a) => a.family === 4) || found[0];
    return unwrap(pick.address);
  }
  return { resolve, permits };
}

function createEgressProxy(options = {}) {
  const policy = options.policy || createPolicy(options);
  const log = options.log || (() => {});
  const refuse = (what, reason) => log(`refused ${what}: ${reason}`);

  const server = http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url); } catch (_) { url = null; }
    if (!url || url.protocol !== "http:") { res.writeHead(400).end("This is a forward proxy."); return; }
    const port = url.port || 80;
    let address;
    try { address = await policy.resolve(url.hostname, port); } catch (e) {
      refuse(`${url.hostname}:${port}`, e.message);
      res.writeHead(e.status || 403, { "Content-Type": "text/plain", "X-QualityLens-Egress": "refused" }).end(`QualityLens cannot open ${url.hostname}: ${e.message}`);
      return;
    }
    const headers = { ...req.headers, host: url.host };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = http.request({ host: address, port, method: req.method, path: url.pathname + url.search, headers, setHost: false }, (r) => {
      res.writeHead(r.statusCode, r.statusMessage, r.rawHeaders);
      r.pipe(res);
    });
    upstream.setTimeout(60000, () => upstream.destroy(new Error("timeout")));
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502).end(); else res.destroy(); });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });

  server.on("connect", async (req, client, head) => {
    client.on("error", () => {});
    const m = /^(\[[0-9a-f:.]+\]|[^:]+):(\d{1,5})$/i.exec(req.url || "");
    if (!m) { client.end("HTTP/1.1 400 Bad Request\r\n\r\n"); return; }
    let address;
    try { address = await policy.resolve(m[1], m[2]); } catch (e) {
      refuse(req.url, e.message);
      client.end(`HTTP/1.1 ${e.status || 403} Refused\r\nX-QualityLens-Egress: refused\r\nX-QualityLens-Reason: ${e.message}\r\n\r\n`);
      return;
    }
    if (client.destroyed) return;
    const upstream = net.connect({ host: address, port: Number(m[2]) }, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.setTimeout(120000, () => upstream.destroy());
    client.setTimeout(120000, () => client.destroy());
    upstream.on("error", () => client.destroyed || client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
    upstream.on("close", () => client.destroy());
    client.on("close", () => upstream.destroy());
  });
  server.on("clientError", (_e, socket) => socket.destroy());
  server.maxConnections = 2000;
  return server;
}

if (require.main === module) {
  const server = createEgressProxy({
    allowNetworks: process.env.QL_ALLOW_NETWORKS,
    ports: process.env.QL_EGRESS_PORTS || undefined,
    log: (line) => console.log(`[egress] ${line}`),
  });
  const port = Number(process.env.QL_EGRESS_PORT) || 3128;
  server.listen(port, process.env.QL_EGRESS_HOST || "0.0.0.0", () => console.log(`[egress] listening on ${port}`));
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(0));
}

module.exports = { createEgressProxy, createPolicy, parseNetworks };
