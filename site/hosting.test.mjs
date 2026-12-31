// The official site and its GitHub Pages mirror are packaged from one build.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  brokenLinks,
  packageMirror,
  packageWorker,
  readConfig,
  rebase,
  sample,
  verifyLive
} from "./hosting.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const config = {
  official: new URL("https://runlumi.app/demo/"),
  mirror: new URL("https://runlumi.github.io/Demo/"),
  savesData: ["app/"]
};

function site(t, files) {
  const folder = mkdtempSync(join(tmpdir(), "hosting-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, "build", name)), { recursive: true });
    writeFileSync(join(folder, "build", name), text);
  }
  return { build: join(folder, "build"), out: join(folder, ".hosting", "out") };
}
const page = (path, body = "", lang = "en") =>
  `<html lang="${lang}"><head><title>T</title><link rel="canonical" href="https://runlumi.app/demo/${path}"></head><body>${body}</body></html>`;
const files = {
  "index.html": page(
    "",
    '<a href="/demo/a/">A</a> <a href="https://runlumi.app/demo/a/">B</a><link rel="stylesheet" href="/demo/s.css">'
  ),
  "a/index.html": page("a/", '<a href="/demo/">Home</a>', "vi"),
  "app/index.html":
    '<html lang="en"><head><title>App</title></head><body><p>Notes</p></body></html>',
  "s.css": "a{background:url(/demo/x.png)}",
  "sitemap.xml": "<loc>https://runlumi.app/demo/</loc>"
};

test("rebase changes root-relative URLs only", () => {
  assert.equal(
    rebase(
      '"/demo/a" (/demo/b) "/demo" https://runlumi.app/demo/ x/demo/ /demolition/',
      "/demo/",
      "/Demo/"
    ),
    '"/Demo/a" (/Demo/b) "/Demo" https://runlumi.app/demo/ x/demo/ /demolition/'
  );
});

test("the mirror works on its own path and names the official address", (t) => {
  const { build, out } = site(t, files);
  packageMirror(build, out, config);
  const text = (name) => readFileSync(join(out, name), "utf8");
  assert.match(text("index.html"), /<a href="\/Demo\/a\/">A/);
  assert.match(text("index.html"), /rel="canonical" href="https:\/\/runlumi\.app\/demo\/"/);
  assert.match(
    text("index.html"),
    /<body><aside data-official-address[^>]*>.*?<a href="https:\/\/runlumi\.app\/demo\/"/
  );
  assert.match(
    text("a/index.html"),
    /Địa chỉ chính thức là <a href="https:\/\/runlumi\.app\/demo\/a\/"/
  );
  assert.match(
    text("app/index.html"),
    /rel="canonical" href="https:\/\/runlumi\.app\/demo\/app\/"/
  );
  assert.match(text("app/index.html"), /Export a backup/);
  assert.doesNotMatch(text("index.html"), /Export a backup/);
  assert.equal(text("s.css"), "a{background:url(/Demo/x.png)}");
  assert.equal(text("sitemap.xml"), files["sitemap.xml"]);
});

test("the Worker serves the build unchanged under the project path", (t) => {
  const { build, out } = site(t, files);
  packageWorker(build, out, config);
  assert.equal(readFileSync(join(out, "demo/index.html"), "utf8"), files["index.html"]);
  assert.equal(readFileSync(join(out, "_redirects"), "utf8"), "/demo /demo/ 301\n");
  assert.match(
    readFileSync(join(out, "_headers"), "utf8"),
    /^\/demo\/\*\n  Cache-Control: .*no-transform$/m
  );
  assert.match(readFileSync(join(out, "demo/404.html"), "utf8"), /noindex/);
});

test("a broken link, a build for another address or an unsafe output folder stops packaging", (t) => {
  const broken = site(t, {
    ...files,
    "a/index.html": page("a/", '<a href="/demo/gone/">x</a>')
  });
  assert.deepEqual(brokenLinks(broken.build, "/demo/"), ["a/index.html: /demo/gone/"]);
  assert.throws(() => packageWorker(broken.build, broken.out, config), /broken local link/);
  assert.throws(() => packageMirror(broken.build, broken.out, config), /broken local link/);
  const other = site(t, {
    "index.html": page("").replace("runlumi.app", "elsewhere.test")
  });
  assert.throws(() => packageMirror(other.build, other.out, config), /is not under/);
  const large = site(t, { ...files, "big.json": "x".repeat(25 * 1024 * 1024 + 1) });
  assert.throws(
    () => packageWorker(large.build, large.out, config),
    /25 MiB per file: big\.json/
  );
  const good = site(t, files);
  assert.throws(() => packageWorker(good.build, good.build, config), /\.hosting/);
  assert.ok(existsSync(join(good.build, "index.html")));
});

test("live verification compares content, the slash redirect and missing pages", async (t) => {
  const { build } = site(t, files);
  const live =
    (change = {}) =>
    async (input) => {
      const url = new URL(input).href;
      const name = url.replace(config.official.href, "").replace(/(^|\/)$/, "$1index.html");
      if (url === "https://runlumi.app/demo")
        return new Response(null, { status: 301, headers: { location: "/demo/" } });
      const body = { ...files, ...change }[name];
      const response = new Response(body ?? "missing", { status: body ? 200 : 404 });
      Object.defineProperty(response, "url", { value: url });
      return response;
    };
  const once = { attempts: 1 };
  assert.equal(await verifyLive(build, config, { ...once, fetchImpl: live() }), 4);
  await assert.rejects(
    verifyLive(build, config, { ...once, fetchImpl: live({ "a/index.html": "old" }) }),
    /a\/index\.html: content differs/
  );
  await assert.rejects(
    verifyLive(build, config, {
      ...once,
      fetchImpl: live({ "hosting-check-missing-page/index.html": "soft 404" })
    }),
    /expected 404/
  );
  assert.equal(
    sample(
      Array.from({ length: 900 }, (_, i) => `${i}.html`),
      10
    ).length,
    11
  );
});

test("the Worker routes and deployment workflow match hosting.json", () => {
  const { official, mirror } = readConfig(new URL("hosting.json", root));
  const wrangler = JSON.parse(read("wrangler.jsonc"));
  const path = official.host + official.pathname.slice(0, -1);
  assert.deepEqual(
    wrangler.routes,
    [path, `${path}/*`].map((pattern) => ({ pattern, zone_name: official.host }))
  );
  assert.equal(wrangler.workers_dev, false);
  const workflow = read(".github/workflows/site.yml");
  assert.ok(workflow.includes(".github/wrangler/node_modules/.bin/wrangler deploy"));
  // The mirror sends readers to the official site, so it may only publish after that site is live.
  if (mirror) assert.match(workflow, /\n  deploy:\n(?:    .*\n)*?    needs: cloudflare\n/);
  for (const [, address] of workflow.matchAll(/indexnow(?:-ci)?\.mjs plan \S+ "([^"]+)"/g))
    assert.equal(address, official.href);
  for (const [, owner, name] of workflow.matchAll(
    /github\.repository == '([^/']+)\/([^']+)'/g
  )) {
    if (mirror)
      assert.equal(mirror.href, `https://${owner.toLowerCase()}.github.io/${name}/`);
  }
});
