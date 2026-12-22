// Cross-record rules that JSON Schema cannot express for one problem pack.
// Inputs must already be schema-valid.

const duplicateIdErrors = (kind, records) => {
  const counts = new Map();
  for (const { id } of records) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts]
    .filter(([, count]) => count > 1)
    .map(([id]) => `duplicate ${kind} id ${id}`);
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
  }

  for (const claim of claims) {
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
