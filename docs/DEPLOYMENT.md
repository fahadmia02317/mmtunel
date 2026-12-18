# Deployment Guide

This project is a single Node.js process with two runtime dependencies (`better-sqlite3` and `pg`). It speaks plain HTTP; TLS is terminated in front of it. Preview records are persisted in SQLite or PostgreSQL. Pick the option that matches how much control you want.

## Local development

```bash
git clone https://github.com/fahadmia02317/mmtunel.git
cd mmtunel
cp .env.example .env
# edit .env: set API_KEYS and BASE_DOMAIN
npm start
```

Run `npm install` once before the first start. `npm run dev` runs the same server with `--watch`. Node.js 18.17+ is required.

For local testing only, `ALLOW_PRIVATE_TARGETS=true` lets you target `127.0.0.1`. Never use it in production.

## Docker

The included `Dockerfile` uses a two-stage build on `node:20-bookworm-slim`. The builder stage installs `python3`, `make` and `g++` so `better-sqlite3` can compile from source when no prebuilt binary is available, then runs `npm ci --omit=dev`. The runtime stage copies only `node_modules` and the app files, runs as the non-root `node` user, exposes port 8080, declares `/app/data` as a volume, and has a `/health` healthcheck. Build tools are not present in the final image.

```bash
docker build -t meldrix-tunnel .
docker run --env-file .env -p 8080:8080 -v tunnel-data:/app/data meldrix-tunnel
```

With Docker Compose:

```yaml
services:
  tunnel:
    build: .
    env_file: .env
    ports:
      - "8080:8080"
    volumes:
      - tunnel-data:/app/data
    restart: unless-stopped

volumes:
  tunnel-data:
```

Verify:

```bash
curl http://127.0.0.1:8080/health
curl -I http://127.0.0.1:8080/status   # HTML dashboard
```

`.dockerignore` excludes `.env`, `.git`, CI files, logs, docs, demos, and downloaded bridge clients from the build context. Secrets are injected at runtime, never baked into the image.

## VPS deployment

1. Install Node.js 18.17+ (or Docker).
2. Clone the repo, run `npm install`, and create `.env` from `.env.example` with your own `API_KEYS`, `BASE_DOMAIN`, and limits.
3. Run the service directly (`npm start`) or in Docker. Use `systemd` or your process manager to keep it alive. Keep the `data/` directory on persistent disk.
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

## Storage backends and replica requirements

| Backend | Config | Replicas | Notes |
|---------|--------|----------|-------|
| SQLite | `STORAGE_BACKEND=sqlite` (default), `SQLITE_PATH=./data/previews.sqlite` | **Single instance only** | File-backed. Mount `data/` as a persistent volume in Docker. Do not share the file across processes. Not supported in restricted sandboxes such as Vercel containers (native SIGSEGV). |
| PostgreSQL | `STORAGE_BACKEND=postgres`, `DATABASE_URL=...` | Multiple replicas supported | Shared preview state. Still use sticky routing by subdomain for localhost bridge sessions. |

Schema migration is idempotent (`CREATE TABLE IF NOT EXISTS` plus a `schema_meta` version row) and runs at startup. Expired records are retained for `EXPIRED_RETENTION_MS` (default 24h) before deletion.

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
- **DNS validation** — hostnames are resolved at creation and every resolved address is checked; the same check runs again before each proxied request and WebSocket upgrade. Outbound connections are pinned to the validated IP with the original Host/SNI preserved, which closes the common DNS-rebinding TOCTOU path. Redirect destinations are validated and unsafe redirects return `403`.
- **Rate limits** — sliding 60-second creation window per key (`RATE_LIMIT_PER_MINUTE`), with `429` and `Retry-After`.
- **Concurrent limits** — per-key (`MAX_CONCURRENT_PER_KEY`) and global (`MAX_TOTAL_PREVIEWS`) caps.
- **Bridge token handling** — one-time, hashed at rest, constant-time check, `401` on mismatch.
- **TTL expiration** — previews are swept from persistent storage and stop working at `expires_at`. Lifetime comes from `DEFAULT_TTL_SECONDS` (300), `MIN_TTL_SECONDS` (5), and `MAX_TTL_SECONDS` (3600). `MAX_TTL_SECONDS=0` enables unlimited previews with no automatic expiry. Out-of-range API values are rejected with `400`, never clamped.
- **Trusted proxy** — `TRUST_PROXY=true` makes host routing use `X-Forwarded-Host`; enable only behind a proxy you control.

Residual risk: connections are pinned to a validated IP, which greatly reduces rebinding risk, but a hostile upstream or fast-flux DNS can still evade validation. Unlimited previews have no automatic expiry, so a forgotten preview remains reachable until deleted. Availability depends on your host, network, DNS and TLS.

`ALLOW_PRIVATE_TARGETS=true` and `ALLOW_UNAUTHENTICATED_DEV=true` disable protections and are for local development/tests only.

## Architecture and limitations

- **Public URL flow** — browser → wildcard host → tunnel server → reverse proxy → target URL. HTTP methods, bodies, and headers are forwarded; WebSocket upgrades are proxied as raw TCP upgrades.
- **Localhost flow** — browser → wildcard host → tunnel server → in-memory task queue → outbound bridge client → local app → result posted back. See the [Bridge Guide](BRIDGE.md).
- **Persistent state** — preview records live in SQLite (default) or PostgreSQL. Rate windows, validation caches and bridge queues remain process-local.
- **Restart behavior** — active previews are restored after restart; already-expired records are restored as expired (`410 Gone`), not active.
- **SQLite (single instance)** — the default backend is a local file. Do not run multiple processes against one SQLite file. Use it for a personal PC or a single VPS.
- **PostgreSQL (multi-instance)** — set `STORAGE_BACKEND=postgres` and `DATABASE_URL` so all replicas share preview records. Creation, deletion, expiry and ownership checks are consistent across replicas. Bridge long-polls and rate limits are still process-local, so use sticky routing by subdomain for bridge mode.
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
