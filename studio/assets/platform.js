"use strict";
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const icons = [
  "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  "M5 4h14v16H5z M8 8h8 M8 12h8 M8 16h5",
  "M3 5h18v14H3z M3 15l5-5 4 4 3-3 6 5",
  "M12 3v18 M3 8h18 M6 21l6-9 6 9 M12 3h.01",
  "M8 3h8v18H8z M11 18h2",
  "M4 12h16 M15 7l5 5-5 5 M9 7l-5 5 5 5",
  "M4 6h16v12H4z M8 10l3 2-3 2 M13 14h3",
  "M12 3l2.5 6 6.5 3-6.5 3-2.5 6-2.5-6L3 12l6.5-3z",
  "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2",
];
const pages = [
  ["overview", "Overview"],
  ["runs", "Runs"],
  ["visual", "Website checks"],
  ["accessibility", "Accessibility"],
  ["responsive", "Responsive lab"],
  ["automation", "Automation"],
  ["api", "API testing"],
  ["ai", "AI assistant"],
  ["settings", "Settings"],
];
let state = {
  page: "overview",
  data: null,
  run: null,
  devices: [],
  selectedProject: "",
  accessibility: null,
  a11ySeverity: "all",
  a11yStatus: "all",
  steps: [{ action: "assertVisible", selector: "body", value: "" }],
  regions: [],
  poll: null,
};
async function api(path, opts = {}) {
  const response = await fetch("/api/v3" + path, {
    ...opts,
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (
      response.status === 401 &&
      (path !== "/auth/session" || opts.method !== "POST") &&
      !$("#auth-dialog").open
    )
      $("#auth-dialog").showModal();
    throw new Error(
      value.error || value.message || `Request failed (${response.status})`,
    );
  }
  return value;
}
const post = (path, body) => {
  if (path === "/runs" && $("#run-dialog").open) {
    const form = $("#run-form");
    const gates = {};
    for (const name of ["maxErrors", "maxSerious", "maxModerate"]) {
      const value = form.elements[name]?.value;
      if (value !== undefined && value !== "") gates[name] = Number(value);
    }
    body = { ...body, gates };
    if (body.type === "visual")
      body.threshold = Number(form.elements.visualLimit.value) / 100;
  }
  return api(path, { method: "POST", body: JSON.stringify(body) });
};
const badge = (status) =>
  `<span class="badge ${esc(status)}">${esc(status || "pending")}</span>`;
const date = (value) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
const list = (value) =>
  Array.isArray(value)
    ? value
    : value?.items || value?.runs || value?.projects || value?.devices || [];
const project = (id) => (state.data?.projects || []).find((p) => p.id === id);
const heading = (title, desc, action = "") =>
  `<div class="page-heading"><div><span class="eyebrow">Quality workspace</span><h1>${title}</h1><p class="muted">${desc}</p></div>${action}</div>`;
const empty = (title, desc, action = "") =>
  `<div class="empty"><h3>${title}</h3><div>${desc}</div>${action}</div>`;
const projectSelect = (id = "project-select") =>
  `<label>Project<select id="${id}">${(state.data?.projects || []).map((p) => `<option value="${esc(p.id)}" ${p.id === state.selectedProject ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>`;
const runButton =
  '<button class="button primary" data-new-run>Check website</button>';
function toast(message) {
  const t = $("#toast");
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 6000);
}
function renderNav() {
  const items = pages.map(
    ([key, label], i) =>
      `<button class="nav-item ${state.page === key ? "active" : ""}" data-page="${key}" ${state.page === key ? 'aria-current="page"' : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[i]}"></path></svg>${label}</button>`,
  );
  $("#nav").innerHTML = items.join("");
  $("#breadcrumb").textContent =
    pages.find((p) => p[0] === state.page)?.[1] || "Run details";
}
const safeNativeReport = run => [run.reports?.comparison,...Object.values(run.reports || {})].find(url => typeof url === 'string' && url.startsWith('/backstop_data/')) || '/#visual-results';
function nativeRunRow(run) {
  return `<tr><td><a class="run-link" href="${esc(safeNativeReport(run))}" target="_blank" rel="noopener">${esc(run.name)}</a><div class="muted">${esc(run.runId)}</div></td><td>Website checks</td><td><span class="badge ${({'issues-found':'needs-review',failed:'failed',stopped:''})[run.status] || ''}">${({'issues-found':'Findings to review',failed:'Failed',stopped:'Stopped'})[run.status] || 'Completed'}</span></td><td>See report</td><td>${date(run.createdAt)}</td></tr>`;
}
function runTable(runs) {
  if(!runs.length && state.nativeHistoryError) return '<p class="muted">Saved website checks are currently unavailable.</p>';
  return runs.length
    ? `<div class="table-wrap"><table><thead><tr><th>Run / project</th><th>Test type</th><th>Status</th><th>Findings</th><th>Started</th></tr></thead><tbody>${runs.map((r) => r.native ? nativeRunRow(r) : `<tr><td><button class="run-link" data-run="${esc(r.id)}">${esc(r.name || r.id?.slice(0, 12))}</button><div class="muted">${esc(project(r.projectId)?.name || "Project")}</div></td><td>${esc(r.type)}</td><td>${badge(r.status)}</td><td>${r.findings?.length ?? "—"}</td><td>${date(r.createdAt)}</td></tr>`).join("")}</tbody></table></div>`
    : empty(
        "Your first run starts here",
        "Add a project, then collect evidence from your website.",
        runButton,
      );
}
function overview() {
  const d = state.data;
  const s = d.stats || {};
  return (
    heading(
      "A clearer view of quality.",
      "One workspace for browser checks, visual changes and actionable evidence.",
      '<button class="button" data-add-project>Add project</button>',
    ) +
    `<div class="metrics">${[
      [
        "Total runs",
        d.runs.length,
        "Recorded in this workspace",
      ],
      [
        "Passed runs",
        s.passedRuns ?? d.runs.filter((r) => r.gate?.passed).length,
        "Met the configured quality gate",
      ],
      [
        "Failed runs",
        s.failedRuns ?? d.runs.filter((r) => r.gate?.passed === false).length,
        "Review evidence and findings",
      ],
      [
        "Open issues",
        s.openIssues ?? d.issues.filter((i) => i.status !== "resolved").length,
        "Across registered projects",
      ],
    ]
      .map(
        ([label, value, note]) =>
          `<div class="metric"><div class="metric-label">${label}</div><div class="metric-value">${value}</div><div class="metric-sub">${note}</div></div>`,
      )
      .join(
        "",
      )}</div><div class="grid-two"><div class="card"><div class="card-head"><div><h2>Recent runs</h2><p class="muted">Evidence, findings and release gates</p></div><button class="text-button" data-page="runs">View all runs →</button></div>${runTable(d.runs.slice(0, 6))}</div><div><div class="card"><div class="card-head"><h2>Your projects</h2><button class="text-button" data-add-project>Add project</button></div><div class="card-body">${d.projects.length ? d.projects.map((p) => `<div class="project-row"><div class="project-info"><span class="project-avatar">${esc(p.name?.slice(0, 1).toUpperCase())}</span><div><strong>${esc(p.name)}</strong><p>${esc(p.url)}</p></div></div></div>`).join("") : empty("No projects yet", "Register a website to start testing.")}</div></div><div class="callout"><strong>Evidence comes first.</strong>Every result links to its run. Browser screenshots, traces and reports remain available for review.</div></div></div>`
  );
}
function runsView(type) {
  const runs = state.data.runs.filter((r) => !type || r.type === type);
  return (
    heading(
      type === "visual" ? "Visual review" : "Run history",
      type === "visual"
        ? "Compare captured pages, review changes and version approved baselines."
        : "Follow completed and active runs. Inspect the evidence behind every result.",
      runButton,
    ) +
    `<div class="card"><div class="card-head"><h2>${type === "visual" ? "Visual comparisons" : "All runs"}</h2><span class="muted">${runs.length} recorded</span></div>${runTable(runs)}</div>`
  );
}
const manualChecks = [
  "Reach every interactive element using Tab and Shift+Tab.",
  "Verify visible focus and a logical focus order.",
  "Operate menus and dialogs with the keyboard.",
  "Check reading order and control names with a screen reader.",
  "Review content at 200% zoom and a narrow viewport.",
  "Ensure motion and color are not the only signals.",
];
function groupCard(group) {
  const criteria = (group.wcag?.criteria || [])
    .map((value) => `<span class="badge">WCAG ${esc(value)}</span>`)
    .join(" ");
  const level = group.wcag?.level
    ? `<span class="badge">Level ${esc(group.wcag.level)}</span>`
    : "";
  const resolved = group.openCount === 0;
  return `<details class="finding"><summary>${esc(group.title)} ${badge(group.severity)} ${badge(resolved ? "resolved" : "open")} ${criteria} ${level}</summary>${group.description ? `<p>${esc(group.description)}</p>` : ""}${group.selectors?.length ? group.selectors.map((selector) => `<code>${esc(selector)}</code>`).join("") : ""}<p class="muted">Rule ${esc(group.ruleId || "—")} · ${group.occurrenceCount} recorded · ${group.openCount} open · ${group.resolvedCount} resolved · last seen ${date(group.lastSeen)}</p>${group.helpUrl ? `<p><a href="${esc(group.helpUrl)}" target="_blank" rel="noopener">Rule reference ↗</a></p>` : ""}<label>Review note<input id="note-${esc(group.fingerprint)}" placeholder="What did you verify?"></label><button class="button" data-a11y-resolve="${esc(group.fingerprint)}" data-status="${resolved ? "open" : "resolved"}">${resolved ? "Reopen finding" : "Mark resolved"}</button></details>`;
}
function accessibility() {
  const data = state.accessibility;
  const groups = data?.groups || [];
  const severity = state.a11ySeverity || "all";
  const status = state.a11yStatus || "all";
  const shown = groups.filter(
    (group) =>
      (severity === "all" || group.severity === severity) &&
      (status === "all" ||
        (status === "open" ? group.openCount > 0 : group.resolvedCount > 0)),
  );
  const summary = data?.summary || {};
  const counts = summary.bySeverity || {};
  const metrics = [
    ["Findings", summary.total ?? 0, `${groups.length} grouped fingerprints`],
    [
      "Serious / critical",
      (counts.serious || 0) + (counts.critical || 0),
      "Fail the quality gate",
    ],
    [
      "Moderate / minor",
      (counts.moderate || 0) + (counts.minor || 0),
      "Reviewable findings",
    ],
    [
      "WCAG criteria",
      (summary.criteria || []).length,
      "Cited by detected rules",
    ],
  ];
  return (
    heading(
      "Accessibility",
      "Grouped axe-core findings with WCAG references, plus the manual checks automation cannot replace.",
      `<button class="button primary" data-new-run="accessibility">Scan a project</button>`,
    ) +
    `<div class="callout"><strong>Automated rules are one part of a review.</strong>Each finding cites its rule and WCAG criterion. Check keyboard operation, focus order, zoom and screen reader announcements alongside detected issues — a clean scan is not conformance.</div>` +
    `<div class="metrics">${metrics
      .map(
        ([label, value, note]) =>
          `<div class="metric"><div class="metric-label">${label}</div><div class="metric-value">${value}</div><div class="metric-sub">${note}</div></div>`,
      )
      .join("")}</div>` +
    `<div class="card"><div class="card-head"><h2>Issue history</h2><div class="toolbar"><label>Severity<select id="a11y-severity">${[
      "all",
      "critical",
      "serious",
      "moderate",
      "minor",
    ]
      .map(
        (value) =>
          `<option value="${value}" ${value === severity ? "selected" : ""}>${value === "all" ? "All severities" : value}</option>`,
      )
      .join("")}</select></label><label>Status<select id="a11y-status">${[
      ["all", "All statuses"],
      ["open", "Open"],
      ["resolved", "Resolved"],
    ]
      .map(
        ([value, label]) =>
          `<option value="${value}" ${value === status ? "selected" : ""}>${label}</option>`,
      )
      .join(
        "",
      )}</select></label></div></div><div class="card-body">${shown.length ? shown.map(groupCard).join("") : empty("No accessibility findings", groups.length ? "No findings match these filters." : "Run an accessibility scan to populate this history.")}</div></div>` +
    `<div class="card"><div class="card-head"><h2>Manual review checklist</h2><span class="muted">Not stored as automated results</span></div><div class="card-body"><p class="muted mb-5">A session aid, not a certification. Record checks against a scan run to keep them with its evidence.</p><div class="checks">${manualChecks
      .map(
        (text, index) =>
          `<label><input type="checkbox" id="manual-${index}"><span>${text}</span></label>`,
      )
      .join("")}</div></div></div>`
  );
}
function automation() {
  return (
    heading(
      "Web automation",
      "Compose an executable browser journey and inspect traces, screenshots and video.",
    ) +
    `<div class="card"><div class="card-head"><h2>Browser journey</h2><span class="badge">Playwright</span></div><form class="card-body" id="automation-form">${projectSelect()}<div class="form-grid"><label>Browser<select name="browser"><option>chromium</option><option>firefox</option><option>webkit</option></select></label><label>Execution<select name="matrix"><option value="single">Selected browser</option><option value="all">Chromium, Firefox and WebKit matrix</option></select></label></div><h3>Action steps</h3><div id="steps">${state.steps.map((s, i) => `<div class="step-row"><select aria-label="Step ${i + 1} action" data-step="${i}" data-field="action">${["click", "fill", "assertText", "assertVisible"].map((a) => `<option ${a === s.action ? "selected" : ""}>${a}</option>`).join("")}</select><input aria-label="Step ${i + 1} selector" data-step="${i}" data-field="selector" value="${esc(s.selector)}" placeholder="CSS selector" required><input aria-label="Step ${i + 1} value" data-step="${i}" data-field="value" value="${esc(s.value)}" placeholder="Value / expected text"><button class="icon-button" type="button" data-remove-step="${i}" aria-label="Remove step ${i + 1}">×</button></div>`).join("")}</div><button class="button" type="button" id="add-step">Add step</button><label class="mt-6">Request overrides (JSON, optional)<textarea name="mocks" placeholder='[{"url":"**/api/example","status":200,"body":{"ok":true}}]'></textarea></label><p class="form-note">Runs execute immediately. Journey drafts are held in this session; scheduled suites and CI orchestration are not connected.</p><button class="button primary">Run journey</button><div class="form-error" role="alert"></div></form></div><div class="card"><div class="card-head"><h2>Automation history</h2></div>${runTable(state.data.runs.filter((r) => r.type === "web"))}</div>`
  );
}
function apiView() {
  return (
    heading(
      "API testing",
      "Execute requests, assert responses and collect a reproducible result.",
    ) +
    `<div class="card"><div class="card-head"><h2>Request workbench</h2><span class="badge">HTTP</span></div><form class="card-body" id="api-form">${projectSelect()}<div class="form-grid request"><label>Method<select name="method">${["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].map((x) => `<option>${x}</option>`).join("")}</select></label><label>Request URL<input type="url" name="url" required placeholder="https://example.com/api/health"></label></div><div class="form-grid"><label>Headers (JSON)<textarea name="headers">{}</textarea></label><label>Body<textarea name="body" placeholder="Optional request body"></textarea></label></div><div class="form-grid"><label>Expected status<input name="status" type="number" min="100" max="599" value="200" required></label><label>Response contains<input name="bodyIncludes" placeholder="Optional expected text"></label></div><div class="inline-actions"><button class="button primary">Send and verify</button><button class="button" type="button" id="save-collection">Save collection</button></div><div class="form-error" role="alert"></div></form></div>${collectionPanel()}${harHistory()}<div class="card"><div class="card-head"><h2>Import HAR collection</h2></div><form class="card-body" id="har-form">${projectSelect("har-project")}<label>HAR file<input type="file" accept=".har,.json" name="har" required></label><p class="form-note">Imported network requests may contain sensitive headers. Review the file before importing.</p><button class="button">Import requests</button><div class="form-error" role="alert"></div><div id="har-result"></div></form></div><div class="card"><div class="card-head"><h2>API run history</h2></div>${runTable(state.data.runs.filter((r) => r.type === "api"))}</div>`
  );
}
function aiView() {
  const a = state.data.ai || {};
  return (
    heading(
      "AI assistant",
      "Summarize recorded findings with references to the run that produced them.",
    ) +
    `<div class="callout"><strong>${a.available || a.connected ? "Model endpoint connected" : "Model endpoint not connected"}</strong>${esc(a.message || a.reason || "A model file on disk does not start an inference server. Configure QL_AI_ENDPOINT after starting a compatible local server.")}</div><div class="card"><div class="card-head"><h2>Grounded run summary</h2><span class="badge">Review required</span></div><form class="card-body" id="ai-form"><label>Evidence source<select name="runId" required>${state.data.runs.filter(r=>!r.native).map((r) => `<option value="${esc(r.id)}">${esc(project(r.projectId)?.name)} · ${esc(r.type)} · ${date(r.createdAt)}</option>`).join("")}</select></label><p class="form-note">Only selected run findings are sent to the configured model endpoint. Review generated suggestions before using them.</p><div class="inline-actions"><button class="button primary" ${state.data.runs.some(r=>!r.native) ? "" : "disabled"}>Summarize findings</button><button class="button" type="button" id="suggest-tests" ${state.data.runs.some(r=>!r.native) ? "" : "disabled"}>Suggest next tests</button></div><div class="form-error" role="alert"></div><div id="ai-result"></div></form></div>`
  );
}
function responsiveView() {
  return (
    heading(
      "Responsive lab",
      "Capture multiple screen sizes using real browser rendering.",
      `<button class="button" data-page="runs">View captures</button>`,
    ) +
    `<div class="callout"><strong>Captured browser evidence</strong>These are screenshots from emulated viewports. They do not represent a physical device or an interactive remote session.</div><div class="card"><div class="card-head"><h2>Device capture</h2></div><form class="card-body" id="responsive-form">${projectSelect()}<div class="form-grid"><label>Device<select name="device" multiple size="6" required>${state.devices.map((d, i) => `<option value="${i}">${esc(d.name || d.id)} · ${d.viewport?.width || d.width} × ${d.viewport?.height || d.height}</option>`).join("")}</select></label><label>Orientation<select name="orientation"><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></label><label>Color scheme<select name="colorScheme"><option value="light">Light</option><option value="dark">Dark</option></select></label><label>Browser<select name="browser"><option>chromium</option><option>firefox</option><option>webkit</option></select></label></div><button class="button primary" ${state.devices.length ? "" : "disabled"}>Capture viewport</button><div class="form-error" role="alert"></div></form></div><div class="card"><div class="card-head"><h2>Responsive captures</h2></div>${runTable(state.data.runs.filter((r) => r.type === "responsive"))}</div>`
  );
}
function settings() {
  return (
    heading(
      "Workspace settings",
      "Inspect the capabilities and boundaries of this instance.",
    ) +
    `<div class="card"><div class="card-head"><h2>Instance configuration</h2></div><div class="card-body"><div class="settings-row"><div><strong>Execution environment</strong><p>Local browser workers and file-backed project evidence.</p></div><span class="badge">Local instance</span></div><div class="settings-row"><div><strong>AI inference</strong><p>${esc(state.data.ai?.message || "Configured through QL_AI_ENDPOINT. Model presence alone does not enable inference.")}</p></div><button class="text-button" data-page="ai">Inspect connection →</button></div><div class="settings-row"><div><strong>Website check settings</strong><p>Manage saved setups, comparison options and browser settings.</p></div><a class="button" href="/#visual">Open website checks</a></div><div class="settings-row"><div><strong>Public service deployment</strong><p>Authentication, isolated workers, tenancy, rate limits and external storage require a deployment review before public hosting.</p></div><span class="badge">Deployment preparation</span></div></div></div><div class="card"><div class="card-head"><h2>Backend capability information</h2></div><div class="card-body"><pre>${esc(JSON.stringify(state.data.capabilities || {}, null, 2))}</pre></div></div>`
  );
}
function render() {
  renderNav();
  const website = state.page === 'visual';
  $('#content').hidden = website;
  $('#website-workflow').hidden = !website;
  $('#new-run').textContent = website ? (state.websiteRunning?'Running…':'Run checks') : 'Check website';
  $('#new-run').disabled = website && !!state.websiteRunning;
  if (website) { showWebsiteWorkflow(); return; }
  $("#content").innerHTML = (
    {
      overview,
      runs: reportingView,
      accessibility,
      automation,
      api: apiView,
      ai: aiView,
      settings,
      responsive: responsiveView,
    }[state.page] || overview
  )();
  if(state.nativeHistoryError) $('#content').insertAdjacentHTML('afterbegin',`<div class="callout" role="alert">${esc(state.nativeHistoryError)} <button class="text-button" id="retry">Try again</button></div>`);
}
const skeleton = () =>
  `<div class="skeleton-stack" role="status"><span class="sr-only">Loading your workspace</span><span class="skeleton title"></span><span class="skeleton text"></span><span class="skeleton text"></span><div class="metrics">${Array.from(
    { length: 4 },
    () =>
      '<div class="metric"><span class="skeleton text"></span><span class="skeleton value"></span></div>',
  ).join("")}</div><span class="skeleton block"></span></div>`;
function setStale(message) {
  const el = $("#stale");
  if (!el) return;
  el.textContent = message;
  el.hidden = !message;
}
async function refresh(quiet = false) {
  try {
    state.session = await api("/auth/session");
    $(".workspace-label").firstChild.nodeValue =
      state.session.displayName + " ";
    $(".local-label").textContent =
      state.session.mode === "hosted"
        ? "Authenticated preview"
        : "Local instance";
    $("#auth-sign-out").hidden = state.session.mode !== "hosted";
    if (!quiet) $("#content").innerHTML = skeleton();
    const d = await api("/overview");
    let nativeRuns = [];
    state.nativeHistoryError = '';
    if (state.session.mode !== 'hosted') {
      try {
        const response = await fetch('/api/history');
        if (!response.ok) throw new Error('Website check history could not load. Refresh to try again.');
        nativeRuns = (await response.json()).map(run => ({...run,native:true,id:`website:${run.slug}:${run.runId}`,name:run.siteName || run.slug,type:'website',status:run.outcome,createdAt:run.finishedAt}));
      } catch (error) { state.nativeHistoryError = error.message; }
    }
    state.data = {
      ...d,
      projects: list(d.projects),
      runs: [...list(d.runs),...nativeRuns].sort((a,b) => String(b.createdAt).localeCompare(String(a.createdAt))),
      issues: list(d.issues),
    };
    state.baselines = list(await api("/baselines"));
    state.collections = list(await api("/collections"));
    state.hars = list(await api("/hars"));
    state.selectedProject ||= state.data.projects[0]?.id || "";
    setStale("");
    if (!state.run) render();
  } catch (e) {
    if (!quiet)
      $("#content").innerHTML =
        `<div class="error-state" role="alert"><h2>Workspace unavailable</h2><p>${esc(e.message)}</p><button class="button" id="retry">Try again</button></div>`;
    else {
      setStale("Reconnecting · showing last loaded data");
      toast(e.message);
    }
  }
}
async function loadAccessibility() {
  state.accessibility = await api("/accessibility");
}
async function go(page) {
  state.run = null;
  clearTimeout(state.poll);
  state.page = page.startsWith('visual-') ? 'visual' : page;
  if(location.hash!=='#'+page) history.pushState(null, "", "#" + page);
  $(".sidebar").classList.remove("open");
  $("#menu").setAttribute("aria-expanded", "false");
  if (page === "responsive" && !state.devices.length) {
    try {
      state.devices = list(await api("/devices"));
    } catch (e) {
      toast(e.message);
    }
  }
  if (page === "accessibility") {
    try {
      await loadAccessibility();
    } catch (e) {
      toast(e.message);
    }
  }
  render();
}
function openRun(type) {
  if (!type || type === 'visual') return go('visual');
  if (!state.data?.projects.length) {
    $("#project-dialog").showModal();
    return;
  }
  $("#run-project").innerHTML = state.data.projects
    .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
    .join("");
  if (state.selectedProject) $("#run-project").value = state.selectedProject;
  if (type && ["accessibility", "web", "visual"].includes(type))
    $("#run-form [name=type]").value = type;
  $("#run-dialog").showModal();
}
function workflowStep() {
  return location.hash === '#visual-results' ? 'results' : location.hash === '#visual-activity' ? 'activity' : 'setup';
}
function showWebsiteWorkflow() {
  const frame = $('#website-frame');
  const step = workflowStep();
  if(state.session?.mode==='hosted') {$('#workflow-loading').hidden=false;$('#workflow-loading').textContent='Website checks require the local execution worker. Hosted execution is not enabled on this instance.';frame.hidden=true;$('#new-run').disabled=true;return;}
  document.querySelectorAll('[data-workflow-tab]').forEach(link => {
    if (link.dataset.workflowTab === step) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  });
  if (!frame.getAttribute('src')) frame.src = `/engines?workspace=1#${step}`;
  else frame.contentWindow?.postMessage({type:'qualitylens:workflow-tab',step},location.origin);
}
$('#website-frame').addEventListener('load', () => {
  const frame=$('#website-frame'); frame.hidden=false; $('#workflow-loading').hidden=true;
  frame.contentWindow.postMessage({type:'qualitylens:theme',theme:themeRoot.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')},location.origin);
  frame.contentWindow.postMessage({type:'qualitylens:workflow-tab',step:workflowStep()},location.origin);
  frame.contentWindow.postMessage({type:'qualitylens:viewport',height:innerHeight},location.origin);
});
window.addEventListener('resize',()=>$('#website-frame').contentWindow?.postMessage({type:'qualitylens:viewport',height:innerHeight},location.origin));
window.addEventListener('message', event => {
  const frame=$('#website-frame');
  if (event.origin!==location.origin || event.source!==frame.contentWindow) return;
  if(event.data?.type==='qualitylens:workflow-size' && Number.isFinite(event.data.height)) frame.height=String(Math.min(30000,Math.max(600,event.data.height)));
  if(event.data?.type==='qualitylens:workflow-step' && state.page==='visual') {
    const step=event.data.step;
    if(!['setup','results','activity'].includes(step))return;
    const hash=step==='setup'?'#visual':'#visual-'+step;
    if(location.hash!==hash)history.pushState(null,'',hash);
    document.querySelectorAll('[data-workflow-tab]').forEach(link=>{if(link.dataset.workflowTab===step)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');});
  }
  if(event.data?.type==='qualitylens:workflow-complete') refresh(true);
  if(event.data?.type==='qualitylens:workflow-state') {
    state.websiteRunning=event.data.running===true;
    if(state.page==='visual') {$('#new-run').disabled=state.websiteRunning;$('#new-run').textContent=state.websiteRunning?'Running…':'Run checks';}
  }
  if(event.data?.type==='qualitylens:workflow-modal') {
    state.workflowModal=event.data.open===true;
    $('.topbar').inert=state.workflowModal;
    $('footer').inert=state.workflowModal;
    syncSidebar();
    if(state.workflowModal)frame.scrollIntoView({block:'start',behavior:'instant'});
  }
});
function restoreWorkspaceRoute(){
  const key=location.hash.slice(1);
  const page=key.startsWith('visual-')?'visual':key;
  if(pages.some(p=>p[0]===page)) {state.page=page;state.run=null;render();}
}
window.addEventListener('hashchange',restoreWorkspaceRoute);
window.addEventListener('popstate',restoreWorkspaceRoute);
function artifactURL(a) {
  const u = a?.url || "";
  return u.startsWith("/api/v3/runs/") ? u : "";
}
function artifactPanel(r) {
  const imgs =
    r.artifacts?.filter((a) =>
      ["current", "baseline", "diff"].includes(a.kind),
    ) || [];
  if (!imgs.length) return "";
  const current = imgs.find((a) => a.kind === "current");
  const baseline = imgs.find((a) => a.kind === "baseline");
  return `<div class="card"><div class="card-head"><h2>${r.type === "responsive" ? "Viewport captures" : "Visual evidence"}</h2>${r.type === "visual" ? '<button class="button primary" id="approve">Approve baseline</button>' : ""}</div><div class="card-body">${r.type === "responsive" ? `<div class="toolbar"><label>Capture zoom<select id="capture-zoom"><option value="100">100%</option><option value="75">75%</option><option value="50">50%</option></select></label><button class="button" id="rotate-capture">Rotate and recapture</button><button class="button" id="theme-capture">Switch color scheme and recapture</button></div><div class="capture-grid">${imgs.map((a) => `<div class="capture"><p class="muted">${esc(r.devices?.find((d) => d.artifact === a.name)?.name || a.name)}<br>${esc(r.devices?.find((d) => d.artifact === a.name)?.viewport?.width || "")} × ${esc(r.devices?.find((d) => d.artifact === a.name)?.viewport?.height || "")} · ${esc(r.devices?.find((d) => d.artifact === a.name)?.colorScheme || "")} · emulated</p><div class="device-frame"><img src="${esc(artifactURL(a))}" alt="Captured viewport ${esc(a.name)}" loading="lazy"></div><a class="button" href="${esc(artifactURL(a))}" download>Save capture</a></div>`).join("")}</div>` : `<div class="viewer-controls"><label>View<select id="visual-mode"><option value="current">Current</option>${baseline ? '<option value="baseline">Baseline</option><option value="overlay">Overlay</option>' : ""}${imgs.some((a) => a.kind === "diff") ? '<option value="diff">Difference</option>' : ""}</select></label>${baseline ? '<label>Overlay opacity<input type="range" id="opacity" min="0" max="100" value="50"></label>' : ""}<span class="muted">Captured screenshot</span></div><div class="viewer" id="viewer"><img id="visual-image" src="${esc(artifactURL(current || imgs[0]))}" alt="Current captured page"></div>${r.type === "visual" ? `<details class="mt-5"><summary class="small">Ignore a dynamic region</summary><p class="form-note">Enter pixel coordinates in the original screenshot. Regions apply to future visual comparisons for this project.</p><form id="ignore-form"><div class="form-grid">${["x", "y", "width", "height"].map((n) => `<label>${n[0].toUpperCase() + n.slice(1)}<input type="number" name="${n}" min="${n === "width" || n === "height" ? 1 : 0}" required value="${n === "width" || n === "height" ? 100 : 0}"></label>`).join("")}</div><button class="button">Save ignore region</button><div class="form-error" role="alert"></div></form></details>` : ""}`}</div></div>`;
}
function renderDetail(r) {
  renderNav();
  $("#breadcrumb").textContent = "Run details";
  const findings = r.findings || [];
  $("#content").innerHTML =
    `<button class="text-button" id="back-runs">← Back to runs</button><div class="page-heading mt-5"><div><span class="eyebrow">${esc(r.type)} RUN</span><h1>${esc(project(r.projectId)?.name || "Project")} <span class="small">${esc(r.id?.slice(0, 12))}</span></h1><p class="muted">Started ${date(r.createdAt)} · ${esc(r.browser || "Browser recorded in run configuration")}</p></div>${badge(r.status)}</div>${r.error ? `<div class="error-state">${esc(r.error)}</div>` : ""}${r.gate ? `<div class="callout"><strong>Quality gate ${r.gate.passed ? "passed" : "requires attention"}</strong>${esc((r.gate.reasons || []).join(" · ") || "No gate failures recorded.")}</div>` : ""}${artifactPanel(r)}<div class="grid-two"><div class="card"><div class="card-head"><h2>Findings</h2><span class="muted">${findings.length} recorded</span></div><div class="card-body">${findings.length ? findings.map((f) => `<details class="finding"><summary>${esc(f.title)} ${badge(f.severity)}</summary><p>${esc(f.description)}</p>${f.wcag?.criteria?.length ? `<p class="muted">WCAG ${f.wcag.criteria.map(esc).join(", ")}${f.wcag.level ? " · Level " + esc(f.wcag.level) : ""}</p>` : ""}${f.selector ? `<code>${esc(f.selector)}</code>` : ""}<p>Finding reference: ${esc(f.id)}</p></details>`).join("") : empty(["running", "queued"].includes(r.status) ? "Collecting evidence…" : "No findings recorded", "Review run status and artifacts for execution completeness.")}</div></div><div><div class="card"><div class="card-head"><h2>Artifacts</h2></div><div class="card-body artifact-links">${r.artifacts?.length ? r.artifacts.map((a) => `<a href="${esc(artifactURL(a))}" target="_blank" rel="noopener">${esc(a.name || a.kind)} ↗</a>`).join("") : '<p class="muted">No artifacts available yet.</p>'}</div></div><div class="card"><div class="card-head"><h2>Run summary</h2></div><div class="card-body"><pre>${esc(typeof r.summary === "string" ? r.summary : JSON.stringify(r.summary || {}, null, 2))}</pre></div></div></div></div>`;
}
async function showRun(id) {
  clearTimeout(state.poll);
  try {
    state.run = await api("/runs/" + encodeURIComponent(id));
    renderDetail(state.run);
    if (state.run.type === "accessibility") renderManualChecks(state.run);
    if (["queued", "running"].includes(state.run.status))
      state.poll = setTimeout(() => showRun(id), 2500);
    else await refresh(true);
  } catch (e) {
    toast(e.message);
  }
}
async function submit(form, work) {
  const b = $("button[type=submit],button:not([type])", form);
  const e = $(".form-error", form);
  if (e) e.textContent = "";
  if (b) b.disabled = true;
  try {
    await work(new FormData(form));
  } catch (err) {
    if (e) e.textContent = err.message;
    else toast(err.message);
  } finally {
    if (b) b.disabled = false;
  }
}
document.addEventListener("click", async (e) => {
  const target = e.target.closest("button,a");
  if (!target) return;
  if (target.dataset.page) return go(target.dataset.page);
  if (target.dataset.run) return showRun(target.dataset.run);
  if (target.hasAttribute("data-new-run"))
    return openRun(target.dataset.newRun);
  if (target.hasAttribute("data-add-project"))
    return $("#project-dialog").showModal();
  if (target.hasAttribute("data-close"))
    return target.closest("dialog").close();
  if (target.id === "new-run") {
    if(state.page==='visual') return $('#website-frame').contentWindow?.postMessage({type:'qualitylens:workflow-run'},location.origin);
    return openRun();
  }
  if (["refresh", "retry"].includes(target.id)) return refresh();
  if (target.id === "back-runs") return go("runs");
  if (target.id === "menu") {
    const open = $(".sidebar").classList.toggle("open");
    target.setAttribute("aria-expanded", String(open));
  }
  if (target.id === "add-step") {
    state.steps.push({ action: "click", selector: "", value: "" });
    render();
  }
  if (target.dataset.removeStep !== undefined) {
    state.steps.splice(Number(target.dataset.removeStep), 1);
    render();
  }
  if (target.dataset.resolve) {
    try {
      await post(
        "/issues/" + encodeURIComponent(target.dataset.resolve) + "/manual",
        {
          status: target.dataset.status,
          note:
            document.getElementById("note-" + target.dataset.resolve)?.value ||
            "",
        },
      );
      await refresh();
      toast("Review updated.");
    } catch (err) {
      toast(err.message);
    }
  }
  if (target.dataset.a11yResolve) {
    try {
      await post("/accessibility/resolve", {
        fingerprint: target.dataset.a11yResolve,
        status: target.dataset.status,
        note:
          document.getElementById("note-" + target.dataset.a11yResolve)
            ?.value || "",
      });
      await refresh(true);
      await loadAccessibility();
      render();
      toast("Review updated.");
    } catch (err) {
      toast(err.message);
    }
  }
  if (target.id === "approve") {
    try {
      await post("/runs/" + encodeURIComponent(state.run.id) + "/approve", {
        note: "Approved from visual review",
      });
      toast("A new baseline version was approved.");
      showRun(state.run.id);
    } catch (err) {
      toast(err.message);
    }
  }
});
document.addEventListener("input", (e) => {
  if (e.target.dataset.step !== undefined)
    state.steps[Number(e.target.dataset.step)][e.target.dataset.field] =
      e.target.value;
  if (e.target.id === "opacity" && $(".overlay"))
    $(".overlay").style.opacity = e.target.value / 100;
});
document.addEventListener("change", (e) => {
  if (e.target.id === "project-select") state.selectedProject = e.target.value;
  if (e.target.id === "a11y-severity") {
    state.a11ySeverity = e.target.value;
    render();
  }
  if (e.target.id === "a11y-status") {
    state.a11yStatus = e.target.value;
    render();
  }
  if (e.target.id === "visual-mode") {
    const mode = e.target.value;
    const artifacts = state.run.artifacts;
    const a = artifacts.find(
      (a) => a.kind === (mode === "overlay" ? "baseline" : mode),
    );
    const viewer = $("#viewer");
    viewer.innerHTML = `<img id="visual-image" src="${esc(artifactURL(a))}" alt="${esc(mode)} captured page">`;
    if (mode === "overlay") {
      const current = artifacts.find((a) => a.kind === "current");
      viewer.insertAdjacentHTML(
        "beforeend",
        `<img class="overlay" src="${esc(artifactURL(current))}" alt="Current page overlay" style="opacity:${($("#opacity")?.value || 50) / 100}">`,
      );
    }
  }
});
document.addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target;
  submit(form, async (f) => {
    if (form.id === "auth-form") {
      await post("/auth/session", { token: f.get("token") });
      form.reset();
      document.getElementById("auth-dialog").close();
      await refresh();
      toast("Signed in.");
    }
    if (form.id === "project-form") {
      const created = await post("/projects", {
        name: f.get("name"),
        url: f.get("url"),
      });
      state.selectedProject = created.id;
      state.run = null;
      state.page = "overview";
      history.replaceState(null, "", "#overview");
      $("#project-dialog").close();
      await refresh();
      toast("Website saved. Choose New run to check it.");
    }
    if (form.id === "run-form") {
      const r = await post("/runs", {
        projectId: f.get("projectId"),
        type: f.get("type"),
        browser: f.get("browser"),
        viewport: {
          width: Number(f.get("width")),
          height: Number(f.get("height")),
        },
      });
      $("#run-dialog").close();
      await refresh(true);
      await showRun(r.id || r.run?.id);
    }
    if (form.id === "automation-form") {
      const mocks = f.get("mocks") ? JSON.parse(f.get("mocks")) : [];
      const browsers =
        f.get("matrix") === "all"
          ? ["chromium", "firefox", "webkit"]
          : [f.get("browser")];
      let r;
      for (const browser of browsers)
        r = await post("/runs", {
          projectId: $("#project-select").value,
          type: "web",
          browser,
          steps: state.steps,
          mocks,
        });
      await refresh(true);
      await showRun(r.id || r.run?.id);
      toast(
        `${browsers.length} browser run${browsers.length > 1 ? "s" : ""} started.`,
      );
    }
    if (form.id === "api-form") {
      const r = await post("/runs", {
        projectId: $("#project-select").value,
        type: "api",
        collection: {
          requests: [
            {
              name: "Workbench request",
              url: f.get("url"),
              method: f.get("method"),
              headers: JSON.parse(f.get("headers") || "{}"),
              body: f.get("body"),
              assertions: {
                status: Number(f.get("status")),
                bodyIncludes: f.get("bodyIncludes"),
              },
            },
          ],
        },
      });
      await refresh(true);
      showRun(r.id || r.run?.id);
    }
    if (form.id === "har-form") {
      const file = f.get("har");
      const r = await post("/har", {
        projectId: $("#har-project").value,
        har: JSON.parse(await file.text()),
      });
      $("#har-result").innerHTML =
        `<pre>${esc(JSON.stringify(r, null, 2))}</pre>`;
      state.hars = list(await api("/hars"));
      toast("HAR imported.");
    }
    if (form.id === "ai-form") {
      const r = await post("/ai/summary", { runId: f.get("runId") });
      $("#ai-result").innerHTML =
        `<pre>${esc(r.summary || r.text || JSON.stringify(r, null, 2))}</pre>`;
    }
    if (form.id === "ignore-form") {
      const region = Object.fromEntries(
        ["x", "y", "width", "height"].map((n) => [n, Number(f.get(n))]),
      );
      const regions = [
        ...(project(state.run.projectId)?.ignoreRegions || []),
        region,
      ];
      await post(
        "/projects/" +
          encodeURIComponent(state.run.projectId) +
          "/ignore-regions",
        { regions },
      );
      await refresh(true);
      toast("Ignore region saved for future comparisons.");
    }
    if (form.id === "responsive-form") {
      const devices = f.getAll("device").map((i) => state.devices[Number(i)]);
      const r = await post("/runs", {
        projectId: $("#project-select").value,
        type: "responsive",
        browser: f.get("browser"),
        devices: devices.map((device) => device.id || device.name),
        orientation: f.get("orientation"),
        colorScheme: f.get("colorScheme"),
      });
      await refresh(true);
      showRun(r.id || r.run?.id);
    }
  });
});
for (const dialog of document.querySelectorAll("dialog"))
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      )
        dialog.close();
    }
  });
document.addEventListener("change", (e) => {
  if (e.target.id === "capture-zoom")
    document
      .querySelectorAll(".device-frame")
      .forEach(
        (frame) =>
          (frame.style.maxWidth = `${(380 * Number(e.target.value)) / 100}px`),
      );
});
document.addEventListener("click", async (e) => {
  if (!["rotate-capture", "theme-capture"].includes(e.target.id)) return;
  const r = state.run;
  if (!r || r.type !== "responsive") return;
  try {
    e.target.disabled = true;
    const spec = { ...r.spec, projectId: r.projectId, type: "responsive" };
    if (e.target.id === "rotate-capture")
      spec.orientation =
        spec.orientation === "landscape" ? "portrait" : "landscape";
    else spec.colorScheme = spec.colorScheme === "dark" ? "light" : "dark";
    const next = await post("/runs", spec);
    await refresh(true);
    showRun(next.id);
  } catch (err) {
    toast(err.message);
    e.target.disabled = false;
  }
});
function baselineHistory() {
  return (
    `<div class="card"><div class="card-head"><h2>Baseline version history</h2><span class="muted">Immutable approvals</span></div>${state.baselines?.length ? `<div class="table-wrap"><table><thead><tr><th>Project</th><th>Version</th><th>Approved</th><th>Source run</th></tr></thead><tbody>${state.baselines.map((b) => `<tr><td>${esc(project(b.projectId)?.name)}</td><td>v${esc(b.version)}</td><td>${date(b.createdAt)}</td><td><button class="run-link" data-run="${esc(b.runId)}">${esc(b.runId.slice(0, 12))}</button></td></tr>`).join("")}</tbody></table></div>` : empty("No approved baselines", "Capture a visual run and approve its current screenshot to create the first version.")}</div>`
  );
}
function renderManualChecks(run) {
  $("#content").insertAdjacentHTML(
    "beforeend",
    `<div class="card"><div class="card-head"><h2>Recorded manual review</h2><span class="muted">Attached to this run</span></div><form class="card-body" id="record-manual-form">${[
      ["keyboard", "Keyboard operation"],
      ["screen-reader", "Screen reader review"],
      ["zoom", "Zoom and reflow"],
    ]
      .map(([id, label]) => {
        const check = run.manualChecks?.find((c) => c.id === id);
        return `<div class="form-grid"><label>${label}<select name="${id}">${["pending", "passed", "failed", "not-applicable"].map((status) => `<option ${check?.status === status ? "selected" : ""}>${status}</option>`).join("")}</select></label><label>Review note<input name="${id}-note" value="${esc(check?.note)}" placeholder="Evidence and limitations"></label></div>`;
      })
      .join(
        "",
      )}<button class="button primary">Save manual review</button><div class="form-error" role="alert"></div></form></div>`,
  );
}
document.addEventListener("submit", (e) => {
  if (e.target.id !== "record-manual-form") return;
  submit(e.target, async (f) => {
    await post("/runs/" + encodeURIComponent(state.run.id) + "/manual-checks", {
      checks: ["keyboard", "screen-reader", "zoom"].map((id) => ({
        id,
        status: f.get(id),
        note: f.get(id + "-note"),
      })),
    });
    toast("Manual review saved with this run.");
  });
});
function collectionPanel() {
  return `<div class="card"><div class="card-head"><h2>Saved collections</h2></div>${state.collections?.length ? `<div class="card-body">${state.collections.map((c) => `<div class="project-row"><div><h3>${esc(c.name)}</h3><p class="muted">${esc(project(c.projectId)?.name)} · ${c.requests?.length || 0} requests</p></div><button class="button" data-collection="${esc(c.id)}">Run collection</button></div>`).join("")}</div>` : empty("No collections saved", "Save a request definition to run it again. Raw authorization headers are omitted from saved definitions.")}</div>`;
}
function reportingView() {
  const trends = state.data.reliability?.trends || [];
  return (
    runsView() + (state.baselines?.length ? baselineHistory() : '') +
    `<div class="card"><div class="card-head"><h2>Outcome history</h2><span class="muted">Repeated execution patterns</span></div><div class="card-body"><p class="muted mb-5">Changing outcomes show inconsistency. They do not establish flakiness: targets, environments and test definitions may change between runs.</p>${trends.length ? trends.map((t) => `<div class="project-row"><div><h3>${esc(project(t.projectId)?.name)} · ${esc(t.type)}</h3><p class="muted">${t.total} runs · ${t.passed} passed · ${t.failed} failed · ${t.errors} errors</p></div>${badge(t.outcomeInconsistency ? "inconsistent" : "consistent")}</div>`).join("") : empty("More runs will reveal patterns", "Run a comparable test repeatedly to inspect its outcome history.")}</div></div>`
  );
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.id === "save-collection") {
    await submit($("#api-form"), async (f) => {
      await post("/collections", {
        projectId: $("#project-select").value,
        name: "Request: " + f.get("method") + " " + f.get("url"),
        requests: [
          {
            name: "Workbench request",
            url: f.get("url"),
            method: f.get("method"),
            headers: JSON.parse(f.get("headers") || "{}"),
            assertions: {
              status: Number(f.get("status")),
              bodyIncludes: f.get("bodyIncludes"),
            },
          },
        ],
      });
      await refresh();
      toast("Collection saved.");
    });
  }
  if (b.dataset.collection) {
    try {
      b.disabled = true;
      const c = state.collections.find((c) => c.id === b.dataset.collection);
      const r = await post("/runs", {
        projectId: c.projectId,
        type: "api",
        collectionId: c.id,
      });
      await refresh(true);
      showRun(r.id);
    } catch (err) {
      toast(err.message);
      b.disabled = false;
    }
  }
  if (b.id === "suggest-tests") {
    await submit($("#ai-form"), async (f) => {
      const result = await post("/ai/suggest", { runId: f.get("runId") });
      $("#ai-result").innerHTML = `<pre>${esc(result.summary)}</pre>`;
    });
  }
});
function harHistory() {
  return `<div class="card"><div class="card-head"><h2>Imported network captures</h2></div>${state.hars?.length ? `<div class="table-wrap"><table><thead><tr><th>Project</th><th>Imported</th><th>Requests</th><th>Capture reference</th></tr></thead><tbody>${state.hars.map((h) => `<tr><td>${esc(project(h.projectId)?.name)}</td><td>${date(h.createdAt)}</td><td>${h.entries?.length || 0}</td><td>${esc(h.id.slice(0, 12))}</td></tr>`).join("")}</tbody></table></div>` : empty("No HAR captures imported", "Choose a HAR file below to inspect and store redacted request metadata.")}</div>`;
}
const mobileQuery = matchMedia("(max-width:750px)");
function syncSidebar() {
  const sidebar = $(".sidebar");
  sidebar.inert = !!state.workflowModal || (mobileQuery.matches && !sidebar.classList.contains("open"));
}
mobileQuery.addEventListener("change", () => {
  syncSidebar();
});
document.addEventListener("click", (e) => {
  if (e.target.closest("#menu") || e.target.closest("[data-page]"))
    syncSidebar();
  else if (mobileQuery.matches && !e.target.closest(".sidebar")) {
    $(".sidebar").classList.remove("open");
    $("#menu").setAttribute("aria-expanded", "false");
    syncSidebar();
  }
});
document.addEventListener("keydown", (e) => {
  if (
    e.key === "Escape" &&
    mobileQuery.matches &&
    $(".sidebar").classList.contains("open")
  ) {
    $(".sidebar").classList.remove("open");
    $("#menu").setAttribute("aria-expanded", "false");
    syncSidebar();
    $("#menu").focus();
  }
});
syncSidebar();
const themeRoot = document.documentElement;
function applyTheme(theme) {
  try {
    if (theme) {
      themeRoot.dataset.theme = theme;
      localStorage.setItem("ql-theme", theme);
    } else {
      delete themeRoot.dataset.theme;
      localStorage.removeItem("ql-theme");
    }
  } catch (_) {
    /* storage unavailable */
  }
  $('#website-frame')?.contentWindow?.postMessage({type:'qualitylens:theme',theme:theme || (matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')},location.origin);
}
try {
  applyTheme(localStorage.getItem("ql-theme"));
} catch (_) {
  /* storage unavailable */
}
$("#theme")?.addEventListener("click", () => {
  const current = themeRoot.dataset.theme;
  const prefersDark = matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(
    current
      ? current === "dark"
        ? "light"
        : "dark"
      : prefersDark
        ? "light"
        : "dark",
  );
});
$("#auth-dialog").addEventListener("cancel", (e) => e.preventDefault());
const signOutButton = document.createElement("button");
signOutButton.id = "auth-sign-out";
signOutButton.className = "button";
signOutButton.textContent = "Sign out";
signOutButton.hidden = true;
$(".local-label").insertAdjacentElement("afterend", signOutButton);
signOutButton.addEventListener("click", async () => {
  try {
    await api("/auth/session", { method: "DELETE" });
    clearTimeout(state.poll);
    state.run = null;
    state.data = null;
    state.selectedProject = "";
    $("#content").replaceChildren();
    $(".local-label").textContent = "Signed out";
    $("#auth-dialog").showModal();
  } catch (error) {
    toast(error.message);
  }
});
const basicArtifactPanel = artifactPanel;
artifactPanel = (run) => {
  const base = basicArtifactPanel(run);
  const annotated = run.artifacts?.find((a) => a.kind === "annotated");
  if (!annotated) return base;
  return (
    base +
    `<div class="card"><div class="card-head"><h2>Highlighted accessibility findings</h2><a class="button" href="${esc(artifactURL(annotated))}" download>Save annotated capture</a></div><div class="card-body"><p class="muted">${Number(run.accessibilityHighlights?.highlighted || 0)} elements highlighted; ${Number(run.accessibilityHighlights?.omitted || 0)} omitted. Numbers correspond to the recorded issue evidence.</p><div class="viewer"><img src="${esc(artifactURL(annotated))}" alt="Captured page with numbered accessibility issue highlights"></div></div></div>`
  );
};
const basicReportingView = reportingView;
reportingView = () =>
  basicReportingView() +
  `<div class="card"><div class="card-head"><h2>Failure groups</h2><span class="muted">Matching finding fingerprints</span></div><div class="card-body">${state.data.failureGroups?.length ? state.data.failureGroups.map((group) => `<div class="project-row"><div><h3>${esc(state.data.issues.find((issue) => issue.fingerprint === group.fingerprint)?.title || "Recorded finding")}</h3><p class="muted">${Number(group.count)} recorded occurrences</p></div></div>`).join("") : empty("No recorded failure groups", "Findings from completed runs will be grouped by their error fingerprints.")}</div></div>`;
$("#run-form .form-note").insertAdjacentHTML(
  "beforebegin",
  '<details><summary>Quality gates</summary><div class="form-grid"><label>Allowed errors<input name="maxErrors" type="number" min="0" max="10000" value="0"></label><label>Allowed serious findings<input name="maxSerious" type="number" min="0" max="10000" value="0"></label><label>Allowed moderate findings<input name="maxModerate" type="number" min="0" max="10000" placeholder="No automatic cap"></label><label>Visual changed-pixel limit (%)<input name="visualLimit" type="number" min="0" max="100" step="0.01" value="0.1"></label></div><p class="form-note">Budget rules affect this run. A missing visual baseline always requires review.</p></details>',
);
// Scrollable regions must be reachable by keyboard (axe: scrollable-region-focusable).
function makeScrollablesFocusable(root = $("#content")) {
  root.querySelectorAll(".table-wrap, .viewer").forEach((el) => {
    if (!el.hasAttribute("tabindex")) el.tabIndex = 0;
    if (!el.hasAttribute("role")) el.setAttribute("role", "region");
    if (!el.hasAttribute("aria-label"))
      el.setAttribute(
        "aria-label",
        el.classList.contains("viewer")
          ? "Scrollable evidence viewer"
          : "Scrollable table",
      );
  });
}
new MutationObserver(() => makeScrollablesFocusable()).observe($("#content"), {
  childList: true,
  subtree: true,
});
state.page = location.hash.startsWith('#visual-') ? 'visual' : pages.some((p) => p[0] === location.hash.slice(1))
  ? location.hash.slice(1)
  : "overview";
renderNav();
refresh().then(async () => {
  if (state.page === "responsive") {
    try {
      state.devices = list(await api("/devices"));
      render();
    } catch (e) {
      toast(e.message);
    }
  }
  if (state.page === "accessibility") {
    try {
      await loadAccessibility();
      render();
    } catch (e) {
      toast(e.message);
    }
  }
});


