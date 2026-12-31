#!/usr/bin/env node
// Package one verified build for its two hosts, using hosting.json:
//
//   node scripts/hosting.mjs worker <build> <out>   Cloudflare Worker assets for the official address
//   node scripts/hosting.mjs mirror <build> <out>   GitHub Pages copy that links to the official address
//   node scripts/hosting.mjs verify <build>         Compare the live official site with the build
//
// The build must already target the official address. Both outputs come from that one
// build, so the mirror's canonical, sitemap and social URLs always name the official site.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const TEXT = new Set([".html", ".css", ".js", ".mjs"]);
const VERIFY_LIMIT = 150;
// Cloudflare rejects a larger static asset.
const MAX_ASSET_BYTES = 25 * 1024 * 1024;
const CONCURRENCY = 8;
const TIMEOUT_MS = 15_000;
const NOTICES = {
  en: [
    "This is a mirror. The official address is",
    "Notes saved here stay at this address. Export a backup before you switch."
  ],
  vi: [
    "Đây là bản sao. Địa chỉ chính thức là",
    "Ghi chú đã lưu ở đây chỉ nằm ở địa chỉ này. Hãy xuất bản sao lưu trước khi chuyển."
  ],
  fr: ["Ceci est un miroir. L’adresse officielle est", ""],
  es: ["Esto es una copia. La dirección oficial es", ""]
};

const escapeHtml = (value) =>
  value.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]
  );
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function readConfig(file) {
  const {
    official,
    mirror = null,
    savesData = []
  } = JSON.parse(readFileSync(file, "utf8"));
  const check = (value) => {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      !/^\/[\w-]+\/$/.test(url.pathname) ||
      url.search ||
      url.hash
    ) {
      throw new Error(`Expected https://host/project/, got ${value}`);
    }
    return url;
  };
  return Object.freeze({
    official: check(official),
    mirror: mirror && check(mirror),
    savesData
  });
}

export function filesIn(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

const attribute = (tag, name) =>
  new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i")
    .exec(tag)
    ?.slice(1)
    .find((v) => v !== undefined);
export const canonicalOf = (html) => {
  const tag = (html.match(/<link\b[^>]*>/gi) ?? []).find(
    (link) => attribute(link, "rel")?.toLowerCase() === "canonical"
  );
  return tag ? attribute(tag, "href") : null;
};
const pagePath = (file) =>
  file === "404.html" ? "" : file.replace(/(^|\/)index\.html$/, "$1");

/** Point root-relative URLs at another base path. Absolute URLs are left alone. */
export function rebase(text, from, to) {
  return text.replace(
    new RegExp(
      `(?<![\\w.:/%-])${escapeRegExp(from.slice(0, -1))}(?=[/"'\`?#)\\s>&]|$)`,
      "g"
    ),
    to.slice(0, -1)
  );
}

export function mirrorPage(html, file, { official, mirror, savesData }) {
  const target =
    file === "404.html"
      ? official.href
      : (canonicalOf(html) ?? new URL(pagePath(file), official).href);
  const language = /<html\b[^>]*\slang\s*=\s*["']?([a-z]+)/i.exec(html)?.[1].toLowerCase();
  const [message, saved] = NOTICES[language] ?? NOTICES.en;
  const keep = savesData.some((prefix) => file.startsWith(prefix)) ? ` ${saved}` : "";
  const label = escapeHtml(decodeURI(target).replace(/^https:\/\//, ""));
  const notice = `<aside data-official-address style="padding:.6rem 1rem;background:#fff4d6;color:#2b2100;font:1rem/1.4 system-ui,sans-serif;text-align:center;overflow-wrap:anywhere">${message} <a href="${escapeHtml(target)}" style="color:#2b2100;font-weight:700;text-decoration:underline">${label}</a>.${keep}</aside>`;
  let page = rebase(html, official.pathname, mirror.pathname);
  if (!canonicalOf(page))
    page = page.replace(
      /<\/title>/i,
      (tag) => `${tag}\n<link rel="canonical" href="${escapeHtml(target)}">`
    );
  const marked = page.replace(/<body\b[^>]*>/i, (tag) => tag + notice);
  if (marked === page)
    throw new Error(`${file}: no <body> tag for the official address notice`);
  return marked;
}

/** Root-relative links and assets that do not exist under the given base path. */
export function brokenLinks(root, base) {
  const files = new Set(filesIn(root));
  const problems = [];
  for (const file of [...files].filter((name) => name.endsWith(".html"))) {
    const html = readFileSync(join(root, file), "utf8").replace(
      /<script\b(?![^>]*\ssrc)[\s\S]*?<\/script>/gi,
      ""
    );
    for (const [, , value] of html.matchAll(
      /\s(?:href|src)\s*=\s*(["'])(\/(?!\/)[^"']*)\1/gi
    )) {
      const path = decodeURIComponent(value.replaceAll("&amp;", "&").split(/[?#]/)[0]);
      const local = path.startsWith(base) ? path.slice(base.length) : null;
      const found =
        local !== null &&
        [local, `${local}index.html`, `${local}/index.html`, `${local}.html`].some((name) =>
          files.has(name)
        );
      if (!found) problems.push(`${file}: ${value}`);
    }
  }
  return problems;
}

function freshDirectory(build, out) {
  const [from, to] = [resolve(build), resolve(out)];
  if (!statSync(from).isDirectory() || !existsSync(join(from, "index.html")))
    throw new Error(`${build} is not a built site`);
  // Only ever clear the generated output folder.
  if (!to.split(sep).includes(".hosting"))
    throw new Error("Output must be inside a .hosting folder");
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
}

function assertOfficialBuild(build, { official }) {
  for (const file of filesIn(build).filter((name) => name.endsWith(".html"))) {
    const canonical = canonicalOf(readFileSync(join(build, file), "utf8"));
    if (canonical && !canonical.startsWith(official.href))
      throw new Error(`${file}: canonical ${canonical} is not under ${official.href}`);
  }
}

function assertLinks(root, base) {
  const broken = brokenLinks(root, base);
  if (broken.length)
    throw new Error(
      `${broken.length} broken local link(s):\n${broken.slice(0, 20).join("\n")}`
    );
}

export function packageWorker(build, out, config) {
  assertOfficialBuild(build, config);
  const large = filesIn(build).filter(
    (file) => statSync(join(build, file)).size > MAX_ASSET_BYTES
  );
  if (large.length)
    throw new Error(`Cloudflare accepts at most 25 MiB per file: ${large.join(", ")}`);
  const base = config.official.pathname;
  assertLinks(build, base);
  freshDirectory(build, out);
  const site = join(out, base);
  cpSync(build, site, { recursive: true });
  if (!existsSync(join(site, "404.html"))) {
    writeFileSync(
      join(site, "404.html"),
      `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Page not found</title></head><body style="font:1rem/1.6 system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem"><h1>Page not found</h1><p><a href="${base}">Go to the home page</a></p></body></html>\n`
    );
  }
  // A path without its final slash is the same page, so redirect it permanently.
  writeFileSync(join(out, "_redirects"), `${base.slice(0, -1)} ${base} 301\n`);
  // no-transform keeps Cloudflare from adding the scripts it injects into the rest of runlumi.app.
  writeFileSync(
    join(out, "_headers"),
    `${base}*\n  Cache-Control: public, max-age=0, must-revalidate, no-transform\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Frame-Options: SAMEORIGIN\n\n${base}_astro/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable\n`
  );
  return filesIn(site).length;
}

export function packageMirror(build, out, config) {
  if (!config.mirror) throw new Error("hosting.json has no mirror");
  assertOfficialBuild(build, config);
  freshDirectory(build, out);
  cpSync(build, out, { recursive: true });
  for (const file of filesIn(out).filter((name) => TEXT.has(extname(name)))) {
    const path = join(out, file);
    const text = readFileSync(path, "utf8");
    writeFileSync(
      path,
      file.endsWith(".html")
        ? mirrorPage(text, file, config)
        : rebase(text, config.official.pathname, config.mirror.pathname)
    );
  }
  assertLinks(out, config.mirror.pathname);
  return filesIn(out).length;
}

/** Every page when there are few, otherwise an even spread that includes the home page. */
export function sample(files, limit = VERIFY_LIMIT) {
  if (files.length <= limit) return files;
  const step = files.length / limit;
  return [
    ...new Set([
      "index.html",
      ...Array.from({ length: limit }, (_, i) => files[Math.floor(i * step)])
    ])
  ];
}

async function checkLive(build, { official }, fetchImpl) {
  const problems = [];
  const get = (url, redirect = "follow") =>
    fetchImpl(url, {
      redirect,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  const attempt = async (name, work) => {
    try {
      await work();
    } catch (error) {
      problems.push(`${name}: ${error.message}`);
    }
  };
  const files = sample(
    filesIn(build).filter((name) => name.endsWith(".html") && name !== "404.html")
  );
  const extras = [
    "sitemap-index.xml",
    "sitemap.xml",
    "robots.txt",
    "llms.txt",
    "rss.xml"
  ].filter((name) => existsSync(join(build, name)));
  const queue = [...files, ...extras].values();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (const file of queue)
        await attempt(file, async () => {
          const response = await get(new URL(pagePath(file), official));
          if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
          if (!response.url.startsWith(official.href))
            throw new Error(`redirected to ${response.url}`);
          if ((await response.text()) !== readFileSync(join(build, file), "utf8"))
            throw new Error("content differs from the build");
        });
    })
  );
  await attempt("address without its final slash", async () => {
    const response = await get(official.href.slice(0, -1), "manual");
    const location = response.headers.get("location");
    if (response.status !== 301 || new URL(location, official).href !== official.href)
      throw new Error(`HTTP ${response.status} to ${location}`);
  });
  await attempt("missing page", async () => {
    const response = await get(new URL("hosting-check-missing-page/", official));
    if (response.status !== 404) throw new Error(`HTTP ${response.status}, expected 404`);
  });
  return { checked: files.length + extras.length, problems };
}

export async function verifyLive(
  build,
  config,
  { fetchImpl = fetch, attempts = 6, delayMs = 10_000 } = {}
) {
  let result;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    result = await checkLive(build, config, fetchImpl);
    if (!result.problems.length) return result.checked;
    if (attempt < attempts) await delay(delayMs);
  }
  throw new Error(
    `${config.official.href} does not match the build:\n${result.problems.slice(0, 20).join("\n")}`
  );
}

async function main([command, build, out]) {
  const config = readConfig(
    join(dirname(fileURLToPath(import.meta.url)), "..", "hosting.json")
  );
  if (command === "worker" && out)
    console.log(
      `Packaged ${packageWorker(build, out, config)} files for ${config.official.href}`
    );
  else if (command === "mirror" && out)
    console.log(
      `Packaged ${packageMirror(build, out, config)} files for ${config.mirror.href}`
    );
  else if (command === "verify" && build)
    console.log(
      `Verified ${await verifyLive(build, config)} live files at ${config.official.href}`
    );
  else
    throw new Error(
      "Usage: hosting.mjs worker <build> <out> | mirror <build> <out> | verify <build>"
    );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  });
}
