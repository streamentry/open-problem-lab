import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { promises as fs } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { readJson, root, walkFiles } from "./lib/files.mjs";
import { findPackIntegrityErrors } from "./lib/pack-integrity.mjs";

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);

const requiredProblemFiles = [
  "problem.md",
  "problem.json",
  "evidence.md",
  "evidence.json",
  "task-map.md",
  "tasks.json",
  "datasets.md",
  "playbooks.md",
  "validation.md",
  "outputs.md"
];

const issueTemplateFields = ["Outcome", "Why this matters", "Done condition"];
const STATIC_LABELS = [
  "type:problem",
  "type:task",
  "type:evidence",
  "type:dataset",
  "type:model",
  "type:playbook",
  "type:review",
  "type:safety",
  "type:agent-task",
  "good-first-agent-task",
  "role:literature-scout",
  "role:data-cleaner",
  "role:implementation-planner",
  "role:red-team-reviewer",
  "role:field-reality-reviewer",
  "status:open-claim",
  "status:needs-triage",
  "status:scoped",
  "status:agent-working",
  "status:needs-review",
  "status:needs-replication",
  "status:accepted",
  "status:field-tested",
  "risk:low",
  "risk:medium",
  "risk:high"
];

const discoverDynamicLabels = async () => {
  const labels = [];
  const problemRoot = path.join(root, "problem-packs");
  const problemJsonFiles = await walkFiles(
    problemRoot,
    (file) => path.basename(file) === "problem.json"
  );
  for (const file of problemJsonFiles) {
    const problem = JSON.parse(await fs.readFile(file, "utf8"));
    for (const domain of problem.domain) {
      labels.push(`domain:${domain}`);
    }
    for (const region of problem.region) {
      labels.push(`region:${region}`);
    }
  }
  return labels;
};

const loadSchema = async (name) => readJson(`schemas/${name}.schema.json`);

const formatErrors = (errors = []) =>
  errors.map((error) => `${error.instancePath || "/"} ${error.message}`).join("; ");

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const validateJson = (validator, data, label) => {
  if (!validator(data)) {
    throw new Error(`${label} failed schema validation: ${formatErrors(validator.errors)}`);
  }
};

const compileSchemas = async () => ({
  problem: ajv.compile(await loadSchema("problem")),
  task: ajv.compile(await loadSchema("task")),
  evidence: ajv.compile(await loadSchema("evidence")),
  agentSubmission: ajv.compile(await loadSchema("agent-submission")),
  review: ajv.compile(await loadSchema("review")),
  claim: ajv.compile(await loadSchema("claim")),
  replication: ajv.compile(await loadSchema("replication"))
});

// The only clock read in validation. It rejects dates in the future, so a pack
// that passes today keeps passing later.
const today = new Date().toISOString().slice(0, 10);

const validateProblemPacks = async (schemas) => {
  const problemRoot = path.join(root, "problem-packs");
  const problemJsonFiles = await walkFiles(
    problemRoot,
    (file) => path.basename(file) === "problem.json"
  );
  assert(problemJsonFiles.length > 0, "At least one problem pack is required.");

  for (const problemJson of problemJsonFiles) {
    const packDir = path.dirname(problemJson);
    const relativeDir = path.relative(root, packDir);
    const problem = JSON.parse(await fs.readFile(problemJson, "utf8"));
    validateJson(schemas.problem, problem, `${relativeDir}/problem.json`);

    for (const required of requiredProblemFiles) {
      const filePath = path.join(packDir, required);
      try {
        await fs.access(filePath);
      } catch {
        throw new Error(`${relativeDir} is missing ${required}`);
      }
    }

    const canonicalFiles = [...problem.canonical_files].sort((a, b) => a.localeCompare(b));
    const expectedFiles = [...requiredProblemFiles].sort((a, b) => a.localeCompare(b));
    assert(
      JSON.stringify(canonicalFiles) === JSON.stringify(expectedFiles),
      `${relativeDir}/problem.json canonical_files must match required problem-pack files.`
    );

    const tasks = JSON.parse(await fs.readFile(path.join(packDir, "tasks.json"), "utf8"));
    assert(Array.isArray(tasks), `${relativeDir}/tasks.json must be an array.`);
    assert(tasks.length > 0, `${relativeDir}/tasks.json must contain at least one task.`);
    for (const task of tasks) {
      validateJson(schemas.task, task, `${relativeDir}/tasks.json:${task.id ?? "unknown"}`);
      assert(
        task.problem_id === problem.id,
        `${task.id} problem_id must match ${problem.id}`
      );
    }

    const evidence = JSON.parse(
      await fs.readFile(path.join(packDir, "evidence.json"), "utf8")
    );
    assert(Array.isArray(evidence), `${relativeDir}/evidence.json must be an array.`);
    assert(
      evidence.length > 0,
      `${relativeDir}/evidence.json must contain at least one record.`
    );
    const evidenceIds = new Set();
    for (const record of evidence) {
      validateJson(
        schemas.evidence,
        record,
        `${relativeDir}/evidence.json:${record.id ?? "unknown"}`
      );
      assert(
        record.problem_id === problem.id,
        `${record.id} problem_id must match ${problem.id}`
      );
      evidenceIds.add(record.id);
    }

    let claims = [];
    let replications = [];

    // Validate claims.json if it exists — the claim lifecycle is now enforced.
    const claimsPath = path.join(packDir, "claims.json");
    try {
      await fs.access(claimsPath);
      claims = JSON.parse(await fs.readFile(claimsPath, "utf8"));
      assert(Array.isArray(claims), `${relativeDir}/claims.json must be an array.`);
      assert(claims.length > 0, `${relativeDir}/claims.json must not be empty.`);
      for (const claim of claims) {
        validateJson(
          schemas.claim,
          claim,
          `${relativeDir}/claims.json:${claim.id ?? "unknown"}`
        );
        assert(
          claim.problem_id === problem.id,
          `${claim.id} problem_id must match ${problem.id}`
        );
        // Every evidence ID referenced by a claim must exist in evidence.json
        for (const evidenceId of claim.evidence) {
          assert(
            evidenceIds.has(evidenceId),
            `${relativeDir}/claims.json:${claim.id} references missing evidence record ${evidenceId}`
          );
        }
        // A claim with no kill_condition is not a claim — the schema enforces this,
        // but we double-check to surface the intent clearly in validation output.
        assert(
          claim.kill_condition && claim.kill_condition.length >= 10,
          `${relativeDir}/claims.json:${claim.id} has no valid kill condition.`
        );
      }
    } catch (err) {
      if (err.code !== "ENOENT" && err.code !== "ENODATA") throw err;
      // No claims.json — acceptable, packs start without claims
    }

    // Validate replication.json if it exists
    const replicationPath = path.join(packDir, "replication.json");
    try {
      await fs.access(replicationPath);
      replications = JSON.parse(await fs.readFile(replicationPath, "utf8"));
      assert(
        Array.isArray(replications),
        `${relativeDir}/replication.json must be an array.`
      );
      assert(replications.length > 0, `${relativeDir}/replication.json must not be empty.`);
      for (const record of replications) {
        validateJson(
          schemas.replication,
          record,
          `${relativeDir}/replication.json:${record.id ?? "unknown"}`
        );
      }
    } catch (err) {
      if (err.code !== "ENOENT" && err.code !== "ENODATA") throw err;
      // No replication.json — acceptable
    }

    const integrityErrors = findPackIntegrityErrors({
      tasks,
      evidence,
      claims,
      replications,
      today
    });
    assert(
      integrityErrors.length === 0,
      `${relativeDir} failed integrity checks:\n${integrityErrors.join("\n")}`
    );
  }
};

const normalizeSourceTitle = (title) =>
  title.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase("en");

const validateEvidenceSourceIdentities = async () => {
  const evidenceFiles = await walkFiles(
    path.join(root, "problem-packs"),
    (file) => path.basename(file) === "evidence.json"
  );
  const recordsByUrl = new Map();

  for (const file of evidenceFiles) {
    const relative = path.relative(root, file);
    const records = JSON.parse(await fs.readFile(file, "utf8"));
    for (const record of records) {
      const identities = recordsByUrl.get(record.source.url) ?? [];
      identities.push({
        id: record.id,
        file: relative,
        title: record.source.title,
        normalizedTitle: normalizeSourceTitle(record.source.title)
      });
      recordsByUrl.set(record.source.url, identities);
    }
  }

  const conflicts = [];
  for (const [url, identities] of recordsByUrl) {
    const titles = new Set(identities.map((identity) => identity.normalizedTitle));
    if (titles.size <= 1) continue;
    const locations = identities
      .map(
        (identity) => `${identity.file}:${identity.id} records title "${identity.title}"`
      )
      .join("; ");
    conflicts.push(`${url} => ${locations}`);
  }

  assert(
    conflicts.length === 0,
    `Evidence source identity conflicts found. One URL must identify one canonical source title:\n${conflicts.join("\n")}`
  );
};

const validateExamples = async (schemas) => {
  const claim = await readJson("examples/claim.example.json");
  const replication = await readJson("examples/replication.example.json");
  validateJson(
    schemas.agentSubmission,
    await readJson("examples/agent-submission.example.json"),
    "examples/agent-submission.example.json"
  );
  validateJson(
    schemas.review,
    await readJson("examples/review.example.json"),
    "examples/review.example.json"
  );
  validateJson(schemas.claim, claim, "examples/claim.example.json");
  validateJson(schemas.replication, replication, "examples/replication.example.json");
  const integrityErrors = findPackIntegrityErrors({
    tasks: [],
    evidence: [],
    claims: [claim],
    replications: [replication],
    today
  });
  assert(
    integrityErrors.length === 0,
    `examples/ claim and replication failed integrity checks:\n${integrityErrors.join("\n")}`
  );
};

const validateIssueTemplates = async () => {
  const templateDir = path.join(root, ".github", "ISSUE_TEMPLATE");
  const templates = await walkFiles(templateDir, (file) => file.endsWith(".yml"));
  const issueForms = templates.filter((file) => path.basename(file) !== "config.yml");
  assert(issueForms.length === 5, "Exactly five v0 issue forms are required.");

  for (const file of issueForms) {
    const relative = path.relative(root, file);
    const content = await fs.readFile(file, "utf8");
    for (const field of ["name", "description", "title", "labels", "body"]) {
      assert(
        new RegExp(`^${field}:`, "m").test(content),
        `${relative} is missing ${field}.`
      );
    }
    for (const field of issueTemplateFields) {
      assert(content.includes(field), `${relative} must include ${field}.`);
    }
  }
};

const validateLabels = async () => {
  const dynamicLabels = await discoverDynamicLabels();
  const requiredLabels = [...STATIC_LABELS, ...dynamicLabels];
  const labelsPath = path.join(root, ".github", "labels.yml");
  const content = await fs.readFile(labelsPath, "utf8");
  const labelNames = new Set(
    [...content.matchAll(/^\s*-\s+name:\s*"?([^"\n]+)"?\s*$/gm)].map((match) => match[1])
  );
  for (const label of requiredLabels) {
    assert(labelNames.has(label), `.github/labels.yml is missing required label ${label}.`);
  }
};

const validateAgentIssueGenerator = async () => {
  const { loadTasks, issueTitle, issueLabels, issueBody } =
    await import("./generate-agent-issues.mjs");
  const labelsPath = path.join(root, ".github", "labels.yml");
  const labelsContent = await fs.readFile(labelsPath, "utf8");
  const knownLabels = new Set(
    [...labelsContent.matchAll(/^\s*-\s+name:\s*"?([^"\n]+)"?\s*$/gm)].map((m) => m[1])
  );
  const tasks = loadTasks();
  assert(tasks.length > 0, "Agent issue generator found no tasks in tasks-available.json.");
  for (const task of tasks) {
    const title = issueTitle(task);
    assert(
      title.startsWith("[AGENT-TASK] ") && title.length > 14,
      `Agent issue title is empty or malformed for ${task.pack_id}.`
    );
    const labels = issueLabels(task);
    assert(labels.length >= 4, `Agent issue for ${task.pack_id} has too few labels.`);
    for (const label of labels) {
      assert(
        knownLabels.has(label),
        `Agent issue for ${task.pack_id} uses label "${label}" not defined in .github/labels.yml.`
      );
    }
    const body = issueBody(task);
    assert(
      body.includes(task.done_condition) && body.includes(task.problem_file),
      `Agent issue body for ${task.pack_id} is missing its done condition or problem link.`
    );
  }
};

const validateMarkdown = async () => {
  const markdownFiles = await walkFiles(root, (file) => file.endsWith(".md"));
  assert(markdownFiles.length > 0, "Markdown documentation is required.");

  for (const file of markdownFiles) {
    const relative = path.relative(root, file);
    const content = await fs.readFile(file, "utf8");
    assert(/^#\s+/m.test(content), `${relative} must include a top-level heading.`);
    assert(
      !/\b(TODO|TBD|FIXME)\b/i.test(content),
      `${relative} contains unresolved placeholder text.`
    );

    const links = [...content.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map((match) => match[1]);
    for (const link of links) {
      if (/^(https?:|mailto:|#)/.test(link)) continue;
      const [target] = link.split("#");
      if (!target) continue;
      const resolved = path.resolve(path.dirname(file), target);
      try {
        await fs.access(resolved);
      } catch {
        throw new Error(`${relative} has a broken local link: ${link}`);
      }
    }
  }
};

const runGenerator = (script, label) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, "--check"], {
      cwd: root,
      stdio: "pipe"
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `${label} freshness check failed.`));
    });
  });

const validateWikiFreshness = async () => runGenerator("scripts/generate-wiki.mjs", "Wiki");

const validateTaskIndexFreshness = async () =>
  runGenerator("scripts/generate-task-index.mjs", "Task index");

const validateAgentRadarFreshness = async () =>
  runGenerator("scripts/generate-agent-radar.mjs", "Agent radar");

const validateIndexFreshness = async () =>
  runGenerator("scripts/generate-index.mjs", "Problem pack index");

const validateRuleTests = async () =>
  new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--test", "scripts/lib/pack-integrity.test.mjs"],
      { cwd: root, stdio: "pipe" }
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Validator rule tests failed.\n${output.trim()}`));
    });
  });

const validateFormatting = async () =>
  new Promise((resolve, reject) => {
    const child = spawn("pnpm", ["--silent", "exec", "prettier", "--check", "."], {
      cwd: root,
      stdio: "pipe"
    });
    let stderr = "";
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        const offending = stdout
          .split("\n")
          .filter((line) => line.includes("[warn]"))
          .slice(0, 10)
          .join("\n");
        reject(
          new Error(
            `Formatting check failed. Run \`pnpm format\` before committing.\n${offending}\n${stderr.trim()}`.trim()
          )
        );
      }
    });
  });

const main = async () => {
  await validateRuleTests();
  const schemas = await compileSchemas();
  await validateProblemPacks(schemas);
  await validateEvidenceSourceIdentities();
  await validateExamples(schemas);
  await validateIssueTemplates();
  await validateLabels();
  await validateAgentIssueGenerator();
  await validateMarkdown();
  await validateWikiFreshness();
  await validateTaskIndexFreshness();
  await validateAgentRadarFreshness();
  await validateIndexFreshness();
  await validateFormatting();
  console.log("Open Problem Lab validation passed.");
};

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
