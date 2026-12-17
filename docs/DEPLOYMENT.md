# Deployment Guide

This project is a single Node.js process with no runtime dependencies. It speaks plain HTTP; TLS is terminated in front of it. Pick the option that matches how much control you want.

## Local development

```bash
git clone https://github.com/fahadmia02317/mmtunel.git
cd mmtunel
cp .env.example .env
# edit .env: set API_KEYS and BASE_DOMAIN
npm start
```

`npm run dev` runs the same server with `--watch`. No install step is needed — the code uses only the Node.js standard library (Node 18.17+).

For local testing only, `ALLOW_PRIVATE_TARGETS=true` lets you target `127.0.0.1`. Never use it in production.

## Docker

The included `Dockerfile` uses `node:20-alpine`, copies only `src/`, `public/`, `bridge/`, and `scripts/`, runs as the non-root `node` user, exposes port 8080, and has a `/health` healthcheck.

```bash
docker build -t meldrix-tunnel .
docker run --env-file .env -p 8080:8080 meldrix-tunnel
```

With Docker Compose:

```yaml
services:
  tunnel:
    build: .
    env_file: .env
    ports:
      - "8080:8080"
    restart: unless-stopped
```

Verify:

```bash
curl http://127.0.0.1:8080/health
curl -I http://127.0.0.1:8080/status   # HTML dashboard
```

`.dockerignore` excludes `.env`, `.git`, CI files, logs, docs, demos, and downloaded bridge clients from the build context. Secrets are injected at runtime, never baked into the image.

## VPS deployment

1. Install Node.js 18.17+ (or Docker).
2. Clone the repo and create `.env` from `.env.example` with your own `API_KEYS`, `BASE_DOMAIN`, and limits.
3. Run the service directly (`npm start`) or in Docker. Use `systemd` or your process manager to keep it alive.
4. Put a TLS-terminating reverse proxy in front and point your wildcard DNS at it (below).
5. Set `TRUST_PROXY=true` if the proxy sets `X-Forwarded-Host` to the original preview hostname.

Example nginx site (TLS terminated by nginx/certbot):

```nginx
server {
    listen 80;
    server_name p.example.com *.p.example.com;
    # redirect to HTTPS in production, or let certbot handle it

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        # Bridge long-polls can last BRIDGE_POLL_TIMEOUT_MS (25s by default)
        proxy_read_timeout 40s;
    }
}
```

For WebSocket proxying in public URL mode, also forward the upgrade headers:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
# inside location /:
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $connection_upgrade;
```

The Node service itself never terminates TLS. If you expose it directly to the internet without a proxy, traffic is plain HTTP.

## Custom domain and wildcard DNS

Set `BASE_DOMAIN` to your own apex, for example `p.example.com`. Preview URLs become `https://pv-<random>.p.example.com`.

With Cloudflare DNS (or any provider), add:

| Type | Name | Content | Proxy |
|------|------|---------|-------|
| A / AAAA | `p` | your server public IP | DNS only, or proxied if origin handles forwarded hosts |
| A / AAAA | `*.p` | your server public IP | same as above |

If the service sits behind Cloudflare Tunnel or nginx, route `p.example.com` and `*.p.example.com` to `127.0.0.1:8080` on the origin and set `TRUST_PROXY=true`.

**TLS:** you need a certificate covering `*.p.example.com` (plus `p.example.com` for the API host). With Cloudflare, that means an Advanced Certificate Manager wildcard cert or a Tunnel hostname route. With nginx, use a wildcard cert from your CA. On Vercel, the edge terminates TLS for you — see [Vercel guide](VERCEL.md).

Verify DNS and host routing:

```bash
curl https://p.example.com/health
# base_domain must match your DNS zone
```

Then create a preview and open its `preview_url`. A `404` usually means the wildcard record or `BASE_DOMAIN` is wrong.

## CI/CD: GitHub Actions, GHCR and Bunny

The workflow at `.github/workflows/build.yml` runs on every push to `main`:

1. Logs in to GitHub Container Registry (`ghcr.io`) with `GITHUB_TOKEN`.
2. Builds the root `Dockerfile` and pushes `ghcr.io/<owner>/<repo>:<commit-sha>`.
3. Calls the BunnyWay container update action to roll the Magic Containers app to that exact commit tag.

Required repository settings (Settings → Secrets and variables → Actions):

| Kind | Name | Value |
|------|------|-------|
| Variable | `APP_ID` | Bunny.net Magic Containers application ID |
| Secret | `BUNNYNET_API_KEY` | Bunny.net API key |

Notes:

- The Bunny container name in the workflow is `app`; it must match the container name on the Magic Containers app and listen on port 8080.
- Images are tagged with the commit SHA, so rollbacks are redeploys of an older SHA tag.
- If the GHCR package is private, make sure Bunny can pull it.
- `.dockerignore` excludes `.env` and local logs; runtime secrets are injected by the host, not baked into the image.

## Security notes

What is implemented:

- **API-key authentication** via `Authorization: Bearer`, `X-API-Key`, or `X-Meldrix-API-Key`. Local key store (Mode A) or remote validation (Mode B, positives cached 60s).
- **SHA-256 key hashing** — keys are hashed (truncated to 32 hex characters) for internal identity; raw keys are never stored in preview records. Bridge tokens use a full SHA-256 hash and constant-time comparison.
- **SSRF protection** — only `http`/`https`, no embedded credentials, blocked hostnames (`localhost`, `metadata.google.internal`, `metadata`, `instance-data`) and suffixes (`.local`, `.internal`, `.intranet`, `.home`, `.corp`, `.localhost`), no targets pointing back at the preview domain.
- **Private IP blocking** — loopback, RFC1918, link-local, CGNAT, benchmarking, multicast/reserved IPv4 ranges; IPv6 loopback, unspecified, unique-local, and link-local; IPv4-mapped IPv6 is checked too.
- **DNS validation** — hostnames are resolved at creation and every resolved address is checked; the same check runs again before each proxied request and WebSocket upgrade.
- **Rate limits** — sliding 60-second creation window per key (`RATE_LIMIT_PER_MINUTE`), with `429` and `Retry-After`.
- **Concurrent limits** — per-key (`MAX_CONCURRENT_PER_KEY`) and global (`MAX_TOTAL_PREVIEWS`) caps.
- **Bridge token handling** — one-time, hashed at rest, constant-time check, `401` on mismatch.
- **TTL expiration** — previews are swept from memory and stop working at `expires_at`. Lifetime comes from `DEFAULT_TTL_SECONDS` (300), `MIN_TTL_SECONDS` (5), and `MAX_TTL_SECONDS` (3600); set `MAX_TTL_SECONDS=86400` for a 24-hour maximum, subject to your resources and provider policies. Out-of-range API values are rejected with `400`, never clamped.
- **Trusted proxy** — `TRUST_PROXY=true` makes host routing use `X-Forwarded-Host`; enable only behind a proxy you control.

Residual risk: DNS is checked at creation and again per request, but a hostile hostname can still rebind between check and connect (TOCTOU). If you need stronger guarantees, resolve once, connect to the validated IP, and pin TLS SNI/Host to the original hostname. That is a documented next step, not hidden behaviour.

`ALLOW_PRIVATE_TARGETS=true` and `ALLOW_UNAUTHENTICATED_DEV=true` disable protections and are for local development/tests only.

## Architecture and limitations

- **Public URL flow** — browser → wildcard host → tunnel server → reverse proxy → target URL. HTTP methods, bodies, and headers are forwarded; WebSocket upgrades are proxied as raw TCP upgrades.
- **Localhost flow** — browser → wildcard host → tunnel server → in-memory task queue → outbound bridge client → local app → result posted back. See the [Bridge Guide](BRIDGE.md).
- **In-memory state** — a `Map` holds previews, rate windows, and bridge queues. No database, no persistence. This is intentional for short-lived previews; the lifetime is configurable via `DEFAULT_TTL_SECONDS`, `MIN_TTL_SECONDS`, and `MAX_TTL_SECONDS`.
- **Restart behavior** — restarting the process drops all active previews. Clients get `404`/`410` and must create a new one.
- **Single-instance limitation** — multiple replicas do not share state. A preview created on replica A is invisible to replica B, and bridge long-polls are tied to one process. Scaling out requires a shared store (for example Redis) plus sticky routing by subdomain.
- **Hosting provider constraints** — CPU, memory, bandwidth, request duration, concurrent connections, and idle scale-down rules all apply. Check your provider's limits; nothing here guarantees free or unlimited hosting.
- **Vercel specifics** — the container runtime is in beta, instances are stateless and scale down when idle, and WebSocket/bridge support is not guaranteed. See [Vercel guide](VERCEL.md#limitations-and-when-to-use-a-vps).

## Runbook

| Symptom | Likely cause | Action |
|---------|--------------|--------|
| Preview `404` immediately | Wrong `BASE_DOMAIN`, wildcard DNS not pointing here, or mistyped subdomain | Check `/health` `base_domain` and DNS |
| Preview `410` | TTL elapsed | Create a new preview |
| Creation `429` | Rate limit, per-key cap, or global cap | Wait for `retry_after_seconds`, delete old previews, or raise limits |
| Creation `400` for a valid-looking URL | Target resolves to a private address or uses a blocked suffix | Use a public hostname |
| Creation `401` | Key not in `API_KEYS` or rejected by validation URL | Check `auth_mode` in startup logs |
| `502 Bridge Offline` | Bridge not running | Restart the bridge with the same id and token |
| `504 Bridge Timeout` | Local app did not respond | Check the app and `BRIDGE_REQUEST_TIMEOUT_MS` |
