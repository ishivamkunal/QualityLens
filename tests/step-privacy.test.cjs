const { test } = require("node:test");
const assert = require("node:assert/strict");
const { redact } = require("../platform/security");
test("browser fill values are execution-only and excluded from persisted evidence", () => {
  const original = {
    steps: [
      {
        action: "fill",
        selector: "#credential",
        value: "private-fixture-input",
      },
      { action: "assertText", selector: "#result", value: "Confirmed" },
    ],
  };
  const safe = redact(original);
  assert.equal(safe.steps[0].value, "[REDACTED]");
  assert.equal(safe.steps[1].value, "Confirmed");
  assert.equal(original.steps[0].value, "private-fixture-input");
});
