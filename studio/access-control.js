"use strict";
const crypto = require("node:crypto");

function sameSecret(a, b) {
  const left = crypto.createHash("sha256").update(String(a)).digest();
  const right = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(left, right);
}

function createAccessControl(env = process.env) {
  const mode = env.QUALITYLENS_MODE || "local";
  if (!["local", "hosted"].includes(mode))
    throw new Error("QUALITYLENS_MODE must be local or hosted");
  const hosted = mode === "hosted";
  const publicOrigin = hosted
    ? new URL(env.QUALITYLENS_PUBLIC_ORIGIN || "http://invalid")
    : null;
  if (
    hosted &&
    (publicOrigin.protocol !== "https:" ||
      publicOrigin.pathname !== "/" ||
      publicOrigin.search ||
      publicOrigin.hash ||
      publicOrigin.username)
  )
    throw new Error("Hosted mode requires an HTTPS QUALITYLENS_PUBLIC_ORIGIN");
  const accounts = hosted
    ? JSON.parse(env.QUALITYLENS_ACCOUNTS_JSON || "[]")
    : [];
  if (
    hosted &&
    (!Array.isArray(accounts) ||
      !accounts.length ||
      accounts.some(
        (a) =>
          !a ||
          !/^[a-z0-9][a-z0-9-]{0,63}$/.test(a.workspaceId || "") ||
          typeof a.token !== "string" ||
          a.token.length < 32,
      ))
  )
    throw new Error(
      "Hosted mode requires accounts with workspaceId and tokens of at least 32 characters",
    );
  const sessions = new Map(),
    attempts = new Map();
  const ttl = 8 * 60 * 60 * 1000;
  const json = (res, status, data) => {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(data));
  };
  const accountForToken = (token) =>
    accounts.find((a) => sameSecret(a.token, token));
  const metadata = (account) => ({
    mode,
    workspaceId: account.workspaceId,
    displayName: account.name || account.workspaceId,
  });
  function identity(req) {
    if (!hosted) return { workspaceId: "local", name: "Local workspace" };
    const bearer = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (bearer) return accountForToken(bearer) || null;
    const id = (req.headers.cookie || "")
      .split(";")
      .map((v) => v.trim())
      .find((v) => v.startsWith("ql_session="))
      ?.slice(11);
    const session = id && sessions.get(id);
    if (!session || session.expires < Date.now()) {
      if (id) sessions.delete(id);
      return null;
    }
    return session.account;
  }
  function checkOrigin(req) {
    if (req.headers["sec-fetch-site"] === "cross-site") return false;
    const expected = hosted
      ? publicOrigin.origin
      : `http://${req.headers.host}`;
    if (
      !hosted &&
      !/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(
        req.headers.host || "",
      )
    )
      return false;
    if (hosted && req.headers.host !== publicOrigin.host) return false;
    if (req.headers.origin && req.headers.origin !== expected) return false;
    return true;
  }
  async function handle(req, res, url) {
    const api =
      url.pathname.startsWith("/api/") ||
      url.pathname.startsWith("/backstop_data/") ||
      url.pathname.startsWith("/open-");
    if (!api) return { handled: false, account: identity(req) };
    if (!checkOrigin(req)) {
      json(res, 403, { error: "Request origin is not permitted" });
      return { handled: true };
    }
    if (url.pathname === "/api/v3/auth/session") {
      if (req.method === "GET") {
        const a = identity(req);
        json(
          res,
          a ? 200 : 401,
          a ? metadata(a) : { error: "Sign in to your workspace", mode },
        );
        return { handled: true };
      }
      if (req.method === "DELETE") {
        const id = (req.headers.cookie || "").match(
          /(?:^|;\s*)ql_session=([^;]+)/,
        )?.[1];
        if (id) sessions.delete(id);
        res.setHeader(
          "Set-Cookie",
          `ql_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${hosted ? "; Secure" : ""}`,
        );
        json(res, 200, { signedOut: true });
        return { handled: true };
      }
      if (req.method === "POST") {
        if (!hosted) {
          json(res, 200, metadata(identity(req)));
          return { handled: true };
        }
        const ip = req.socket.remoteAddress;
        const current = attempts.get(ip) || { since: Date.now(), count: 0 };
        if (Date.now() - current.since > 60000) {
          current.since = Date.now();
          current.count = 0;
        }
        current.count++;
        attempts.set(ip, current);
        if (current.count > 10) {
          json(res, 429, {
            error: "Too many sign-in attempts. Try again in a minute.",
          });
          return { handled: true };
        }
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 8192) {
            json(res, 413, { error: "Request too large" });
            return { handled: true };
          }
        }
        let input;
        try {
          input = JSON.parse(body);
        } catch {
          json(res, 400, { error: "Invalid JSON" });
          return { handled: true };
        }
        const a = accountForToken(input.token);
        if (!a) {
          json(res, 401, { error: "Invalid workspace access token" });
          return { handled: true };
        }
        const id = crypto.randomBytes(32).toString("hex");
        sessions.set(id, { account: a, expires: Date.now() + ttl });
        res.setHeader(
          "Set-Cookie",
          `ql_session=${id}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${ttl / 1000}`,
        );
        json(res, 200, metadata(a));
        return { handled: true };
      }
      json(res, 405, { error: "Method not allowed" });
      return { handled: true };
    }
    const account = identity(req);
    if (!account) {
      json(res, 401, { error: "Sign in to your workspace", mode });
      return { handled: true };
    }
    // The legacy runner shares global files and cannot be exposed to hosted workspaces.
    if (hosted && !url.pathname.startsWith("/api/v3/")) {
      json(res, 403, {
        error: "Legacy execution is available only in local mode",
      });
      return { handled: true };
    }
    return { handled: false, account };
  }
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) if (s.expires < now) sessions.delete(id);
    for (const [id, a] of attempts)
      if (now - a.since > 60000) attempts.delete(id);
  }, 60000);
  cleanup.unref();
  return {
    mode,
    hosted,
    handle,
    checkOrigin,
    identity,
    close: () => clearInterval(cleanup),
  };
}
module.exports = { createAccessControl, sameSecret };
