const test = require("node:test");
const assert = require("node:assert/strict");

const DigestRequestGate = require("../digest-request-gate.js");

test("a newer Bilibili video request invalidates an older pending request", () => {
  const gate = DigestRequestGate.create();
  const previous = gate.begin("bilibili:BV-old:100");
  const current = gate.begin("bilibili:BV-current:200");

  assert.equal(gate.isCurrent(previous), false);
  assert.equal(gate.isCurrent(current), true);
});
