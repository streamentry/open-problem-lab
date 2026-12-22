import assert from "node:assert/strict";
import { test } from "node:test";
import { findPackIntegrityErrors } from "./pack-integrity.mjs";

// All records below are synthetic fixtures, not evidence.
const claim = (overrides = {}) => ({
  id: "claim-a",
  status: "unverified",
  submitter: "alice",
  ...overrides
});

const replication = (overrides = {}) => ({
  id: "rep-a",
  claim_id: "claim-a",
  replicator: "bob",
  result: "confirmed",
  ...overrides
});

const errorsFor = (pack) =>
  findPackIntegrityErrors({
    tasks: [],
    evidence: [],
    claims: [],
    replications: [],
    ...pack
  });

test("accepts a replicated claim with an independent confirming record", () => {
  const errors = errorsFor({
    claims: [claim({ status: "replicated", replication_records: ["rep-a"] })],
    replications: [replication()]
  });
  assert.deepEqual(errors, []);
});

test("accepts an unverified claim with no replication", () => {
  assert.deepEqual(errorsFor({ claims: [claim()] }), []);
});

for (const kind of ["tasks", "evidence", "claims", "replications"]) {
  test(`rejects a duplicate id within ${kind}`, () => {
    const record = kind === "replications" ? replication() : claim();
    const errors = errorsFor({
      claims: [claim()],
      [kind]: [record, record]
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /duplicate .* id/);
  });
}

test("rejects self-replication, ignoring case and surrounding space", () => {
  const errors = errorsFor({
    claims: [claim()],
    replications: [replication({ replicator: " Alice " })]
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /self-replication/i);
});

test("rejects a replication record for a claim that does not exist", () => {
  const errors = errorsFor({ replications: [replication()] });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /missing claim claim-a/);
});

test("rejects status replicated without any confirming record", () => {
  for (const replications of [[], [replication({ result: "partially-confirmed" })]]) {
    const errors = errorsFor({
      claims: [claim({ status: "replicated" })],
      replications
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /no confirming replication/);
  }
});

test("does not count a self-replication as confirmation", () => {
  const errors = errorsFor({
    claims: [claim({ status: "replicated" })],
    replications: [replication({ replicator: "alice" })]
  });
  assert.equal(errors.length, 2);
});

test("rejects a claim listing a replication record that does not exist", () => {
  const errors = errorsFor({
    claims: [claim({ replication_records: ["rep-missing"] })]
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /rep-missing/);
});

test("rejects a claim listing another claim's replication record", () => {
  const errors = errorsFor({
    claims: [claim(), claim({ id: "claim-b", replication_records: ["rep-a"] })],
    replications: [replication()]
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /claim-b/);
});
