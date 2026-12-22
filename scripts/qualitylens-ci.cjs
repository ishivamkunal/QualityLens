#!/usr/bin/env node
"use strict";
const fs = require("node:fs/promises");
async function main() {
  const file = process.argv[2];
  if (!file)
    throw new Error("Usage: node scripts/qualitylens-ci.cjs <run-config.json>");
  const config = JSON.parse(await fs.readFile(file, "utf8"));
  const base = new URL(process.env.QUALITYLENS_URL || "http://127.0.0.1:7891");
  if (
    base.protocol !== "https:" &&
    !(
      base.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)
    )
  )
    throw new Error("Use HTTPS or loopback HTTP for the CI endpoint");
  const headers = {
    "Content-Type": "application/json",
    ...(process.env.QUALITYLENS_API_TOKEN
      ? { Authorization: `Bearer ${process.env.QUALITYLENS_API_TOKEN}` }
      : {}),
  };
  const request = async (path, body) => {
    const res = await fetch(new URL("/api/v3" + path, base), {
      method: body ? "POST" : "GET",
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  };
  let projectId = config.projectId;
  if (!projectId) {
    if (!config.project?.name || !config.project?.url)
      throw new Error("Provide projectId or project name/url");
    projectId = (await request("/projects", config.project)).id;
  }
  const browsers = config.browsers || [config.browser || "chromium"];
  if (!Array.isArray(browsers) || !browsers.length || browsers.length > 3)
    throw new Error("Choose 1–3 browsers");
  const output = [];
  for (const browser of browsers) {
    const run = await request("/runs", { ...config, projectId, browser });
    const deadline = Date.now() + (config.timeoutMs || 180000);
    let record = run;
    while (["queued", "running"].includes(record.status)) {
      if (Date.now() > deadline)
        throw new Error(
          `Run ${run.id} timed out; it remains visible in QualityLens`,
        );
      await new Promise((r) => setTimeout(r, 1000));
      record = await request("/runs/" + run.id);
    }
    output.push({
      id: record.id,
      browser,
      status: record.status,
      gate: record.gate,
      artifacts: record.artifacts,
    });
    console.log(`${browser}: ${record.status} (${record.id})`);
  }
  await fs.writeFile(
    process.env.QUALITYLENS_CI_REPORT || "qualitylens-ci-report.json",
    JSON.stringify(output, null, 2),
  );
  if (output.some((r) => r.status !== "passed" || !r.gate?.passed))
    process.exitCode = 1;
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
