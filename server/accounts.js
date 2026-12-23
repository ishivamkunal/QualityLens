"use strict";

/**
 * accounts.js — who may sign in to a QualityLens server.
 *
 * One JSON file in the server's data folder, readable by the server only.
 * Passwords are stored as salted scrypt hashes and session cookies as SHA-256
 * hashes, so the file on its own signs nobody in.
 *
 * Each person belongs to one workspace. A workspace has its own scanner
 * process and its own folder; nothing in it is reachable from another.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const scrypt = promisify(crypto.scrypt);

const ROLES = ["viewer", "member", "admin"];
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SESSION_MS = 12 * 60 * 60 * 1000; // idle limit; use extends it
const SESSION_MAX_MS = 7 * 24 * 60 * 60 * 1000; // whatever happens
const sha = (v) => crypto.createHash("sha256").update(v).digest("hex");

const normalEmail = (v) => String(v || "").trim().toLowerCase();
const validEmail = (v) => v.length <= 254 && /^[^\s@<>"']+@[^\s@<>"']+$/.test(v);
const validWorkspace = (v) => /^[a-z0-9][a-z0-9-]{0,39}$/.test(String(v || ""));

/** A one-time password a person can read aloud: no 0/O, 1/l/I. */
function oneTimePassword() {
  const letters = "abcdefghjkmnpqrstuvwxyz23456789";
  const pick = () => letters[crypto.randomInt(letters.length)];
  return Array.from({ length: 4 }, () => Array.from({ length: 5 }, pick).join("")).join("-");
}

function passwordProblem(password, email = "") {
  const p = String(password || "");
  if (p.length < 12) return "Use at least 12 characters. A few unrelated words work well.";
  if (p.length > 200) return "Use at most 200 characters.";
  if (new Set(p).size < 5) return "That password repeats too few characters.";
  const name = normalEmail(email).split("@")[0];
  if (name.length > 3 && p.toLowerCase().replace(/[^a-z0-9]/g, "") === name.replace(/[^a-z0-9]/g, "").repeat(2)) return "Do not use your email as the password.";
  return "";
}

function createAccounts(dir, { now = () => Date.now() } = {}) {
  const file = path.join(dir, "accounts.json");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let data = { users: [], sessions: {}, workspaces: {} };
  let seen = "";
  const stamp = () => { try { const s = fs.statSync(file); return `${s.mtimeMs}:${s.size}:${s.ino}`; } catch (_) { return ""; } };
  // The command line (serve add-user) may change the file while the server runs.
  function refresh() {
    const is = stamp();
    if (!is || is === seen) return;
    // Never start fresh over a damaged file: that would drop every account.
    try { data = { users: [], sessions: {}, workspaces: {}, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch (e) { throw new Error(`The accounts file is damaged (${e.message}): ${file}. Restore it from a backup.`); }
    seen = is;
  }
  refresh();
  function save() {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    seen = stamp();
  }

  const find = (email) => { refresh(); return data.users.find((u) => u.email === normalEmail(email)) || null; };
  const publicUser = (u) => ({ email: u.email, role: u.role, workspace: u.workspace, workspaceName: (data.workspaces[u.workspace] || {}).name || u.workspace, mustChange: !!u.mustChange, lastSignIn: u.lastSignIn || null });

  async function hash(password) {
    const salt = crypto.randomBytes(16);
    return `scrypt$${salt.toString("base64")}$${(await scrypt(String(password), salt, 32, COST)).toString("base64")}`;
  }
  async function matches(password, stored) {
    const [, salt, want] = String(stored).split("$");
    const got = await scrypt(String(password), Buffer.from(salt, "base64"), 32, COST);
    return crypto.timingSafeEqual(got, Buffer.from(want, "base64"));
  }
  // Checked for unknown emails too, so the answer takes as long either way.
  const decoy = hash(crypto.randomBytes(16).toString("hex"));

  function endSessions(email, exceptHash = "") {
    for (const [id, s] of Object.entries(data.sessions)) if (s.email === email && id !== exceptHash) delete data.sessions[id];
  }
  const adminsLeft = (workspace, without) => data.users.some((u) => u.workspace === workspace && u.role === "admin" && u.email !== without);

  async function add({ email, role = "member", workspace, workspaceName, password = "" }) {
    const e = normalEmail(email);
    if (!validEmail(e)) throw new Error("Enter an email address.");
    if (!ROLES.includes(role)) throw new Error("Unknown role.");
    if (!validWorkspace(workspace)) throw new Error("A workspace name uses a-z, 0-9 and hyphens, at most 40.");
    if (find(e)) throw new Error("That email already has an account.");
    if (password) { const problem = passwordProblem(password, e); if (problem) throw new Error(problem); }
    const plain = password || oneTimePassword();
    const hashed = await hash(plain);
    if (find(e)) throw new Error("That email already has an account.");
    data.users.push({ email: e, role, workspace, hash: hashed, mustChange: !password, createdAt: new Date(now()).toISOString(), lastSignIn: null });
    if (!data.workspaces[workspace]) data.workspaces[workspace] = { name: workspaceName || workspace, createdAt: new Date(now()).toISOString() };
    save();
    return { email: e, password: plain };
  }

  async function signIn(email, password) {
    const u = find(email);
    const ok = await matches(password, u ? u.hash : await decoy);
    if (!u || !ok) return null;
    const token = crypto.randomBytes(32).toString("base64url");
    const t = now();
    for (const [id, s] of Object.entries(data.sessions)) if (s.expires < t || s.started + SESSION_MAX_MS < t) delete data.sessions[id];
    data.sessions[sha(token)] = { email: u.email, started: t, expires: t + SESSION_MS };
    u.lastSignIn = new Date(t).toISOString();
    save();
    return { token, user: publicUser(u) };
  }

  /** The person a session cookie belongs to, or null. */
  function session(token) {
    if (!token) return null;
    refresh();
    const id = sha(token);
    const s = data.sessions[id];
    const t = now();
    if (!s) return null;
    const u = find(s.email);
    if (!u || s.expires < t || s.started + SESSION_MAX_MS < t) { delete data.sessions[id]; save(); return null; }
    // Sliding, but written at most every few minutes.
    if (s.expires - t < SESSION_MS - 5 * 60 * 1000) { s.expires = t + SESSION_MS; save(); }
    return publicUser(u);
  }
  function signOut(token) {
    if (!token) return;
    delete data.sessions[sha(token)];
    save();
  }

  async function changePassword(email, current, next, token) {
    const u = find(email);
    if (!u || !(await matches(current, u.hash))) throw new Error("The current password is not right.");
    const problem = passwordProblem(next, u.email);
    if (problem) throw new Error(problem);
    if (current === next) throw new Error("Choose a password you have not used here.");
    u.hash = await hash(next);
    u.mustChange = false;
    endSessions(u.email, sha(token || ""));
    save();
  }

  async function resetPassword(email) {
    const u = find(email);
    if (!u) throw new Error("No such person.");
    const plain = oneTimePassword();
    u.hash = await hash(plain);
    u.mustChange = true;
    endSessions(u.email);
    save();
    return { email: u.email, password: plain };
  }

  function setRole(email, role) {
    const u = find(email);
    if (!u) throw new Error("No such person.");
    if (!ROLES.includes(role)) throw new Error("Unknown role.");
    if (u.role === "admin" && role !== "admin" && !adminsLeft(u.workspace, u.email)) throw new Error("A workspace needs at least one administrator.");
    u.role = role;
    save();
  }
  function remove(email) {
    const u = find(email);
    if (!u) throw new Error("No such person.");
    if (u.role === "admin" && !adminsLeft(u.workspace, u.email)) throw new Error("A workspace needs at least one administrator.");
    data.users = data.users.filter((x) => x !== u);
    endSessions(u.email);
    save();
  }

  return {
    add, signIn, session, signOut, changePassword, resetPassword, setRole, remove,
    get: (email) => { const u = find(email); return u && publicUser(u); },
    list: (workspace) => (refresh(), data.users).filter((u) => u.workspace === workspace).map(publicUser).sort((a, b) => a.email.localeCompare(b.email)),
    workspaces: () => (refresh(), Object.keys(data.workspaces)),
    isEmpty: () => (refresh(), !data.users.length),
  };
}

module.exports = { createAccounts, passwordProblem, oneTimePassword, validWorkspace, ROLES };
