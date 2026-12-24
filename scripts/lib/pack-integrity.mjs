// Cross-record rules that JSON Schema cannot express for one problem pack.
// Inputs must already be schema-valid.

const duplicateIdErrors = (kind, records) => {
  const counts = new Map();
  for (const { id } of records) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts]
    .filter(([, count]) => count > 1)
    .map(([id]) => `duplicate ${kind} id ${id}`);
};

const ACCEPTED_STATUSES = new Set(["accepted", "field-tested"]);
const NEVER_ACCEPTED_STATUSES = new Set([
  "unverified",
  "dry-lab-verified",
  "needs-replication",
  "replicated",
  "rejected"
]);

// SAFETY.md requires domain review above low risk, red-team review for high
// risk, and explicit limitations for
// medium risk. It does not state limitations for high risk, so neither does this.
const safetyLevelErrors = (claim) => {
  const errors = [];
  const level = claim.safety_level;
  if (
    (level === "medium" || level === "high") &&
    !claim.review_required.includes("domain-reviewer")
  ) {
    errors.push(
      `claim ${claim.id} is ${level}-safety but does not require domain-reviewer`
    );
  }
  if (level === "high" && !claim.review_required.includes("red-team-reviewer")) {
    errors.push(`claim ${claim.id} is high-safety but does not require red-team-reviewer`);
  }
  if (level === "medium" && !claim.limitations?.some((text) => text.trim())) {
    errors.push(`claim ${claim.id} is medium-safety but states no limitations`);
  }
  return errors;
};

// AGENTS.md (claim lifecycle), SAFETY.md (high-risk handling) and the claim
// schema's accepted_date description state these rules. Whether a listed review
// actually took place is not recorded in a pack, so reviewers must check that.
const acceptanceErrors = (claim, hasConfirmedReplication) => {
  const errors = [];
  const isAccepted = ACCEPTED_STATUSES.has(claim.status);
  const isHighSafety = claim.safety_level === "high";

  const requiresReplication = isHighSafety || claim.review_required.includes("replicator");
  if (requiresReplication && isAccepted && !hasConfirmedReplication) {
    errors.push(
      `claim ${claim.id} requires replication and has status ${claim.status} but no confirming replication by someone other than its submitter`
    );
  }
  if ((isAccepted || claim.status === "deprecated") && !claim.accepted_date) {
    errors.push(`claim ${claim.id} has status ${claim.status} but no accepted_date`);
  }
  if (NEVER_ACCEPTED_STATUSES.has(claim.status) && claim.accepted_date) {
    errors.push(
      `claim ${claim.id} has an accepted_date but status ${claim.status}, which means it was never accepted`
    );
  }
  return errors;
};

// ISO dates (YYYY-MM-DD) compare correctly as strings. The schemas describe each
// date; these rules only reject orders that cannot be true. `today` is optional so
// the rules stay pure: without it, nothing is compared with the clock.
const isAfter = (a, b) => Boolean(a && b) && a > b;

const dayAfter = (isoDate) => {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
};

// One day of slack: a contributor ahead of UTC may record a date the validating
// machine has not reached yet.
const futureDateErrors = (kind, record, fields, today) =>
  today
    ? fields
        .filter((field) => isAfter(record[field], dayAfter(today)))
        .map((field) => `${kind} ${record.id} has ${field} ${record[field]} in the future`)
    : [];

const evidenceDateErrors = (record, today) => {
  const errors = futureDateErrors("evidence", record, ["access_date"], today);
  if (isAfter(record.source_date, record.access_date)) {
    errors.push(
      `evidence ${record.id} has source_date ${record.source_date} after access_date ${record.access_date}: a source cannot be read before it exists`
    );
  }
  return errors;
};

const claimDateErrors = (claim, today) => {
  const errors = futureDateErrors("claim", claim, ["last_updated"], today);
  if (isAfter(claim.created_date, claim.last_updated)) {
    errors.push(
      `claim ${claim.id} has created_date ${claim.created_date} after last_updated ${claim.last_updated}`
    );
  }
  if (
    isAfter(claim.created_date, claim.accepted_date) ||
    isAfter(claim.accepted_date, claim.last_updated)
  ) {
    errors.push(
      `claim ${claim.id} has accepted_date ${claim.accepted_date} outside its created_date ${claim.created_date} and last_updated ${claim.last_updated}`
    );
  }
  return errors;
};

const replicationDateErrors = (record, claim, today) => {
  const errors = futureDateErrors("replication", record, ["replication_date"], today);
  if (claim && isAfter(claim.created_date, record.replication_date)) {
    errors.push(
      `replication ${record.id} is dated ${record.replication_date}, before claim ${claim.id} was created (${claim.created_date})`
    );
  }
  return errors;
};

const normalizeName = (name) => name.normalize("NFKC").trim().toLocaleLowerCase("en");

export const findPackIntegrityErrors = ({
  tasks,
  evidence,
  claims,
  replications,
  today
}) => {
  const claimsById = new Map(claims.map((claim) => [claim.id, claim]));
  const replicationsById = new Map(replications.map((record) => [record.id, record]));
  const confirmedClaimIds = new Set();

  const errors = [
    ...duplicateIdErrors("task", tasks),
    ...duplicateIdErrors("evidence", evidence),
    ...duplicateIdErrors("claim", claims),
    ...duplicateIdErrors("replication", replications)
  ];

  for (const record of evidence) errors.push(...evidenceDateErrors(record, today));

  for (const record of replications) {
    const claim = claimsById.get(record.claim_id);
    errors.push(...replicationDateErrors(record, claim, today));
    if (!claim) {
      errors.push(`replication ${record.id} references missing claim ${record.claim_id}`);
    } else if (normalizeName(record.replicator) === normalizeName(claim.submitter)) {
      errors.push(
        `replication ${record.id} is self-replication: replicator matches the submitter of claim ${claim.id}`
      );
    } else if (record.result === "confirmed") {
      confirmedClaimIds.add(claim.id);
    }
    // The claim schema reads an absent link as "no replication has been attempted",
    // so an unlisted failed replication would be hidden from the claim's readers.
    if (claim && !claim.replication_records?.includes(record.id)) {
      errors.push(`claim ${claim.id} does not list replication record ${record.id}`);
    }
  }

  for (const claim of claims) {
    errors.push(...safetyLevelErrors(claim));
    errors.push(...claimDateErrors(claim, today));
    errors.push(...acceptanceErrors(claim, confirmedClaimIds.has(claim.id)));
    if (claim.status === "replicated" && !confirmedClaimIds.has(claim.id)) {
      errors.push(
        `claim ${claim.id} has status replicated but no confirming replication by someone other than its submitter`
      );
    }
    for (const recordId of claim.replication_records ?? []) {
      if (replicationsById.get(recordId)?.claim_id !== claim.id) {
        errors.push(
          `claim ${claim.id} lists replication record ${recordId}, which does not exist for this claim`
        );
      }
    }
  }

  return errors;
};
