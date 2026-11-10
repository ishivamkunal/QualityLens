#!/usr/bin/env node
"use strict";
const readline = require("node:readline");
const base = new URL(process.env.QUALITYLENS_URL || "http://127.0.0.1:7894");
if (
  base.protocol !== "https:" &&
  !(
    base.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)
  )
)
  throw new Error("Use HTTPS or a loopback HTTP QualityLens URL");
if (base.username || base.password || base.search || base.hash)
  throw new Error(
    "Credentials and query parameters are not permitted in QUALITYLENS_URL",
  );
const schema = (properties) => ({
  type: "object",
  properties,
  additionalProperties: false,
});
const id = { type: "string", minLength: 1, maxLength: 120 };
const definitions = [
  {
    name: "qualitylens_overview",
    description:
      "Read the authenticated workspace overview and execution history.",
    inputSchema: schema({}),
    path: "/overview",
  },
  {
    name: "qualitylens_projects",
    description: "List projects in the authenticated workspace.",
    inputSchema: schema({}),
    path: "/projects",
  },
  {
    name: "qualitylens_runs",
    description: "List execution runs and actual quality-gate outcomes.",
    inputSchema: schema({}),
    path: "/runs",
  },
  {
    name: "qualitylens_findings",
    description:
      "Retrieve recorded findings for review; optional project filter.",
    inputSchema: schema({ projectId: id }),
    path: "/issues",
  },
  {
    name: "qualitylens_run_detail",
    description: "Read a run, its findings, coverage and artifact links.",
    inputSchema: { ...schema({ runId: id }), required: ["runId"] },
    path: (a) => "/runs/" + encodeURIComponent(a.runId),
  },
  {
    name: "qualitylens_ai_status",
    description:
      "Check actual model runtime availability; file presence is reported separately.",
    inputSchema: schema({}),
    path: "/ai/status",
  },
  {
    name: "qualitylens_explain_run",
    description:
      "Generate an advisory evidence-grounded explanation using the configured model. Does not change outcomes.",
    inputSchema: { ...schema({ runId: id }), required: ["runId"] },
    path: "/ai/summary",
    method: "POST",
  },
  {
    name: "qualitylens_suggest_tests",
    description:
      "Draft reviewable test suggestions grounded in a recorded run. Does not execute or edit tests.",
    inputSchema: { ...schema({ runId: id }), required: ["runId"] },
    path: "/ai/suggest",
    method: "POST",
  },
  {
    name: "qualitylens_start_run",
    description:
      "Submit a testing run after the human has authorized testing the project target. Writes an execution record and launches a browser or sends API requests.",
    inputSchema: {
      ...schema({
        projectId: id,
        type: { enum: ["visual", "accessibility", "web", "api", "responsive"] },
        browser: { enum: ["chromium", "firefox", "webkit"] },
        collectionId: id,
        steps: {
          type: "array",
          maxItems: 50,
          items: {
            type: "object",
            properties: {
              action: {
                enum: ["click", "fill", "assertVisible", "assertText"],
              },
              selector: { type: "string" },
              value: { type: "string" },
            },
            required: ["action", "selector"],
          },
        },
        devices: { type: "array", maxItems: 12, items: { type: "string" } },
        viewport: {
          type: "object",
          properties: {
            width: { type: "integer" },
            height: { type: "integer" },
          },
          required: ["width", "height"],
        },
        threshold: { type: "number", minimum: 0, maximum: 1 },
      }),
      required: ["projectId", "type"],
    },
    path: "/runs",
    method: "POST",
  },
];
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
async function dispatch(message) {
  if (message.id === undefined) return;
  const answer = (result) => send({ jsonrpc: "2.0", id: message.id, result });
  const error = (code, messageText) =>
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code, message: messageText },
    });
  if (message.method === "initialize")
    return answer({
      protocolVersion: ["2024-11-05", "2025-03-26", "2025-06-18"].includes(
        message.params?.protocolVersion,
      )
        ? message.params.protocolVersion
        : "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "qualitylens", version: "3.0.0" },
    });
  if (message.method === "ping") return answer({});
  if (message.method === "tools/list")
    return answer({
      tools: definitions.map(({ name, description, inputSchema, method }) => ({
        name,
        description,
        inputSchema,
        annotations: {
          readOnlyHint: !method,
          destructiveHint: false,
          openWorldHint: !!method,
        },
      })),
    });
  if (message.method !== "tools/call") return error(-32601, "Method not found");
  const def = definitions.find((d) => d.name === message.params?.name);
  if (!def) return error(-32602, "Unknown tool");
  const args = message.params.arguments || {};
  if (typeof args !== "object" || Array.isArray(args))
    return error(-32602, "Arguments must be an object");
  if (
    Object.keys(args).some((k) => !Object.hasOwn(def.inputSchema.properties, k))
  )
    return error(-32602, "Unexpected argument");
  for (const [k, s] of Object.entries(def.inputSchema.properties)) {
    if (args[k] === undefined) {
      if (def.inputSchema.required?.includes(k))
        return error(-32602, `Missing ${k}`);
      continue;
    }
    if (
      s.type === "string" &&
      (typeof args[k] !== "string" || !args[k].length || args[k].length > 120)
    )
      return error(-32602, `Invalid ${k}`);
    if (s.enum && !s.enum.includes(args[k]))
      return error(-32602, `Invalid ${k}`);
    if (
      s.type === "array" &&
      (!Array.isArray(args[k]) || args[k].length > s.maxItems)
    )
      return error(-32602, `Invalid ${k}`);
    if (
      s.type === "object" &&
      (!args[k] || typeof args[k] !== "object" || Array.isArray(args[k]))
    )
      return error(-32602, `Invalid ${k}`);
    if (
      s.type === "number" &&
      (!Number.isFinite(args[k]) || args[k] < s.minimum || args[k] > s.maximum)
    )
      return error(-32602, `Invalid ${k}`);
  }
  try {
    const uri = new URL(
      "/api/v3" + (typeof def.path === "function" ? def.path(args) : def.path),
      base,
    );
    if (def.name === "qualitylens_findings" && args.projectId)
      uri.searchParams.set("projectId", args.projectId);
    const response = await fetch(uri, {
      method: def.method || "GET",
      headers: {
        "Content-Type": "application/json",
        ...(process.env.QUALITYLENS_API_TOKEN
          ? { Authorization: `Bearer ${process.env.QUALITYLENS_API_TOKEN}` }
          : {}),
      },
      body: def.method ? JSON.stringify(args) : undefined,
      signal: AbortSignal.timeout(120000),
    });
    const result = await response.json();
    return answer({
      content: [{ type: "text", text: JSON.stringify(result) }],
      isError: !response.ok,
    });
  } catch (e) {
    return answer({
      content: [
        { type: "text", text: `QualityLens request failed: ${e.message}` },
      ],
      isError: true,
    });
  }
}
const input = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});
let queue = Promise.resolve();
input.on("line", (line) => {
  if (line.length > 1048576) {
    send({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Message too large" },
    });
    return;
  }
  queue = queue
    .then(() => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        send({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Invalid JSON" },
        });
        return;
      }
      return dispatch(message);
    })
    .catch(() => {});
});
