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

const normalizeName = (name) => name.normalize("NFKC").trim().toLocaleLowerCase("en");

export const findPackIntegrityErrors = ({ tasks, evidence, claims, replications }) => {
  const claimsById = new Map(claims.map((claim) => [claim.id, claim]));
  const replicationsById = new Map(replications.map((record) => [record.id, record]));
  const confirmedClaimIds = new Set();

  const errors = [
    ...duplicateIdErrors("task", tasks),
    ...duplicateIdErrors("evidence", evidence),
    ...duplicateIdErrors("claim", claims),
    ...duplicateIdErrors("replication", replications)
  ];

  for (const record of replications) {
    const claim = claimsById.get(record.claim_id);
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
