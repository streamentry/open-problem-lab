#!/usr/bin/env node
// Build the public site from the problem packs: node site/build.mjs [output]
// Every statement about a pack comes from its own files, so the site cannot drift from them.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
export const SITE = JSON.parse(readFileSync(join(root, "hosting.json"), "utf8")).official;
const BASE = new URL(SITE).pathname;
const REPO = "https://github.com/streamentry/open-problem-lab";
const NAME = "Open Problem Lab";
const NOT_ADVICE =
  "These are research notes with sources and stated limits. They are not medical, legal or operational advice.";
const DOMAIN_NAMES = { "food-security": "Food security", "public-health": "Public health" };
const TASK_STATUS = {
  scoped: "Open to take",
  "needs-review": "Waiting for review",
  "needs-triage": "Not scoped yet"
};

export const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  );
const words = (slug) => {
  const text = slug.replaceAll("-", " ");
  return DOMAIN_NAMES[slug] ?? text[0].toUpperCase() + text.slice(1);
};
const REGIONS = {
  "low-and-middle-income-countries": "Low- and middle-income countries",
  "hindu-kush-himalaya": "Hindu Kush Himalaya",
  "small-island-developing-states": "Small island developing states"
};
const place = (slug) =>
  REGIONS[slug] ??
  slug
    .split("-")
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ")
    .replace("Sub Saharan", "Sub-Saharan");
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Shorten at a word boundary for the description tag. */
export const clip = (text, limit = 158) =>
  text.length <= limit
    ? text
    : `${text
        .slice(0, limit - 1)
        .replace(/\s+\S*$/, "")
        .replace(/[,;:—-]+$/, "")}…`;
const webUrl = (value) => (/^https?:\/\//i.test(value ?? "") ? value : null);
const jsonLd = (data) =>
  `<script type="application/ld+json">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>`;

const PACK_FILES = ["problem.json", "problem.md", "evidence.json", "tasks.json"];

/**
 * The day each pack's published files last changed, from Git. A shallow clone or a
 * missing Git gives no date, so a page never claims one that cannot be checked.
 */
export function packDates(cwd = root) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const dates = new Map();
  try {
    if (git("rev-parse", "--is-shallow-repository").trim() !== "false") return dates;
    const log = git("log", "--format=%x00%cs", "--name-only", "--", "problem-packs");
    for (const commit of log.split("\0").slice(1)) {
      const [date, ...files] = commit.split("\n").filter(Boolean);
      for (const file of files) {
        const [, group, slug, name] = file.split("/");
        const path = `${group}/${slug}/`;
        if (PACK_FILES.includes(name) && !dates.has(path)) dates.set(path, date);
      }
    }
  } catch {
    dates.clear();
  }
  return dates;
}

export function readPacks(folder = join(root, "problem-packs"), dates = packDates()) {
  const directories = (path) =>
    readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  return directories(folder).flatMap((group) =>
    directories(join(folder, group)).map((slug) => {
      const read = (name) => readFileSync(join(folder, group, slug, name), "utf8");
      const problem = JSON.parse(read("problem.json"));
      const question = /^> (.+(?:\n> .+)*)/m
        .exec(read("problem.md"))?.[1]
        .replace(/\n> /g, " ");
      return {
        ...problem,
        group,
        path: `${group}/${slug}/`,
        updated: dates.get(`${group}/${slug}/`) ?? null,
        question: question?.replace(/[*`]/g, "") ?? null,
        evidence: JSON.parse(read("evidence.json")),
        tasks: JSON.parse(read("tasks.json"))
      };
    })
  );
}

function layout({ path, title, description, body, data, noindex = false }) {
  const url = SITE + path;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title>
<meta name="description" content="${escape(description)}">
${
  noindex
    ? '<meta name="robots" content="noindex">'
    : `<link rel="canonical" href="${escape(url)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${NAME}">
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(description)}">
<meta property="og:url" content="${escape(url)}">
<meta property="og:image" content="${SITE}share.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">`
}
<meta name="theme-color" content="#0e3b36">
<link rel="icon" href="${BASE}icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${BASE}style.css">
${data ? jsonLd(data) : ""}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="bar"><div class="wrap">
<a class="brand" href="${BASE}">${NAME}</a>
<nav aria-label="Main"><a href="${BASE}#problems">Problems</a><a href="${BASE}#method">Method</a><a href="${REPO}">GitHub</a></nav>
</div></header>
<main id="main">
${body}
</main>
<footer><div class="wrap">
<p>${NOT_ADVICE}</p>
<p><a href="${REPO}/blob/main/SAFETY.md">Safety rules</a> <a href="${REPO}/blob/main/CONTRIBUTING.md">How to contribute</a> <a href="${BASE}llms.txt">Text for AI tools</a> <a href="https://runlumi.app/">RunLumi</a></p>
</div></footer>
</body>
</html>
`;
}

export function homePage(packs) {
  const groups = Map.groupBy(packs, (pack) => pack.group);
  const records = packs.reduce((sum, pack) => sum + pack.evidence.length, 0);
  const open = packs.reduce((sum, pack) => sum + openTasks(pack).length, 0);
  const row = (pack) =>
    `<li data-text="${escape(`${pack.title} ${pack.region.map(place).join(" ")} ${pack.domain.map(words).join(" ")}`.toLowerCase())}"><a href="${BASE}${pack.path}"><span class="name">${escape(pack.title)}</span><span class="where">${escape(pack.region.map(place).join(", "))}</span><span class="facts">${count(pack.evidence.length, "source record")}</span></a></li>`;
  const body = `<section class="hero"><div class="wrap">
<h1>Neglected global problems, broken into work that can be checked</h1>
<p class="lead">${NAME} holds ${packs.length} open problems. Each one lists its question, the sources behind every claim, what those sources cannot show, and tasks a researcher or an AI agent can take.</p>
<p class="actions"><a class="button" href="#problems">Browse the problems</a><a class="button quiet" href="${REPO}/blob/main/QUICKSTART.md">Make a first contribution</a></p>
<dl class="totals"><div><dt>Problems</dt><dd>${packs.length}</dd></div><div><dt>Source records</dt><dd>${records}</dd></div><div><dt>Open tasks</dt><dd>${open}</dd></div></dl>
</div></section>
<section id="problems"><div class="wrap">
<h2>Problems by field</h2>
<form class="filter" role="search" hidden><label for="q">Filter by problem, place or field</label><input id="q" type="search" autocomplete="off"><p role="status" id="found"></p></form>
<div class="register">
${[...groups]
  .map(
    ([group, items]) =>
      `<section class="field" id="${group}"><h3>${escape(words(group))} <span>${items.length}</span></h3><ul>${items.map(row).join("\n")}</ul></section>`
  )
  .join("\n")}
</div></div></section>
<section id="method" class="method"><div class="wrap">
<h2>What has to happen before a claim is accepted</h2>
<ol>
<li><h3>Name the source</h3><p>Every record carries its source, the source’s date, the date it was read, and the method used to read it.</p></li>
<li><h3>State the limits</h3><p>Each record lists what the source cannot show. Results that find nothing are kept.</p></li>
<li><h3>Pass human review</h3><p>AI output is a submission. People review it in a pull request before it becomes part of a pack.</p></li>
<li><h3>Repeat it</h3><p>High-risk claims also need an adversarial review and an independent replication.</p></li>
</ol>
<p><a href="${REPO}/blob/main/SAFETY.md">Read the risk levels and safety rules</a></p>
</div></section>
<script src="${BASE}filter.js" defer></script>`;
  return layout({
    path: "",
    title: `${NAME}: ${packs.length} neglected global problems with sources and tasks`,
    description: `Browse ${packs.length} neglected problems in health, climate, food and water. Each lists its question, dated sources, stated limits and open research tasks.`,
    body,
    data: {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "WebSite",
          "@id": `${SITE}#site`,
          url: SITE,
          name: NAME,
          inLanguage: "en"
        },
        {
          "@type": "CollectionPage",
          "@id": SITE,
          url: SITE,
          name: NAME,
          isPartOf: { "@id": `${SITE}#site` },
          mainEntity: {
            "@type": "ItemList",
            numberOfItems: packs.length,
            itemListElement: packs.map((pack, index) => ({
              "@type": "ListItem",
              position: index + 1,
              name: pack.title,
              url: SITE + pack.path
            }))
          }
        }
      ]
    }
  });
}

const openTasks = (pack) => pack.tasks.filter((task) => task.status === "scoped");
const list = (items) =>
  `<ul>${items.map((item) => `<li>${escape(item)}</li>`).join("")}</ul>`;

export function packPage(pack) {
  const folder = `${REPO}/tree/main/problem-packs/${pack.path}`;
  const evidence = pack.evidence
    .map((record) => {
      const url = webUrl(record.source?.url);
      const title = escape(record.source?.title ?? "Untitled source");
      return `<article class="record" id="${escape(record.id)}">
<h3>${escape(record.claim)}</h3>
<div><p>${url ? `<a href="${escape(url)}" rel="noopener">${title}</a>` : title}</p>
<p class="muted">Source dated ${escape(record.source_date)}, read ${escape(record.access_date)}. Recorded confidence: ${escape(record.confidence)}.</p>
<h4>What this source cannot show</h4>${list(record.limitations)}</div>
</article>`;
    })
    .join("\n");
  const task = (item) =>
    `<li><h3>${escape(item.title)}</h3><p>${escape(item.outcome)}</p><p class="muted"><strong>${escape(TASK_STATUS[item.status] ?? words(item.status))}.</strong> Done when: ${escape(item.done_condition)}</p></li>`;
  const order = Object.keys(TASK_STATUS);
  const tasks = [...pack.tasks].sort(
    (a, b) => order.indexOf(a.status) - order.indexOf(b.status)
  );
  const body = `<section class="hero pack"><div class="wrap">
<nav class="crumbs" aria-label="Breadcrumb"><a href="${BASE}">Problems</a> <span aria-hidden="true">/</span> <a href="${BASE}#${pack.group}">${escape(words(pack.group))}</a></nav>
<h1>${escape(pack.title)}</h1>
${pack.question ? `<p class="question">${escape(pack.question)}</p>` : ""}
${pack.updated ? `<p class="muted">Pack last changed <time datetime="${pack.updated}">${pack.updated}</time>.</p>` : ""}
<dl class="totals"><div><dt>Place</dt><dd>${escape(pack.region.map(place).join(", "))}</dd></div><div><dt>Risk level</dt><dd>${escape(words(pack.safety_level))}</dd></div><div><dt>Source records</dt><dd>${pack.evidence.length}</dd></div><div><dt>Open tasks</dt><dd>${openTasks(pack).length}</dd></div></dl>
</div></section>
<section><div class="wrap split">
<div><h2>Why it matters</h2><p>${escape(pack.why_it_matters)}</p></div>
<div><h2>What this pack is for</h2><p>${escape(pack.summary)}</p><p><a href="${folder}">Open the full pack on GitHub</a></p></div>
</div></section>
<section class="evidence"><div class="wrap"><h2>Evidence and its limits</h2>${evidence}</div></section>
<section><div class="wrap split">
<div><h2>Tasks</h2><ol class="tasks">${tasks.map(task).join("\n")}</ol></div>
<div><h2>How success is measured</h2><dl class="metrics">${pack.success_metrics.map((metric) => `<dt>${escape(metric.metric)}</dt><dd>${escape(metric.target)}</dd>`).join("")}</dl>
<h2>Review before acceptance</h2><p>${count(pack.review_policy.required_reviews, "review")} required${pack.review_policy.replication_required ? ", plus an independent replication" : ""}.</p></div>
</div></section>`;
  return layout({
    path: pack.path,
    title: `${pack.title} | ${NAME}`,
    description: clip(pack.summary),
    body,
    data: {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "WebPage",
          "@id": SITE + pack.path,
          url: SITE + pack.path,
          name: pack.title,
          description: pack.summary,
          inLanguage: "en",
          ...(pack.updated && { dateModified: pack.updated }),
          isPartOf: { "@type": "WebSite", "@id": `${SITE}#site`, url: SITE, name: NAME },
          citation: pack.evidence
            .filter((record) => webUrl(record.source?.url))
            .map((record) => ({
              "@type": "CreativeWork",
              name: record.source.title,
              url: record.source.url
            }))
        },
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Problems", item: SITE },
            { "@type": "ListItem", position: 2, name: pack.title, item: SITE + pack.path }
          ]
        }
      ]
    }
  });
}

const llms = (packs) => `# ${NAME}

> ${packs.length} neglected global problems, each with a question, dated sources, stated limits and research tasks. ${NOT_ADVICE}

- [Agent guide](${REPO}/blob/main/AGENTS.md)
- [Task index (JSON)](${REPO}/blob/main/tasks-available.json)
- [Source repository](${REPO})

## Problems

${packs.map((pack) => `- [${pack.title}](${SITE}${pack.path}): ${pack.question ?? pack.summary}`).join("\n")}
`;

/** The home page lists every pack, so it changed when the newest pack did. */
export function sitemap(packs) {
  const newest = packs
    .map((pack) => pack.updated)
    .filter(Boolean)
    .sort()
    .at(-1);
  const entries = [{ path: "", updated: newest }, ...packs].map(
    ({ path, updated }) =>
      `<url><loc>${SITE}${path}</loc>${updated ? `<lastmod>${updated}</lastmod>` : ""}</url>`
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("\n")}\n</urlset>\n`;
}

export function build(output) {
  const packs = readPacks();
  const files = {
    "index.html": homePage(packs),
    "404.html": layout({
      path: "404.html",
      title: `Page not found | ${NAME}`,
      description: "This page does not exist.",
      noindex: true,
      body: `<section class="hero"><div class="wrap"><h1>This page does not exist</h1><p class="lead">The problem may have been renamed.</p><p class="actions"><a class="button" href="${BASE}#problems">Browse the problems</a></p></div></section>`
    }),
    ...Object.fromEntries(packs.map((pack) => [`${pack.path}index.html`, packPage(pack)])),
    "llms.txt": llms(packs),
    "robots.txt": `User-agent: *\nAllow: /\nSitemap: ${SITE}sitemap.xml\n`,
    "sitemap.xml": sitemap(packs)
  };
  const target = resolve(output);
  if (basename(target) !== "dist") throw new Error("The output folder must be named dist");
  rmSync(target, { recursive: true, force: true });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(target, name)), { recursive: true });
    writeFileSync(join(target, name), text);
  }
  for (const name of readdirSync(join(here, "public")))
    copyFileSync(join(here, "public", name), join(target, name));
  return packs.length;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  console.log(`Built ${build(process.argv[2] ?? join(here, "dist"))} problem pages`);
