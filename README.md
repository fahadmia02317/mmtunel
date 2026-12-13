# Meldrix Temp Preview

Standalone temporary preview tunnel service for Meldrix (`meldrix.com`).

Instant 5-minute previews on auto-generated subdomains:

```
https://pv-65gz4d93.p.meldrixai.xyz  ->  your target_url  (expires in 300s)
```

## Design goals

- **Zero client download** - no CLI, no binary, no local agent to install.
- **Zero login friction** - no new project, no browser OAuth flow for the preview itself.
- **API-key auth only** - `Authorization: Bearer <API_KEY>` or `X-API-Key`, tied to Meldrix.
- **Single request** - one `POST /api/temp-preview` creates a live preview.
- **5-minute TTL** - default and hard cap is 300 seconds. Expired previews return `410 Gone` and are cleaned up automatically.
- **Separate service** - its own codebase, port, env and lifecycle. It does not touch Meldrix project creation or login flows.

Important clarification: this service reverse-proxies to a **reachable** `target_url` (for example a Vercel preview, a staging server, a Cloudflare Tunnel URL, or any public http/https URL). Because there is no local client, it cannot reach a laptop `localhost` by itself. Meldrix creates the public target first, then calls this API once.

## Architecture

```
Browser
  |
  |  https://pv-xxxx.p.meldrixai.xyz/path
  v
Cloudflare wildcard DNS  *.p.meldrixai.xyz
  |
  v
meldrix-temp-preview (this service, port 8080)
  |-- POST /api/temp-preview   (API key) -> creates pv-xxxx, TTL 300s
  |-- GET  /health
  |-- *.p.meldrixai.xyz/*      -> reverse proxy to target_url (HTTP + WebSocket)
  |
  v
target_url (public http/https)
```

State is in-memory with a periodic sweeper. That is intentional for 5-minute previews: no database, no persistence needed. Run one instance, or put a sticky load balancer in front if you scale out (see Limitations).

## Quick start (local)

Requires Node 18.17 or newer. No dependencies to install.

```bash
cp .env.example .env
# edit .env: set a real API_KEYS value
npm start
# meldrix-temp-preview listening on http://0.0.0.0:8080
```

Smoke test (starts a dummy target plus this service, creates a 2-second preview, proxies to it, then checks expiry returns 410):

```bash
npm run smoke
```

## DNS setup (required for real subdomains)

Point the wildcard at this server. With Cloudflare DNS for `meldrixai.xyz`:

| Type | Name | Content | Proxy |
|------|------|---------|-------|
| A    | `*.p` | your server public IP | DNS only, or proxied if your origin handles forwarded hosts |
| A    | `p`   | your server public IP | same as above, for the apex API host |

If this service sits behind Cloudflare Tunnel or nginx, route `*.p.meldrixai.xyz` and `p.meldrixai.xyz` to `localhost:8080` on the origin and set `TRUST_PROXY=true`.

TLS: terminate at Cloudflare (wildcard cert for `*.p.meldrixai.xyz` needs an Advanced Certificate Manager wildcard, or use a Tunnel hostname route). The Node service itself speaks plain HTTP and expects a TLS terminator in front in production.

## Configuration (.env)

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` | `8080` | Listen port |
| `HOST` | `0.0.0.0` | Listen address |
| `BASE_DOMAIN` | `p.meldrixai.xyz` | Preview apex. Previews are `pv-<random>.<BASE_DOMAIN>` |
| `DEFAULT_TTL_SECONDS` | `300` | TTL when request omits `ttl_seconds` |
| `MAX_TTL_SECONDS` | `300` | Hard cap. Larger requests are clamped to this |
| `MIN_TTL_SECONDS` | `5` | Floor for clamped TTLs |
| `API_KEYS` | empty | Comma-separated local key store (Mode A) |
| `API_KEY_VALIDATE_URL` | empty | Meldrix validation endpoint (Mode B, takes precedence) |
| `API_KEY_VALIDATE_TIMEOUT_MS` | `3000` | Timeout for Mode B calls |
| `ALLOW_UNAUTHENTICATED_DEV` | `false` | Dev only. Never enable in production |
| `RATE_LIMIT_PER_MINUTE` | `30` | Preview creations per API key per minute |
| `MAX_CONCURRENT_PER_KEY` | `5` | Max active previews per API key |
| `MAX_TOTAL_PREVIEWS` | `1000` | Global active preview cap |
| `ALLOW_PRIVATE_TARGETS` | `false` | Dev only. Allows private/loopback targets for local tests |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-Host` from a trusted proxy |
| `CLEANUP_INTERVAL_MS` | `5000` | Expired-preview sweeper interval |

## API

### Create a preview

`POST /api/temp-preview`

Headers: `Authorization: Bearer <API_KEY>` (or `X-API-Key: <API_KEY>`), `Content-Type: application/json`

Body:

```json
{ "target_url": "https://example.com", "ttl_seconds": 300 }
```

`ttl_seconds` is optional. It defaults to 300 and is clamped to `MAX_TTL_SECONDS`.

Success `201 Created`:

```json
{
  "preview_url": "https://pv-65gz4d93.p.meldrixai.xyz",
  "subdomain": "pv-65gz4d93",
  "target_url": "https://example.com",
  "expires_at": "2026-12-13T18:43:29.635Z",
  "ttl_seconds": 300,
  "created_at": "2026-12-13T18:38:29.635Z"
}
```

Errors: `400` invalid or blocked `target_url`, `401` missing/invalid API key, `429` rate limit or concurrent/global cap (with `Retry-After` when applicable).

Example:

```bash
curl -X POST https://p.meldrixai.xyz/api/temp-preview \
  -H "Authorization: Bearer YOUR_MELDRIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"target_url":"https://example.com"}'
```

### List my previews

`GET /api/temp-previews` with the same API key. Returns only previews owned by that key.

### Get one preview

`GET /api/temp-preview/<subdomain>` with the same API key. Returns `404` if missing or owned by another key, `410` if expired.

### Delete a preview early

`DELETE /api/temp-preview/<subdomain>` with the same API key. Frees the slot immediately.

### Health

`GET /health` returns `{ status, service, base_domain, active_previews, uptime_seconds, timestamp }`. No auth required, suitable for load balancer health checks.

### Proxy behaviour

Any request to `https://pv-<random>.p.meldrixai.xyz/<path>` is reverse-proxied to `target_url` with the original path and query preserved. HTTP methods, bodies, and response status/headers are forwarded. WebSocket upgrades (`101 Switching Protocols`) are proxied as well.

Forwarded headers added on the way to the target:

- `Host` is rewritten to the target host
- `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`
- `X-Preview-Subdomain`, `X-Preview-Expires-At`

Expired previews return `410 Gone` with a small HTML page for browsers or JSON for API clients. Unknown subdomains return `404`.

## Meldrix integration

Call this service from the Meldrix backend (never from the browser with a privileged key):

```js
const res = await fetch('https://p.meldrixai.xyz/api/temp-preview', {
  method: 'POST',
  headers: {
    authorization: 'Bearer ' + process.env.MELDRIX_PREVIEW_API_KEY,
    'content-type': 'application/json'
  },
  body: JSON.stringify({ target_url: userTargetUrl })
});
const preview = await res.json();
// preview.preview_url is ready to show the user. It dies in 5 minutes.
```

Auth modes:

- **Mode A, local key store:** set `API_KEYS=key1,key2` on this service and send one of those keys from Meldrix. Simplest to start.
- **Mode B, Meldrix validation:** set `API_KEY_VALIDATE_URL=https://meldrix.com/api/internal/validate-key`. This service calls it with `GET` plus `Authorization: Bearer <key>` and `X-API-Key: <key>`, expects a 2xx response (optionally `{ "valid": true }`), and caches positives for 60 seconds. Use this when Meldrix owns key issuance and rotation.

## Security and abuse guardrails

- `target_url` must be `http` or `https`, must not contain credentials, and must not point back at the preview domain.
- Blocked at creation: `localhost` and suffixes `.localhost`, `.local`, `.internal`, `.intranet`, `.home`, `.corp`; `metadata.google.internal`; `169.254.169.254`; loopback, RFC1918 private ranges (10/8, 172.16/12, 192.168/16), link-local 169.254/16, CGNAT 100.64/10, benchmarking 198.18/19, multicast/reserved, IPv6 `::1`, unique-local `fc00::/7`, and link-local `fe80::/10`. Hostnames are DNS-resolved at creation and every one of the resolved addresses is checked.
- The same DNS check is repeated before each proxied request and each WebSocket upgrade.
- Per-key rate limit on creations (`RATE_LIMIT_PER_MINUTE`, sliding 60-second window, `429` with `Retry-After`).
- Per-key concurrent cap (`MAX_CONCURRENT_PER_KEY`) and a global cap (`MAX_TOTAL_PREVIEWS`).
- API keys are hashed (SHA-256) before being used as internal identifiers. Raw keys are never stored in preview records.
- `ALLOW_PRIVATE_TARGETS=true` disables the private-address checks. It exists only so the smoke test can target `127.0.0.1`. Keep it `false` in production.

Residual risk to know about: DNS is checked at creation and again per request, but a hostile hostname could still rebind between check and connect (TOCTOU). If you need stronger guarantees, resolve once, connect to the validated IP, and pin TLS SNI/Host to the original hostname. That is a documented next step, not hidden behaviour.

## Docker

```bash
docker build -t meldrix-temp-preview .
docker run --env-file .env -p 8080:8080 meldrix-temp-preview
```

The image runs as a non-root user and includes a `/health` healthcheck.

## Project structure

```
src/config.js    env loading and defaults
src/validate.js  target_url validation and SSRF checks
src/store.js     in-memory preview store, slug generation, expiry sweep
src/auth.js      API-key extraction, local/remote validation, rate limiting
src/proxy.js     HTTP reverse proxy and WebSocket upgrade proxy
src/server.js    HTTP server, API routes, wildcard host routing, cleanup timer
scripts/smoke-test.js  end-to-end smoke test
Dockerfile
.env.example
```

## Limitations

- Single-process in-memory state. Restarting the service drops active previews (they only live 5 minutes, so this is acceptable). For multiple replicas you would need a shared store (for example Redis) plus sticky routing by subdomain, because a preview created on replica A must be proxied by whichever replica receives the wildcard request.
- Plain HTTP origin. Put Cloudflare, nginx, or a tunnel in front for TLS.
- The target must be reachable from this server. Private or loopback targets are blocked by design.

## Runbook

- Preview returns 404 immediately: wrong `BASE_DOMAIN`, wildcard DNS not pointing at this server, or the subdomain was mistyped. Check `GET /health` `base_domain` matches DNS.
- Preview returns 410: the 5 minutes elapsed. Create a new one.
- Creation returns 429: per-key rate limit, per-key concurrent cap, or global cap. Wait, delete old previews, or raise the env limits deliberately.
- Creation returns 400 for a valid-looking URL: the hostname resolves to a private address, or uses a blocked suffix. Use a public hostname for the target.
- Creation returns 401: key not in `API_KEYS`, or the Meldrix validation endpoint rejected it. Check `auth_mode` in the startup log.


## Landing Page and Docs Page

Dark-mode developer portal pages matching the Meldrix portal aesthetic. Both are self-contained static files with inline CSS and JS, no build step and no external assets.

| Route | File | Purpose |
|-------|------|---------|
| `GET /` (browser requests) | `public/index.html` | Landing page with hero and live request tester |
| `GET /index.html` | `public/index.html` | Same landing page |
| `GET /docs` and `GET /docs.html` | `public/docs.html` | Three-column API documentation |

Notes:

- `GET /` with a non-HTML `Accept` header still returns the JSON service summary, so API clients and health probes are unaffected.
- The landing tester sends a real `POST /api/temp-preview` when the page is served by this API. On purely static hosting it falls back to a clearly labelled demo `201` response generated locally, with a live 300s countdown.
- Landing tester and docs code panel both support cURL, PowerShell, JavaScript and Python tabs, plus one-click Copy for code, JSON responses and preview links.
- Docs layout: left sidebar (Getting Started and API Reference with scrollspy), center reference content with method badges, parameter and response tables, and status codes, right sticky code and response panel that follows the selected endpoint.
- To deploy the pages without the API, serve the `public/` folder from any static host. To deploy everything together, run this service behind the wildcard domain as described above; the Dockerfile already copies `public/`.


## CI/CD: GitHub Actions, GHCR and Bunny Magic Containers

The workflow at `.github/workflows/build.yml` runs on every push to `main`:

1. Logs in to GitHub Container Registry (`ghcr.io`) with `GITHUB_TOKEN`.
2. Builds the root `Dockerfile` and pushes `ghcr.io/<owner>/<repo>:<commit-sha>`.
3. Calls the BunnyWay container update action to roll the Magic Containers app to that exact commit tag.

Required repository settings (Settings, then Secrets and variables, then Actions):

| Kind | Name | Value |
|------|------|-------|
| Variable | `APP_ID` | Bunny.net Magic Containers application ID |
| Secret | `BUNNYNET_API_KEY` | Bunny.net API key |

Notes:

- The Bunny container name in the workflow is `app`. It must match the container name on the Magic Containers app, and that container should listen on port `8080` (the port exposed by the Dockerfile).
- Each build is tagged only with the commit SHA, and the Bunny step deploys that same SHA, so deploys are reproducible and rollbacks are a redeploy of an older SHA tag.
- The GHCR package inherits repository visibility. If the package is private, make sure Bunny can pull it, or set the package visibility accordingly after the first push.
- `.dockerignore` excludes `.env`, `.git` and local logs from the build context. Runtime secrets are injected by Bunny, not baked into the image.


## Localhost Bridge: expose localhost for 5 minutes

Public mode proxies to a reachable `target_url`. That cannot reach an app on your own machine: the preview server sits on the public internet, your localhost sits behind NAT and a firewall, and SSRF rules block private targets by design. Localhost mode solves this with a tiny outbound bridge client that you run on your own machine. No package installation is needed: the bridge is a single file using only the Node.js or Python 3 standard library you already have.

### TL;DR

1. Start your local app (for example on port 3000).
2. Call `POST /api/temp-preview` with `mode: "localhost"` and your `local_port`.
3. Run the returned `bridge_command` on your machine.
4. Open the returned `preview_url`. It lives for 300 seconds.

### Step 1: Start your local app

Start whatever you want to expose. The repo includes a demo app for trying the flow:

```bash
node demo-localhost/server.js
# demo localhost app listening on http://127.0.0.1:3000
```

Verify it locally first:

```bash
curl http://localhost:3000/health
curl http://localhost:3000/api/info
```

### Step 2: Create a localhost preview via the API

```bash
curl -X POST https://p.meldrixai.xyz/api/temp-preview \
  -H "Authorization: Bearer YOUR_MELDRIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"mode":"localhost","local_port":3000,"ttl_seconds":300}'
```

A `201` response includes `preview_url`, `subdomain`, `expires_at`, `mode: "localhost"`, `local_port`, a one-time `bridge_token`, and ready-made `bridge_command` / `bridge_command_python` strings with your id and token filled in. Save the whole response.

### Step 3: Run the bridge on your machine

Run the `bridge_command` from the response:

```bash
curl -fsSL https://p.meldrixai.xyz/bridge.js -o bridge.js
node bridge.js --server https://p.meldrixai.xyz --id pv-xxxxxxxx --token YOUR_BRIDGE_TOKEN --port 3000
```

No Node.js? The Python bridge speaks the identical protocol:

```bash
curl -fsSL https://p.meldrixai.xyz/bridge.py -o bridge.py
python3 bridge.py --server https://p.meldrixai.xyz --id pv-xxxxxxxx --token YOUR_BRIDGE_TOKEN --port 3000
```

Expected output:

```
Meldrix localhost bridge connected
  preview id : pv-xxxxxxxx
  forwarding : http://127.0.0.1:3000  ->  preview subdomain (expires with the preview)
  server     : https://p.meldrixai.xyz
```

Keep this terminal open while the preview is live. Ctrl+C stops the bridge early.

### Step 4: Open the preview URL

Open `preview_url` from any browser or device. Each visitor request travels from the browser to the preview service, over the bridge connection to your machine, then to your local app, and the response returns the same way. With the demo app, the landing page reads "Hello from localhost:3000" and `GET /api/info` on the preview URL returns `"servedFrom": "localhost:3000"` with `"viaBridge": true`, proving the response was generated on your machine.

### Step 5: Stop or let it expire

- Ctrl+C in the bridge terminal stops early. Visitors then get `502 Bridge Offline`.
- At `expires_at` (300s after creation) the preview, token and bridge connection all end. The bridge notices on its next poll and exits by itself.
- After expiry the preview URL returns `410 Gone`. Create a new preview for a new link. Every preview gets a fresh subdomain and token.

### Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| `502 Bridge Offline` | Bridge is not running | Start the bridge again with the same id and token |
| Bridge cannot reach the local app | Local app is not on that port | Check `curl http://localhost:3000/health`, then fix `local_port` |
| `401` invalid bridge token | Token does not match this preview | Use the exact `bridge_command` from the create response |
| `410 Gone` | The 300s TTL elapsed | Create a new preview and run its new bridge command |
| Page loads but API calls fail | App hardcodes localhost URLs | Use relative URLs in your app, or set its public base URL to the preview URL |

### Security and limits

- The bridge token is stored only as a SHA-256 hash and is returned once at creation. Treat it like a password: anyone holding it can claim the bridge slot for that preview. Never commit it.
- The bridge only ever dials loopback addresses (`127.0.0.1`, `localhost`, `::1`) on your own machine, on the port you configured. The preview server never dials your private network.
- Localhost mode buffers request and response bodies (`BRIDGE_MAX_BODY_BYTES`, default 10 MB per request). Streaming responses and WebSocket upgrades to the local target are not supported in this mode (`501`); use public URL mode for WebSocket-heavy apps.
- Run one bridge process per preview URL. Each preview needs its own API call and its own token.
- Bridge endpoints are `GET /api/temp-preview/{id}/bridge/poll` (long-poll, `X-Bridge-Token` header or `token` query) and `POST /api/temp-preview/{id}/bridge/result`. Wrong tokens get `401`, expired previews get `410`.
- Tunables: `BRIDGE_OFFLINE_AFTER_MS` (default 15000), `BRIDGE_POLL_TIMEOUT_MS` (default 25000), `BRIDGE_REQUEST_TIMEOUT_MS` (default 30000).

### Test it locally

```bash
npm run smoke:localhost
```

This starts a dummy local target, creates a localhost preview through the API, starts the Node bridge against it, verifies a visitor request is proxied through the bridge to the local target, checks wrong-token `401`, bridge-offline `502`, and expiry cleanup. The Python bridge (`bridge/bridge.py`) implements the identical protocol and is verified the same way.

## CI/CD: GitHub Actions, GHCR and Bunny Magic Containers

The workflow at `.github/workflows/build.yml` runs on every push to `main`:

1. Logs in to GitHub Container Registry (`ghcr.io`) with `GITHUB_TOKEN`.
2. Builds the root `Dockerfile` and pushes `ghcr.io/<owner>/<repo>:<commit-sha>`.
3. Calls the BunnyWay container update action to roll the Magic Containers app to that exact commit tag.

Required repository settings (Settings, then Secrets and variables, then Actions):

| Kind | Name | Value |
|------|------|-------|
| Variable | `APP_ID` | Bunny.net Magic Containers application ID |
| Secret | `BUNNYNET_API_KEY` | Bunny.net API key |

Notes:

- The Bunny container name in the workflow is `app`. It must match the container name on the Magic Containers app, and that container should listen on port `8080` (the port exposed by the Dockerfile).
- Each build is tagged only with the commit SHA, and the Bunny step deploys that same SHA, so deploys are reproducible and rollbacks are a redeploy of an older SHA tag.
- The GHCR package inherits repository visibility. If the package is private, make sure Bunny can pull it, or set the package visibility accordingly after the first push.
- `.dockerignore` excludes `.env`, `.git` and local logs from the build context. Runtime secrets are injected by Bunny, not baked into the image.


## Localhost Bridge: expose localhost for 5 minutes

Public mode proxies to a reachable `target_url`. That cannot reach an app on your own machine: the preview server sits on the public internet, your localhost sits behind NAT and a firewall, and SSRF rules block private targets by design. Localhost mode solves this with a tiny outbound bridge client that you run on your own machine. No package installation is needed: the bridge is a single file using only the Node.js or Python 3 standard library you already have.

### Flow

1. Create a localhost preview with the normal API key:

```bash
curl -X POST https://p.meldrixai.xyz/api/temp-preview \
  -H "Authorization: Bearer YOUR_MELDRIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"mode":"localhost","local_port":3000,"ttl_seconds":300}'
```

The `201` response includes the usual `preview_url`, `subdomain` and `expires_at`, plus `mode: "localhost"`, `local_port`, a one-time `bridge_token`, and ready-made `bridge_command` / `bridge_command_python` strings with your id and token filled in.

2. Run the bridge on your machine (same machine as your dev server):

```bash
curl -fsSL https://p.meldrixai.xyz/bridge.js -o bridge.js
node bridge.js --server https://p.meldrixai.xyz --id pv-xxxxxxxx --token YOUR_BRIDGE_TOKEN --port 3000
```

Python alternative: download `bridge.py` from the same host and run `python3 bridge.py` with the same flags. The bridge long-polls the service, forwards each visitor request to `127.0.0.1:3000` on your machine, and posts the response back. Keep it running until expiry; Ctrl+C stops it, and it exits by itself when the preview expires.

3. Share `preview_url`. Visitors reach your local app through the bridge for exactly the TTL (300s by default). After expiry the preview, token and bridge connection all end.

### Security and limits

- The bridge token is stored only as a SHA-256 hash and is returned once at creation. Treat it like a password: anyone holding it can claim the bridge slot for that preview.
- The bridge only ever dials loopback addresses (`127.0.0.1`, `localhost`, `::1`) on your own machine, on the port you configured. The preview server never dials your private network.
- If the bridge is offline, visitors get `502 Bridge Offline` immediately instead of hanging.
- Localhost mode buffers request and response bodies (`BRIDGE_MAX_BODY_BYTES`, default 10 MB per request). Streaming responses and WebSocket upgrades to the local target are not supported in this mode (`501`); use public URL mode for WebSocket-heavy apps.
- Bridge endpoints are `GET /api/temp-preview/{id}/bridge/poll` (long-poll, `X-Bridge-Token` header or `token` query) and `POST /api/temp-preview/{id}/bridge/result`. Wrong tokens get `401`, expired previews get `410`.
- Tunables: `BRIDGE_OFFLINE_AFTER_MS` (default 15000), `BRIDGE_POLL_TIMEOUT_MS` (default 25000), `BRIDGE_REQUEST_TIMEOUT_MS` (default 30000).

### Test it locally

```bash
npm run smoke:localhost
```

This starts a dummy local target, creates a localhost preview through the API, starts the Node bridge against it, verifies a visitor request is proxied through the bridge to the local target, checks wrong-token `401`, bridge-offline `502`, and expiry cleanup. The Python bridge (`bridge/bridge.py`) implements the identical protocol.

