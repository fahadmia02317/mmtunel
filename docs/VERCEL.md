# Deploying to Vercel (Hobby / Free)

This guide deploys the existing root `Dockerfile` to Vercel using GitHub repository integration. It was written against Vercel's container-runtime documentation as of December 2026. **The container runtime is in beta on all plans, including Hobby.** Read the limitations section before relying on this for production traffic.

## What works and what does not

| Feature | On Vercel containers |
|---------|----------------------|
| Landing page, docs page, `/health` | Works |
| API create/list/get/delete | Works on a single warm instance |
| Public URL reverse proxy (HTTP) | Works on a single warm instance |
| TLS | Terminated at the Vercel edge; no cert setup in the container |
| WebSocket upgrades | **Not verified** — Vercel's container docs do not guarantee raw HTTP Upgrade passthrough. Use a VPS/Docker host if you need it |
| Localhost bridge | **Best-effort only** — long-polls and in-memory queues are tied to one instance; idle scale-down and multiple instances break affinity. Use a VPS/Docker host for reliable bridge mode |
| SQLite state | **Not supported** — the `better-sqlite3` native addon can crash with SIGSEGV in Vercel's container sandbox, and the filesystem is ephemeral. Use PostgreSQL |

## Before you start

- A Vercel account (Hobby is free) and a GitHub account.
- A domain you control, e.g. `example.com`, for `p.example.com` and `*.p.example.com`.
- A long random API key of your own. Never use a real production secret in a public repo or in docs.

### Hobby plan facts (verify on Vercel's pricing page before relying on them)

Hobby is a free tier intended for personal, non-commercial use under Vercel's fair-use policy. It has **usage limits, not unlimited hosting**. Published included usage includes roughly: 100 GB Fast Data Transfer, 10 GB Fast Origin Transfer, 1,000,000 CDN requests, 4 CPU-hours Active CPU, 360 GB-hours provisioned memory, 1,000,000 function invocations, 50 custom domains per project, 100 deployments/day, and 200 projects. Function maximum duration is 300s. Runtime logs are retained for 1 hour.

When Hobby limits are exceeded there are no billing cycles — in most cases you must wait up to 30 days for the feature to become available again, and you cannot purchase additional Hobby usage. Domain registration/renewal costs are separate. Platform policies, pricing, and limits can change; check `vercel.com/docs/plans/hobby` and `vercel.com/pricing` for current values. Nothing here guarantees free hosting forever.

## Step 1 — Fork or clone the repository

```bash
git clone https://github.com/fahadmia02317/mmtunel.git
cd mmtunel
```

Or click **Fork** on GitHub and clone your fork. Push any changes to your own `main` branch; Vercel deploys from there.

## Step 2 — Import the repository into Vercel

1. Sign in at `vercel.com` and choose **Add New → Project**.
2. Import your fork/clone from GitHub (grant Vercel access to the repository if prompted).
3. Leave the default project name or choose your own. Do **not** add a framework preset manually at this point.

## Step 3 — Configure the Docker deployment

Vercel selects the **Container** preset automatically when it detects a root `Dockerfile` and no other framework. This repo has no framework, so the existing `Dockerfile` is used as-is.

If Vercel reports a different framework or ignores the Dockerfile, force the container preset:

```bash
vercel project update --framework container --yes
```

Alternatively add a `vercel.json` containing `{ "framework": "container" }` to your fork. The Dockerfile is a two-stage build: the builder stage installs Python and C++ build tools so `better-sqlite3` can compile when no prebuilt binary is available, and the runtime stage copies only the compiled `node_modules`. The image runs `node src/server.js` as a non-root user and exposes port 8080.

**Port:** Vercel routes HTTP to port **80** by default. This app reads `PORT` from the environment (default 8080), so set `PORT=80` in Vercel environment variables — do not change the Dockerfile. The `EXPOSE 8080` line is informational only.

## Step 4 — Add environment variables

In **Project Settings → Environment Variables**, add at least:

| Variable | Value | Notes |
|----------|-------|-------|
| `PORT` | `80` | Required for Vercel's default port routing |
| `BASE_DOMAIN` | `p.example.com` | Your own apex; previews become `pv-xxxx.p.example.com` |
| `API_KEYS` | a long random string you generate | Mode A auth. Use `API_KEY_VALIDATE_URL` instead if your backend validates keys |

Recommended additions:

| Variable | Suggested value | Why |
|----------|-----------------|-----|
| `HOST` | `0.0.0.0` | Listen on all interfaces inside the container |
| `DEFAULT_TTL_SECONDS` | `300` | 5-minute default for Meldrix compatibility |
| `MIN_TTL_SECONDS` | `5` | Shortest allowed TTL; below this returns 400 |
| `MAX_TTL_SECONDS` | `3600` | Longest allowed TTL; `0` enables unlimited mode. Any positive value allowed |
| `RATE_LIMIT_PER_MINUTE` | `30` | Per-key creation limit |
| `MAX_CONCURRENT_PER_KEY` | `5` | Per-key active cap |
| `MAX_TOTAL_PREVIEWS` | `1000` | Global cap — lower it on Hobby |
| `TRUST_PROXY` | `false` initially | Set `true` only if host routing fails (see troubleshooting) |
| `ALLOW_PRIVATE_TARGETS` | `false` | Keep SSRF protection on |
| `ALLOW_UNAUTHENTICATED_DEV` | `false` | Never enable in production |
| `STORAGE_BACKEND` | `postgres` | **Required on Vercel.** SQLite is not supported here (native crash + ephemeral filesystem) |
| `DATABASE_URL` | your Postgres URL | Required when `STORAGE_BACKEND=postgres` |

Apply variables to **Production** (and Preview if you want branch deployments to work). Never put real keys in the repository or in `vercel.json`.

## Step 5 — Deploy

Click **Deploy**. Vercel builds the Dockerfile, stores the image in Vercel Container Registry, and routes traffic to the container function. Wait for the deployment to become **Ready**, then open the generated `*.vercel.app` URL:

```bash
curl https://<your-project>.vercel.app/health
```

You should see `"status":"ok"` and your configured `base_domain`.

## Step 6 — Add a custom domain

1. Go to **Project Settings → Domains**.
2. Add `p.example.com` (the API/landing host).
3. Add `*.p.example.com` (the preview host). A wildcard domain does **not** cover its apex, so both entries are required.
4. For the wildcard certificate, Vercel needs DNS challenge access: either use Vercel nameservers for the zone, or delegate `_acme-challenge` to Vercel with `NS` records at your current DNS provider while keeping your existing nameservers. Follow the exact records shown in Vercel's Domains UI.
5. Wait until both domains show a valid configuration and an issued certificate.

## Step 7 — Configure wildcard DNS

If you use Vercel nameservers, Vercel manages the records for you. If you keep an external DNS provider, add records equivalent to these (use the exact CNAME target Vercel shows for your project):

| Type | Name | Value | Purpose |
|------|------|-------|---------|
| CNAME | `p` | `<your-project-cname>.vercel-dns.com` | API and landing host |
| CNAME | `*.p` | `<your-project-cname>.vercel-dns.com` | All `pv-xxxx.p.example.com` previews |
| NS | `_acme-challenge` | `ns1.vercel-dns.com.` | Wildcard certificate validation (if delegating) |
| NS | `_acme-challenge` | `ns2.vercel-dns.com.` | Wildcard certificate validation (if delegating) |

For a wildcard one level deeper (`*.p.example.com`), some providers require the challenge name `_acme-challenge.p`. Follow Vercel's UI instructions for your exact zone. DNS changes can take time to propagate.

## Step 8 — Verify the API domain and wildcard preview domain

```bash
# API host
curl https://p.example.com/health

# Landing page and docs
curl -I https://p.example.com/
curl -I https://p.example.com/docs

# An unknown preview subdomain should return a branded 404 page
curl -I https://pv-doesnotexist.p.example.com/
```

The `/health` response must show `"base_domain":"p.example.com"`. If the wildcard host returns a Vercel 404 instead of this app's preview error page, DNS or the domain assignment is wrong.

## Step 9 — Test `/health`

Expected response shape:

```json
{
  "status": "ok",
  "service": "meldrix-temp-preview",
  "base_domain": "p.example.com",
  "active_previews": 0,
  "uptime_seconds": 12,
  "timestamp": "2026-12-17T20:40:29.635Z"
}
```

## Step 10 — Create a preview through the API

```bash
curl -X POST https://p.example.com/api/temp-preview \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"target_url":"https://example.com","ttl_seconds":300}'
```

A `201` response includes `preview_url`. Open it in a browser — it should proxy to `https://example.com`. Then check that it expires: after the TTL, the URL returns `410 Gone`.

If you get `401`, check that `API_KEYS` was set for the **Production** environment. If you get `404` on the preview URL, check `BASE_DOMAIN` and the wildcard DNS. See the [API docs](API.md) for more examples.

## Limitations and when to use a VPS

Vercel's container runtime is powerful but different from a long-running server:

- **Beta runtime** — container support is in beta on all plans; behaviour and limits can change.
- **Scale-to-zero** — instances with no traffic scale down after 5 minutes in production and 30 seconds in preview, with a 30-second `SIGTERM` grace period. This app handles `SIGTERM` and persists previews, but SQLite data on the ephemeral filesystem is lost. Use PostgreSQL for durable previews.
- **PostgreSQL is required** — set `STORAGE_BACKEND=postgres` and `DATABASE_URL`. SQLite is not supported on Vercel: the native addon can crash with SIGSEGV in the sandbox and the filesystem is ephemeral. In postgres mode the SQLite module is never loaded. Even with PostgreSQL, bridge queues and rate windows remain process-local.
- **Localhost bridge** — bridge long-polls (25s) fit under the 300s function duration, but task queues live in one process. Bridge mode on Vercel is best-effort; use a single VPS or Docker container for reliable bridging.
- **WebSocket proxying** — Vercel's container documentation does not guarantee raw HTTP Upgrade passthrough. Public-mode WebSocket proxying is unverified on Vercel; use a VPS/Docker host if you need it.
- **Resource limits** — Hobby included usage is finite (see above). Heavy preview traffic consumes data transfer, invocations, and CPU. Domain costs are separate.
- **Preview deployments** — branch deployments scale down faster (30s idle). Test against the production domain for stable behaviour.

**Recommendation:** use Vercel Hobby to try the project, host the landing/docs pages, and run low-volume public-mode previews. For reliable localhost bridging, WebSockets, or predictable always-on state, deploy the same Dockerfile to a VPS or a container host as described in the [Deployment Guide](DEPLOYMENT.md).

## Troubleshooting

| Symptom | Check |
|---------|-------|
| Build ignores Dockerfile | Set framework to `container` (`vercel project update --framework container --yes`) |
| App returns 404 on every path | `PORT` must be `80` on Vercel |
| Preview URLs return Vercel 404 | Wildcard domain not added or DNS not pointing to the project |
| `401` on create | `API_KEYS` missing for the Production environment |
| `500 FUNCTION_INVOCATION_FAILED` / `SIGSEGV` | `STORAGE_BACKEND=sqlite` on Vercel — set `STORAGE_BACKEND=postgres` and `DATABASE_URL` |
| Preview works once then 404s | SQLite on ephemeral filesystem, or no shared Postgres state |
| Bridge disconnects | Expected on scale-to-zero/multi-instance; use a VPS |
