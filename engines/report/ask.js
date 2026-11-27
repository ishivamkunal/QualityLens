'use strict';

/**
 * ask.js — "Ask your runs" with the local model.
 *
 * Builds a compact digest of every site (latest score, history, open issues
 * with status and fingerprints, budgets) and asks the local model to answer
 * only from it, citing issues as [issue:<fingerprint>] and runs as
 * [run:<site>/<runId>], which become links in the dashboard. The model never
 * decides pass or fail and nothing leaves the machine: the endpoint must be
 * local unless QL_AI_ALLOW_REMOTE=1. Without a model, a keyword search over
 * the issues answers instead, and says so.
 */

const fs = require('fs');
const path = require('path');
const { buildIssues } = require('./issues');
const { siteTimeline } = require('./timeline');

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
const ENGINE = { health: 'health', links: 'links', images: 'images', console: 'browser errors', layout: 'layout', a11y: 'accessibility', audit: 'lighthouse', visual: 'visual' };

/**
 * Ask is experimental and off by default: it needs a model server the user
 * runs themselves, and its accuracy was measured on 18 questions only
 * (validation/ask-eval.cjs). Turn it on with QL_ASK=1.
 */
function askEnabled() {
  return process.env.QL_ASK === '1';
}

function countsOf(list) {
  const open = list.filter((i) => !i.triage);
  const tally = (key) => open.reduce((m, i) => { const k = key(i); m[k] = (m[k] || 0) + 1; return m; }, {});
  return { openIssues: open.length, triaged: list.length - open.length, bySeverity: tally((i) => i.severity), byCheck: tally((i) => ENGINE[i.engine] || i.engine), byStatus: tally((i) => i.status) };
}

function digest(projectsDir) {
  const sites = [];
  const index = new Map(); // fingerprint -> { slug, runId, title }
  if (!fs.existsSync(projectsDir)) return { sites, index };
  for (const slug of fs.readdirSync(projectsDir)) {
    const siteDir = path.join(projectsDir, slug);
    const t = siteTimeline(siteDir);
    if (!t.runs.length) continue;
    const latest = t.runs[t.runs.length - 1];
    let issues = null;
    try { issues = buildIssues(path.join(siteDir, 'runs', latest.runId), ''); } catch (_) { /* unreadable */ }
    const summary = readJson(path.join(siteDir, 'runs', latest.runId, 'run-summary.json')) || {};
    const entry = {
      site: summary.siteName || slug,
      slug,
      latestRun: latest.runId,
      finished: latest.finishedAt,
      score: latest.score,
      history: t.runs.slice(-8).map((r) => ({ run: r.runId, score: r.score, issues: r.issues })),
      budgets: readJson(path.join(siteDir, 'budgets.json')) || undefined,
      // Totals computed here: validation found the model miscounted long
      // issue lists (2 of 18 answers were off by one or two).
      counts: issues ? countsOf(issues.issues) : undefined,
      issues: issues ? issues.issues.slice(0, 40).map((i) => {
        index.set(i.fingerprint, { slug, runId: latest.runId, title: i.title });
        return { id: i.fingerprint, check: ENGINE[i.engine] || i.engine, severity: i.severity, title: i.title, status: i.status, pages: i.pages.length, firstSeen: i.firstSeen, triage: i.triage ? i.triage.state : undefined, examplePages: i.pages.slice(0, 3) };
      }) : [],
      fixedSinceLastRun: issues ? issues.fixed.slice(0, 15).map((i) => i.title) : [],
    };
    sites.push(entry);
  }
  return { sites, index };
}

/** Small models sometimes answer in JSON or code fences: make it prose. */
function plain(text) {
  let t = String(text || '').trim().replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    const v = JSON.parse(t);
    if (Array.isArray(v)) t = v.map((x) => `- ${typeof x === 'string' ? x : JSON.stringify(x)}`).join('\n');
    else if (v && typeof v === 'object') t = Object.entries(v).map(([k, x]) => `- ${k}: ${typeof x === 'string' ? x : JSON.stringify(x)}`).join('\n');
  } catch (_) { /* already prose */ }
  return t;
}

function linkify(text, index) {
  const links = [];
  const seen = new Set();
  const out = plain(text)
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    // "[issue:a, issue:b]" → "[issue:a] [issue:b]"
    .replace(/\[((?:\s*issue:[0-9a-f]{16}\s*,?)+)\]/g, (m, inner) => inner.split(',').map((x) => `[${x.trim()}]`).join(' '))
    .replace(/\[issue:([0-9a-f]{16})\]/g, (m, fp) => {
      const hit = index.get(fp);
      if (!hit) return '';
      if (!seen.has(fp)) { seen.add(fp); links.push({ label: hit.title.slice(0, 60), href: `#/findings/${hit.slug}/${hit.runId}?issue=${fp}` }); }
      return `“${hit.title}”`;
    })
    .replace(/\[run:([a-z0-9_-]+)\/(\d{8}-\d{6})\]/gi, (m, slug, runId) => {
      const key = `${slug}/${runId}`;
      if (!seen.has(key)) { seen.add(key); links.push({ label: `Run ${runId}`, href: `#/findings/${slug}/${runId}` }); }
      return `run ${runId}`;
    })
    .trim();
  return { answer: out, links: links.slice(0, 8) };
}

function keywordAnswer(question, data) {
  const words = String(question).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);
  const hits = [];
  for (const s of data.sites) for (const i of s.issues) {
    const hay = `${i.title} ${i.check} ${i.severity} ${i.status} ${s.site} ${(i.examplePages || []).join(' ')}`.toLowerCase();
    const score = words.filter((w) => hay.includes(w)).length;
    if (score) hits.push({ s, i, score });
  }
  hits.sort((a, b) => b.score - a.score);
  if (!hits.length) return { answer: 'No issue in your latest runs matches those words.', links: [] };
  return {
    answer: hits.slice(0, 6).map((h) => `• ${h.s.site}: ${h.i.title} (${h.i.severity}, ${h.i.pages} page${h.i.pages === 1 ? '' : 's'}, ${h.i.status})`).join('\n'),
    links: hits.slice(0, 6).map((h) => ({ label: h.i.title.slice(0, 60), href: `#/findings/${h.s.slug}/${h.s.latestRun}?issue=${h.i.id}` })),
  };
}

async function pickModel(endpoint) {
  if (process.env.QL_AI_MODEL) {
    // Use the configured model when the server has it.
    try {
      const tags = await (await fetch(new URL('/api/tags', endpoint), { signal: AbortSignal.timeout(3000) })).json();
      const names = (tags.models || []).map((m) => m.name);
      if (names.some((n) => n === process.env.QL_AI_MODEL || n.startsWith(`${process.env.QL_AI_MODEL}:`))) return process.env.QL_AI_MODEL;
      return names.find((n) => /qwen/i.test(n)) || names[0] || process.env.QL_AI_MODEL;
    } catch (_) { return process.env.QL_AI_MODEL; }
  }
  try {
    const tags = await (await fetch(new URL('/api/tags', endpoint), { signal: AbortSignal.timeout(3000) })).json();
    const names = (tags.models || []).map((m) => m.name);
    return names.find((n) => /qwen/i.test(n)) || names[0] || null;
  } catch (_) { return null; }
}

async function ask(question, projectsDir) {
  const q = String(question || '').trim().slice(0, 500);
  if (!q) throw new Error('Ask a question about your runs');
  const data = digest(projectsDir);
  const endpoint = process.env.QL_AI_ENDPOINT || 'http://127.0.0.1:11434/v1/chat/completions';
  const local = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//.test(endpoint);
  if (!local && process.env.QL_AI_ALLOW_REMOTE !== '1') {
    return { ...keywordAnswer(q, data), source: 'Keyword search (the model endpoint is not local; set QL_AI_ALLOW_REMOTE=1 to allow it).' };
  }
  const model = await pickModel(endpoint);
  if (!model) return { ...keywordAnswer(q, data), source: 'Keyword search — no local model is running (start Ollama for full answers).' };
  const system = [
    'You are the analyst inside QualityLens, a website quality tool.',
    'Answer ONLY from the JSON data you are given. If the data does not answer the question, say so plainly.',
    'Be concise: at most 8 short sentences or bullet points. Use plain words.',
    'Reply in plain text with "- " bullets. Never reply with JSON or code blocks.',
    'For totals use each site’s "counts" (openIssues, bySeverity, byCheck, byStatus); never count the issues list yourself, it may be cut short.',
    'Cite issues as [issue:<id>] using their id, and runs as [run:<slug>/<runId>].',
    'You never decide whether something passes or fails; describe what the data shows.',
  ].join(' ');
  const body = {
    model,
    temperature: 0.2,
    max_tokens: 700,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: `Data:\n${JSON.stringify(data.sites).slice(0, 24000)}\n\nQuestion: ${q} /no_think` },
    ],
  };
  try {
    // Ollama: use its own chat API so "thinking" can be switched off.
    const ollama = /:11434\//.test(endpoint);
    const url = ollama ? new URL('/api/chat', endpoint) : endpoint;
    const payload = ollama
      ? { model, stream: false, think: false, options: { temperature: 0.2, num_predict: 700 }, messages: body.messages.map((m) => ({ ...m, content: m.content.replace(/ \/no_think$/, '') })) }
      : { ...body, max_tokens: 2000 };
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`model answered HTTP ${res.status}`);
    const json = await res.json();
    const text = ollama ? json.message && json.message.content : json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
    if (!text) throw new Error('empty answer');
    const linked = linkify(text, data.index);
    // Small models often skip the citation syntax: link what the answer names.
    const lower = linked.answer.toLowerCase();
    const have = new Set(linked.links.map((l) => l.href));
    for (const s of data.sites) {
      if (lower.includes(String(s.site).toLowerCase())) {
        const href = `#/findings/${s.slug}/${s.latestRun}`;
        if (!have.has(href)) { have.add(href); linked.links.push({ label: `${s.site} — latest issues`, href }); }
      }
      for (const i of s.issues) {
        const key = i.title.toLowerCase().slice(0, 22);
        const words = key.split(/\s+/).filter((w) => w.length > 4);
        const mentioned = lower.includes(key) || (words.length >= 2 && words.every((w) => lower.includes(w)));
        const href = `#/findings/${s.slug}/${s.latestRun}?issue=${i.id}`;
        if (mentioned && !have.has(href) && lower.includes(String(s.site).toLowerCase())) { have.add(href); linked.links.push({ label: i.title.slice(0, 60), href }); }
      }
    }
    linked.links = linked.links.slice(0, 8);
    return { ...linked, source: `Answered by ${model} on this computer from ${data.sites.length} site${data.sites.length === 1 ? '' : 's'}' latest runs. Check the linked issues before acting.` };
  } catch (e) {
    return { ...keywordAnswer(q, data), source: `Keyword search — the local model did not answer (${e.message}).` };
  }
}

module.exports = { ask, askEnabled, digest, linkify, keywordAnswer, plain };
