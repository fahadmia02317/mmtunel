# Meldrix Tunnel

**Your own temporary preview tunnel. Deploy once, preview anytime.**

Meldrix Tunnel is an open-source, self-hosted temporary preview tunnel. It gives you a short-lived public URL for a web app you can already reach, or for an app running on your own machine — with no account system, no dashboard, no subscription, and no mandatory client download. You deploy the service, you own the API keys, the domain, and the resource limits.

Licensed under the [MIT License](LICENSE). Commercial use, modification, distribution, private use, and self-hosting are all permitted.

## What it does

| Mode | What you provide | What you get |
|------|------------------|--------------|
| **Public URL reverse proxy** | A reachable `http(s)` URL (staging server, Vercel preview, Cloudflare Tunnel, etc.) | `https://pv-<random>.<your-domain>` that reverse-proxies to it, including WebSocket upgrades |
| **Localhost bridge** | A local port on your machine | The same kind of temporary URL, served through a lightweight outbound bridge client you run locally |

Both modes create an automatic temporary subdomain, expire automatically after a configurable lifetime (300 seconds by default), and are created with a single authenticated API request.

## Features

- **Public URL reverse proxy** — HTTP methods, bodies, headers, status codes, and WebSocket upgrades are forwarded.
- **Localhost bridge** — expose a local dev server without installing packages; Node.js and Python 3 clients use only their standard libraries.
- **Automatic temporary subdomains** — `pv-<random>` on your own wildcard domain.
- **Configurable TTL** — default 300s; self-hosters set their own minimum and maximum via environment variables, up to 24 hours with `MAX_TTL_SECONDS=86400`.
- **API-key authentication** — local key store or remote validation endpoint.
- **Docker deployment** — small Alpine-based image, non-root user, built-in healthcheck.
- **Automatic expiration and cleanup** — expired previews are deleted from memory and return `410 Gone`.
- **No mandatory dashboard, signup, or subscription** — one API call is enough.
- **You stay in control** — your deployment, your keys, your domain, your limits.

## Quick start (local)

Requires Node.js 18.17 or newer. There are no npm dependencies to install.

```bash
git clone https://github.com/fahadmia02317/mmtunel.git
cd mmtunel
cp .env.example .env
# Edit .env: set API_KEYS to a long random value and BASE_DOMAIN to your domain.
npm start
# meldrix-temp-preview listening on http://0.0.0.0:8080
```

Create a preview (public URL mode):

```bash
curl -X POST http://127.0.0.1:8080/api/temp-preview \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"target_url":"https://example.com","ttl_seconds":300}'
```

Check health:

```bash
curl http://127.0.0.1:8080/health
```

For real subdomains you need a wildcard DNS record and TLS termination in front of this plain-HTTP service. See [Deployment](docs/DEPLOYMENT.md).

## How the two modes differ

**Public URL mode** needs no client. The server reverse-proxies visitor requests to a target URL that is reachable from the server. Private and loopback targets are blocked by design, so this mode cannot reach your laptop directly.

**Localhost bridge mode** solves that: you create a preview with `mode: "localhost"` and a `local_port`, then run the returned one-line bridge command on your machine. The bridge makes outbound long-poll connections to the server, forwards each visitor request to your local app, and posts the response back. Public URL mode never requires installing a bridge client.

Full walkthrough: [Localhost Bridge Guide](docs/BRIDGE.md).

## API at a glance

All API routes require `Authorization: Bearer <API_KEY>` (or `X-API-Key`) except `/health`, the `/status` dashboard, the landing/docs pages, and bridge endpoints (which use their own one-time bridge token).

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/health` | Service status, active preview count, uptime (no auth) |
| `GET` | `/status` | HTML health dashboard that reads `/health` (no auth) |
| `POST` | `/api/temp-preview` | Create a public URL or localhost preview |
| `GET` | `/api/temp-previews` | List previews owned by your key |
| `GET` | `/api/temp-preview/<subdomain>` | Get one preview |
| `DELETE` | `/api/temp-preview/<subdomain>` | Delete a preview early |
| `GET` | `/api/temp-preview/<id>/bridge/poll` | Bridge long-poll for visitor tasks |
| `POST` | `/api/temp-preview/<id>/bridge/result` | Bridge posts a visitor response back |

Browser routes: `GET /` (landing page), `GET /docs` (API docs page), `GET /bridge.js`, `GET /bridge.py` (bridge client downloads).

Complete request/response examples in cURL, JavaScript, Python, and PowerShell: [API Documentation](docs/API.md).

## Configuration

Every variable below is read by `src/config.js`. All are optional; the defaults are production-safe. Copy [`.env.example`](.env.example) to `.env` and change only what you need. Never commit `.env`.

| Variable | Default | Purpose | Production recommendation | Required |
|----------|---------|---------|---------------------------|----------|
| `PORT` | `8080` | HTTP listen port | Set to `80` on Vercel containers; otherwise any port your host routes to | Optional |
| `HOST` | `0.0.0.0` | Bind address | Keep `0.0.0.0` in Docker/VPS | Optional |
| `BASE_DOMAIN` | `p.meldrixai.xyz` | Preview apex domain | Set to your own domain, e.g. `p.example.com` | Optional |
| `DEFAULT_TTL_SECONDS` | `300` | Lifetime used when a request omits `ttl_seconds` | Keep 300 for Meldrix compatibility | Optional |
| `MIN_TTL_SECONDS` | `5` | Shortest allowed requested TTL; below this returns `400` | Keep small; tests lower it locally | Optional |
| `MAX_TTL_SECONDS` | `3600` | Longest allowed requested TTL; above this returns `400` | 3600 default; use `86400` for 24h, subject to hosting limits | Optional |
| `API_KEYS` | empty | Comma-separated local key store (Mode A) | Set a long random key, or use Mode B | One auth mode required |
| `API_KEY_VALIDATE_URL` | empty | Remote key validation endpoint (Mode B, takes precedence) | Use if your backend owns key issuance | One auth mode required |
| `API_KEY_VALIDATE_TIMEOUT_MS` | `3000` | Timeout for Mode B calls | Keep default | Optional |
| `ALLOW_UNAUTHENTICATED_DEV` | `false` | Allow missing/invalid keys | **Never enable in production** | Optional |
| `RATE_LIMIT_PER_MINUTE` | `30` | Creations per key per 60s window | Tune to your traffic | Optional |
| `MAX_CONCURRENT_PER_KEY` | `5` | Active previews per key | Tune to your capacity | Optional |
| `MAX_TOTAL_PREVIEWS` | `1000` | Global active preview cap | Tune to your capacity | Optional |
| `ALLOW_PRIVATE_TARGETS` | `false` | Disable private/loopback target blocking | **Keep false in production** | Optional |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-Host` for host routing | Enable only behind a trusted proxy | Optional |
| `CLEANUP_INTERVAL_MS` | `5000` | Expired-preview sweep interval | Keep default | Optional |
| `BRIDGE_OFFLINE_AFTER_MS` | `5000` | Bridge online detection window | Keep default | Optional |
| `BRIDGE_POLL_TIMEOUT_MS` | `25000` | Long-poll wait before `204` | Keep below platform request limit | Optional |
| `BRIDGE_REQUEST_TIMEOUT_MS` | `30000` | Visitor wait for bridge result | Keep default | Optional |
| `BRIDGE_MAX_BODY_BYTES` | `10485760` | Max buffered bridged request body (10 MB) | Lower if you want tighter limits | Optional |



## Status dashboard

`GET /status` serves a self-contained, responsive HTML dashboard for this deployment. It polls `GET /health` every 10 seconds and shows overall state (Healthy / Degraded / Offline), service name, base domain, active previews, human-readable uptime, default/minimum/maximum TTL, and the last successful update time. It includes a manual Refresh button and a Copy JSON button for the raw health response.

`GET /health` remains a pure JSON endpoint — its response is unchanged. The dashboard is a separate page with no external assets or dependencies, so it works on any static host that can reach the API. See [API documentation](docs/API.md#health) for the JSON shape.

## Preview lifetime (TTL)

Lifetime is fully controlled by the three environment variables above. Nothing is hardcoded to 300 seconds in the request path, error pages, cleanup loop, or bridge lifecycle.

- Omit `ttl_seconds` and the preview lives for `DEFAULT_TTL_SECONDS` (300 by default).
- Supply `ttl_seconds` and it must be an integer between `MIN_TTL_SECONDS` (5) and `MAX_TTL_SECONDS` (3600). Out-of-range, zero, negative, fractional, or non-numeric values return `400` with a clear message. **No preview is created with a silently adjusted lifetime.**
- The same rules apply to public URL mode and localhost bridge mode. `expires_at`, the cleanup sweeper, expired-preview `410 Gone` responses, and bridge termination all use the effective TTL.
- `/health` reports `default_ttl_seconds`, `min_ttl_seconds`, and `max_ttl_seconds` so you can confirm the running configuration.
- Invalid environment values (non-integers, `MIN_TTL_SECONDS` greater than `MAX_TTL_SECONDS`, or a default outside the range) make the service fail at startup with an explicit error instead of guessing.

Example — 24-hour maximum for a self-hosted instance:

```bash
# .env
DEFAULT_TTL_SECONDS=3600
MIN_TTL_SECONDS=30
MAX_TTL_SECONDS=86400
```

```bash
curl -X POST https://p.example.com/api/temp-preview \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"target_url":"https://example.com","ttl_seconds":86400}'
```

Longer previews keep entries in memory and bridge connections open longer. Choose values your RAM, concurrent-preview caps, and hosting provider's request-duration and fair-use policies can support. On Vercel, idle instances scale down after five minutes, so long TTLs are not durable there — see the [Vercel guide](docs/VERCEL.md#limitations-and-when-to-use-a-vps).

## Deployment

- [Docker and VPS deployment](docs/DEPLOYMENT.md) — build/run commands, wildcard DNS, TLS termination, reverse proxy notes.
- [Vercel free/Hobby deployment](docs/VERCEL.md) — verified container-runtime steps, required `PORT=80`, wildcard domain setup, and honest limitations.

The existing GitHub Actions workflow builds the root `Dockerfile`, pushes a commit-tagged image to GHCR, and updates a Bunny.net Magic Containers app. It is left intact. See [CI/CD notes](docs/DEPLOYMENT.md#cicd-github-actions-ghcr-and-bunny).

## Security

- API keys are accepted via `Authorization: Bearer`, `X-API-Key`, or `X-Meldrix-API-Key`.
- Keys are hashed with SHA-256 (truncated to 32 hex characters) for internal identity; raw keys are never stored in preview records. Remote validation positives are cached for 60 seconds.
- Bridge tokens are 24 random bytes (48 hex characters), stored only as full SHA-256 hashes, and compared with a constant-time check. They are returned once at creation.
- `target_url` validation blocks non-HTTP(S) schemes, embedded credentials, blocked hostnames/suffixes, the preview domain itself, and private/reserved IP ranges (IPv4 and IPv6). DNS is resolved at creation and rechecked before each proxied request and WebSocket upgrade.
- Rate limiting (sliding 60s window), per-key concurrent cap, and global cap protect creation.
- `TRUST_PROXY` must only be enabled behind a trusted reverse proxy.
- **Residual risk:** DNS is checked at creation and again per request, but a hostile hostname can still rebind between check and connect (TOCTOU). See [Security notes](docs/DEPLOYMENT.md#security-notes).

## Architecture and limitations

- State is an in-memory `Map`. No database is required, but **restarts drop active previews** and **multiple replicas do not share state**. A preview created on replica A is not visible on replica B; scaling out requires a shared store plus sticky routing by subdomain.
- The Node service speaks plain HTTP. Put Cloudflare, nginx, or a platform edge in front for TLS.
- Public URL mode supports WebSocket upgrades. Localhost bridge mode buffers bodies and does **not** support WebSockets or streaming (`501`).
- On Vercel, the container runtime is in beta, instances scale down when idle, and state is not durable — see [Vercel limitations](docs/VERCEL.md#limitations-and-when-to-use-a-vps).

## Project structure

```
src/config.js       environment loading and defaults
src/validate.js     target_url validation and SSRF checks
src/store.js        in-memory preview store, slug generation, expiry sweep
src/auth.js         API-key extraction, local/remote validation, rate limiting
src/proxy.js        HTTP reverse proxy, WebSocket upgrade proxy, bridge proxying
src/bridge.js       bridge task queue, token checks, online detection
src/server.js       HTTP server, API routes, wildcard host routing, cleanup timer
bridge/bridge.js    Node.js localhost bridge client (standard library only)
bridge/bridge.py    Python 3 localhost bridge client (standard library only)
public/             landing page and docs page (self-contained static files)
demo-localhost/     tiny demo app for trying bridge mode
scripts/            public-mode and localhost-mode smoke tests
docs/               deployment, API, bridge, and Vercel guides
Dockerfile          Alpine image, non-root user, healthcheck
```

## Development and tests

```bash
npm start              # run the service
npm run dev            # run with --watch
npm run smoke          # public-mode end-to-end smoke test
npm run smoke:localhost # localhost-bridge end-to-end smoke test
npm test               # alias for the public-mode smoke test
```

Both smoke tests start their own server and target on loopback, so they set `ALLOW_PRIVATE_TARGETS=true` internally. That flag is for tests only.

## Contributing

Bug reports, feature requests, and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR, and use the GitHub issue tracker for bugs and suggestions. Keep changes small, run both smoke tests, and do not add mandatory accounts, dashboards, or subscriptions.

## License

[MIT](LICENSE) — Copyright (c) 2026 Meldrix.
