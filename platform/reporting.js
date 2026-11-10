"use strict";
const { hash } = require("./runner");
const { redact } = require("./security");
function reliability(runs) {
  const groups = new Map();
  for (const run of runs) {
    const identity = hash(
      redact({
        projectId: run.projectId,
        type: run.type,
        browser: run.browser,
        viewport: run.viewport,
        steps: run.spec?.steps,
        devices: run.spec?.devices,
        collectionId: run.spec?.collectionId,
        collection: run.spec?.collection,
        threshold: run.spec?.threshold,
        gates: run.spec?.gates,
      }),
    );
    if (!groups.has(identity)) groups.set(identity, []);
    groups.get(identity).push(run);
  }
  return [...groups].map(([identity, history]) => {
    history.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const outcomes = history.filter((r) =>
      ["passed", "failed", "error"].includes(r.status),
    );
    return {
      identity,
      projectId: history[0].projectId,
      type: history[0].type,
      total: history.length,
      completed: outcomes.length,
      passed: outcomes.filter((r) => r.status === "passed").length,
      failed: outcomes.filter((r) => r.status === "failed").length,
      errors: outcomes.filter((r) => r.status === "error").length,
      outcomeInconsistency: new Set(outcomes.map((r) => r.status)).size > 1,
      provenFlakiness: false,
      history: history.map((r) => ({
        runId: r.id,
        createdAt: r.createdAt,
        status: r.status,
      })),
      limitation:
        "Different outcomes may reflect application changes, environment changes, or test instability; this is not proof of flakiness.",
    };
  });
}
module.exports = { reliability };
