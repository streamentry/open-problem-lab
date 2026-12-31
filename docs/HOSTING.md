# Website hosting

The official site is <https://runlumi.app/open-problem-lab/>, served by the Cloudflare Worker `runlumi-open-problem-lab`. [`hosting.json`](../hosting.json) holds the address and [`wrangler.jsonc`](../wrangler.jsonc) the Worker routes.

The site is built from the problem packs by `site/build.mjs`, with no dependencies. A changed pack updates its page on the next push to `main`.

## Deployment

A push to `main` in `streamentry/open-problem-lab` runs [`site.yml`](../.github/workflows/site.yml). It tests and builds the site, deploys it to Cloudflare, compares the live pages with the build, and tells IndexNow about changed pages. Pull requests and forks never deploy.

The deploy job needs two repository secrets and fails with a clear message without them:

- `CLOUDFLARE_API_TOKEN`: a token limited to the RunLumi account and the `runlumi.app` zone, with **Workers Scripts: Edit** and **Workers Routes: Edit**.
- `CLOUDFLARE_ACCOUNT_ID`: the RunLumi account ID.

## Check locally

Node 22 or later is required.

```sh
node --test site/build.test.mjs site/hosting.test.mjs
node site/build.mjs
node site/hosting.mjs worker site/dist .hosting/worker
node site/hosting.mjs verify site/dist
```

The last command compares the live site with the build. To roll back, revert the change on `main`.
