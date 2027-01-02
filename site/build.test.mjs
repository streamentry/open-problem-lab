import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  build,
  clip,
  escape,
  packDates,
  packPage,
  readPacks,
  sitemap,
  SITE
} from "./build.mjs";
import { canonicalOf, filesIn } from "./hosting.mjs";

const folder = mkdtempSync(join(tmpdir(), "opl-"));
const dist = join(folder, "dist");
after(() => rmSync(folder, { recursive: true, force: true }));
const total = build(dist);
const read = (name) => readFileSync(join(dist, name), "utf8");
const pages = filesIn(dist).filter((name) => name.endsWith("index.html"));

test("every pack has one indexable page, listed on the home page and in the sitemap", () => {
  assert.equal(pages.length, total + 1);
  const [titles, descriptions] = [new Set(), new Set()];
  const [home, sitemap] = [read("index.html"), read("sitemap.xml")];
  for (const name of pages) {
    const html = read(name);
    const url = SITE + name.replace(/index\.html$/, "");
    assert.equal(canonicalOf(html), url);
    assert.ok(sitemap.includes(`<loc>${url}</loc>`), url);
    assert.ok(home.includes(`href="${new URL(url).pathname}"`), url);
    assert.equal(html.match(/<h1>/g).length, 1, name);
    assert.match(html, /<meta name="description" content="[^"]{50,170}">/, name);
    assert.doesNotMatch(html, /noindex/, name);
    JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html)[1]);
    titles.add(/<title>(.*?)<\/title>/.exec(html)[1]);
    descriptions.add(/<meta name="description" content="([^"]*)">/.exec(html)[1]);
  }
  assert.equal(titles.size, pages.length, "titles must be unique");
  assert.equal(descriptions.size, pages.length, "descriptions must be unique");
  assert.match(read("404.html"), /noindex/);
});

test("each evidence record keeps its source and stated limits", () => {
  for (const pack of readPacks()) {
    const html = read(`${pack.path}index.html`);
    for (const record of pack.evidence) {
      assert.ok(html.includes(escape(record.claim)), record.id);
      for (const limit of record.limitations)
        assert.ok(html.includes(escape(limit)), record.id);
    }
  }
});

test("pack text cannot inject markup or script links", () => {
  const [pack] = readPacks();
  const bad = "</script><img src=x onerror=alert(1)>";
  const html = packPage({
    ...pack,
    title: bad,
    evidence: [{ ...pack.evidence[0], source: { title: bad, url: "javascript:alert(1)" } }]
  });
  assert.doesNotMatch(html, /<img|javascript:/);
  assert.equal(html.match(/<\/script>/g).length, 1);
});

test("a page is dated only when Git can say when its pack changed", () => {
  const [pack] = readPacks(undefined, new Map());
  assert.equal(pack.updated, null);
  assert.doesNotMatch(packPage(pack), /Pack last changed|dateModified/);
  assert.doesNotMatch(sitemap([pack]), /lastmod/);

  const dated = { ...pack, updated: "2026-01-02" };
  assert.match(packPage(dated), /<time datetime="2026-01-02">/);
  assert.match(packPage(dated), /"dateModified":"2026-01-02"/);
  assert.equal(sitemap([dated]).match(/<lastmod>2026-01-02<\/lastmod>/g).length, 2);
  assert.equal(packDates(folder).size, 0, "a folder outside Git gives no dates");
});

test("with full history every pack gets a date", (context) => {
  let shallow;
  try {
    shallow = execFileSync("git", ["rev-parse", "--is-shallow-repository"], {
      cwd: new URL("..", import.meta.url),
      encoding: "utf8"
    }).trim();
  } catch {
    shallow = "unknown";
  }
  if (shallow !== "false") return context.skip("needs full Git history");
  for (const pack of readPacks())
    assert.match(pack.updated ?? "", /^\d{4}-\d{2}-\d{2}$/, pack.path);
});

test("descriptions end at a word", () => {
  assert.equal(clip("one two three", 9), "one two…");
  assert.equal(clip("short"), "short");
});
