import assert from "node:assert/strict";
import { test } from "node:test";
import { findPackIntegrityErrors } from "./pack-integrity.mjs";

// All records below are synthetic fixtures, not evidence.
const claim = (overrides = {}) => ({
  id: "claim-a",
  status: "unverified",
  submitter: "alice",
  review_required: ["domain-reviewer"],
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
    const record =
      kind === "replications" ? replication() : claim({ replication_records: ["rep-a"] });
    const errors = errorsFor({
      claims: [claim({ replication_records: ["rep-a"] })],
      replications: [replication()],
      [kind]: [record, record]
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /duplicate .* id/);
  });
}

test("rejects self-replication, ignoring case and surrounding space", () => {
  const errors = errorsFor({
    claims: [claim({ replication_records: ["rep-a"] })],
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
    const replication_records = replications.map(({ id }) => id);
    const errors = errorsFor({
      claims: [claim({ status: "replicated", replication_records })],
      replications
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /no confirming replication/);
  }
});

test("does not count a self-replication as confirmation", () => {
  const errors = errorsFor({
    claims: [claim({ status: "replicated", replication_records: ["rep-a"] })],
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
    claims: [
      claim({ replication_records: ["rep-a"] }),
      claim({ id: "claim-b", replication_records: ["rep-a"] })
    ],
    replications: [replication()]
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /claim-b/);
});

const highClaim = (overrides = {}) =>
  claim({
    safety_level: "high",
    review_required: ["domain-reviewer", "red-team-reviewer"],
    ...overrides
  });

for (const status of ["accepted", "field-tested"]) {
  const accepted = { status, accepted_date: "2026-01-02" };

  test(`rejects a high-safety ${status} claim without an independent confirming replication`, () => {
    for (const replications of [
      [],
      [replication({ result: "partially-confirmed" })],
      [replication({ claim_id: "claim-b" })]
    ]) {
      const linkedTo = (id) =>
        replications.filter((record) => record.claim_id === id).map((record) => record.id);
      const errors = errorsFor({
        claims: [
          highClaim({ ...accepted, replication_records: linkedTo("claim-a") }),
          claim({ id: "claim-b", replication_records: linkedTo("claim-b") })
        ],
        replications
      });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /claim-a requires replication .* no confirming replication/);
    }
  });

  test(`accepts a high-safety ${status} claim with an independent confirming replication`, () => {
    const errors = errorsFor({
      claims: [highClaim({ ...accepted, replication_records: ["rep-a"] })],
      replications: [replication()]
    });
    assert.deepEqual(errors, []);
  });

  test(`leaves replication of a lower-safety ${status} claim to reviewers`, () => {
    for (const safety_level of ["low", "medium"]) {
      const limitations = ["Synthetic limitation."];
      const claims = [claim({ ...accepted, safety_level, limitations })];
      assert.deepEqual(errorsFor({ claims }), []);
    }
  });

  test(`rejects status ${status} without an accepted_date`, () => {
    const errors = errorsFor({ claims: [claim({ status })] });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /no accepted_date/);
  });
}

test("rejects an accepted_date on a claim that has not been accepted", () => {
  for (const status of [
    "unverified",
    "dry-lab-verified",
    "needs-replication",
    "replicated",
    "rejected"
  ]) {
    const replications = status === "replicated" ? [replication()] : [];
    const replication_records = replications.map(({ id }) => id);
    const errors = errorsFor({
      claims: [claim({ status, accepted_date: "2026-01-02", replication_records })],
      replications
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /has an accepted_date but status/);
  }
});

test("keeps the accepted_date of a claim that was later deprecated or falsified", () => {
  for (const status of ["deprecated", "falsified"]) {
    const errors = errorsFor({
      claims: [claim({ status, accepted_date: "2026-01-02" })]
    });
    assert.deepEqual(errors, []);
  }
});

test("rejects a high-safety claim that does not require a domain reviewer", () => {
  const errors = errorsFor({
    claims: [highClaim({ review_required: ["red-team-reviewer"] })]
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /does not require domain-reviewer/);
});

test("rejects a high-safety claim that does not require a red-team reviewer", () => {
  const errors = errorsFor({
    claims: [highClaim({ review_required: ["domain-reviewer"] })]
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /high-safety but does not require red-team-reviewer/);
});

test("rejects a deprecated claim without an accepted_date", () => {
  const errors = errorsFor({ claims: [claim({ status: "deprecated" })] });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /no accepted_date/);
});

test("rejects an accepted claim that lists replicator but has no confirming replication", () => {
  const accepted = claim({
    status: "accepted",
    accepted_date: "2026-01-02",
    safety_level: "medium",
    limitations: ["Synthetic limitation."],
    review_required: ["domain-reviewer", "replicator"]
  });
  const errors = errorsFor({ claims: [accepted] });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /requires replication/);
  const linked = { ...accepted, replication_records: ["rep-a"] };
  assert.deepEqual(errorsFor({ claims: [linked], replications: [replication()] }), []);
});

test("does not count self-replication toward accepting a high-safety claim", () => {
  const errors = errorsFor({
    claims: [
      highClaim({
        status: "accepted",
        accepted_date: "2026-01-02",
        replication_records: ["rep-a"]
      })
    ],
    replications: [replication({ replicator: "alice" })]
  });
  assert.equal(errors.length, 2);
  assert.match(errors[0], /self-replication/);
  assert.match(errors[1], /requires replication/);
});

test("rejects a replication record its claim does not list, whatever the result", () => {
  for (const result of ["confirmed", "partially-confirmed", "failed", "inconclusive"]) {
    for (const replication_records of [undefined, []]) {
      const errors = errorsFor({
        claims: [claim({ replication_records })],
        replications: [replication({ result })]
      });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /claim-a does not list replication record rep-a/);
    }
  }
});

test("names only the unlisted record when a claim lists some of its replications", () => {
  const errors = errorsFor({
    claims: [claim({ status: "replicated", replication_records: ["rep-a"] })],
    replications: [replication(), replication({ id: "rep-b", result: "failed" })]
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /does not list replication record rep-b/);
});

test("rejects a medium-safety claim without limitations", () => {
  for (const limitations of [undefined, [], ["      "]]) {
    const errors = errorsFor({
      claims: [claim({ safety_level: "medium", limitations })]
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /medium-safety but states no limitations/);
  }
});

test("rejects a medium-safety claim that does not require a domain reviewer", () => {
  const errors = errorsFor({
    claims: [
      claim({
        safety_level: "medium",
        limitations: ["Synthetic limitation."],
        review_required: ["replicator"]
      })
    ]
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /medium-safety but does not require domain-reviewer/);
});

test("does not require limitations or a domain reviewer for a low-safety claim", () => {
  const errors = errorsFor({
    claims: [claim({ safety_level: "low", review_required: ["field-reality-reviewer"] })]
  });
  assert.deepEqual(errors, []);
});

const TODAY = "2026-12-25";
const evidenceRecord = (overrides = {}) => ({
  id: "evidence-a",
  source_date: "2024-05-01",
  access_date: "2026-06-01",
  ...overrides
});
const datedClaim = (overrides = {}) =>
  claim({ created_date: "2026-06-01", last_updated: "2026-06-10", ...overrides });

test("accepts records whose dates are in order and not in the future", () => {
  const errors = errorsFor({
    today: TODAY,
    evidence: [evidenceRecord({ access_date: TODAY })],
    claims: [
      datedClaim({
        status: "accepted",
        accepted_date: "2026-06-10",
        replication_records: ["rep-a"]
      })
    ],
    replications: [replication({ replication_date: "2026-06-01" })]
  });
  assert.deepEqual(errors, []);
});

test("rejects evidence whose source is dated after it was accessed", () => {
  const errors = errorsFor({
    evidence: [evidenceRecord({ source_date: "2026-06-02" })]
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /evidence evidence-a has source_date 2026-06-02 after/);
});

test("rejects an evidence access date in the future", () => {
  const errors = errorsFor({
    today: TODAY,
    evidence: [evidenceRecord({ access_date: "2062-06-01" })]
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /evidence evidence-a has access_date 2062-06-01 in the future/);
});

test("allows one day ahead of the validating clock, for time zones", () => {
  const evidence = [evidenceRecord({ access_date: "2026-12-26" })];
  assert.deepEqual(errorsFor({ today: TODAY, evidence }), []);
  assert.equal(
    errorsFor({ today: TODAY, evidence: [evidenceRecord({ access_date: "2026-12-27" })] })
      .length,
    1
  );
  assert.equal(
    errorsFor({
      today: "2026-12-31",
      evidence: [evidenceRecord({ access_date: "2027-01-01" })]
    }).length,
    0
  );
});

test("does not check for future dates when no clock is given", () => {
  const errors = errorsFor({ evidence: [evidenceRecord({ access_date: "2062-06-01" })] });
  assert.deepEqual(errors, []);
});

test("rejects a claim last updated before it was created, or in the future", () => {
  const before = errorsFor({ claims: [datedClaim({ last_updated: "2026-05-31" })] });
  assert.equal(before.length, 1);
  assert.match(before[0], /claim claim-a has created_date 2026-06-01 after last_updated/);

  const future = errorsFor({
    today: TODAY,
    claims: [datedClaim({ last_updated: "2027-06-10" })]
  });
  assert.equal(future.length, 1);
  assert.match(future[0], /claim claim-a has last_updated 2027-06-10 in the future/);
});

test("rejects an accepted_date outside the claim's created and updated dates", () => {
  for (const accepted_date of ["2026-05-31", "2026-06-11"]) {
    const errors = errorsFor({
      claims: [datedClaim({ status: "accepted", accepted_date })]
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /claim claim-a has accepted_date .* outside/);
  }
});

test("rejects a replication dated before its claim existed, or in the future", () => {
  const claims = [datedClaim({ replication_records: ["rep-a"] })];
  const before = errorsFor({
    claims,
    replications: [replication({ replication_date: "2026-05-31" })]
  });
  assert.equal(before.length, 1);
  assert.match(before[0], /replication rep-a is dated 2026-05-31, before claim claim-a/);

  const future = errorsFor({
    today: TODAY,
    claims,
    replications: [replication({ replication_date: "2027-01-01" })]
  });
  assert.equal(future.length, 1);
  assert.match(
    future[0],
    /replication rep-a has replication_date 2027-01-01 in the future/
  );
});
