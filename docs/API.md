# API Documentation

Base URL in examples: `https://p.example.com` (replace with your own `BASE_DOMAIN`).

All management endpoints require an API key. Bridge endpoints use a separate one-time bridge token instead. Responses are JSON with `Cache-Control: no-store`.

## Authentication

Send one of:

```http
Authorization: Bearer YOUR_API_KEY
X-API-Key: YOUR_API_KEY
X-Meldrix-API-Key: YOUR_API_KEY
```

The server supports two modes:

- **Mode A** — `API_KEYS` contains a comma-separated local key store; keys are compared exactly.
- **Mode B** — `API_KEY_VALIDATE_URL` is set; the server calls that URL with `GET` and both `Authorization: Bearer <key>` and `X-API-Key: <key>`. Any 2xx is valid; `{"valid":false}` or `{"ok":false}` is rejected. Positive results are cached for 60 seconds. Mode B takes precedence over Mode A.

Missing or invalid keys return `401`. If neither auth mode is configured (and dev-anon is off), a request that includes a key returns `500` (server misconfigured), while a request with no key returns `401`.

## Conventions

- **TTL** — `ttl_seconds` is optional. When omitted, the preview lives for `DEFAULT_TTL_SECONDS` (300 by default). When supplied, a positive integer must be within `[MIN_TTL_SECONDS, MAX_TTL_SECONDS]` (default 5–3600); out-of-range values are rejected with `400` and never silently clamped. `ttl_seconds: 0` creates an unlimited preview **only when** `MAX_TTL_SECONDS=0`; unlimited previews return `expires_at: null` and never expire automatically. Both modes use the same rules.
- **Configuring lifetime** — set `DEFAULT_TTL_SECONDS`, `MIN_TTL_SECONDS`, and `MAX_TTL_SECONDS` in `.env`. There is no hardcoded maximum; any positive value is allowed, and `MAX_TTL_SECONDS=0` enables unlimited mode. Unlimited means no automatic expiry, not guaranteed uptime. `/health` reports the effective values plus `unlimited_ttl_enabled`.
- **Subdomains** — generated as `pv-<8 chars>` from an unambiguous alphabet.
- **Errors** — JSON like `{"error":"..."}`. Rate-limit errors also include `retry_after_seconds` and a `Retry-After` header.
- **Ownership** — list/get/delete only expose previews created by the same key. Another key's preview looks like `404`.
- **Expiry** — expired previews return `410` on API routes and `410 Gone` on the preview URL (HTML for browsers, JSON for API clients). Unlimited previews have `expires_at: null` and do not expire automatically. Preview records are persisted and restored after restart.

Status codes used by the API: `200`, `201`, `204`, `400`, `401`, `404`, `410`, `413`, `429`, `500`. Preview traffic can additionally return `403`, `502`, `504`, and `501` (localhost WebSockets).

---

## 1. Create a public URL preview

`POST /api/temp-preview`

Body:

```json
{ "target_url": "https://example.com", "ttl_seconds": 300 }
```

`target_url` may also be sent as `targetUrl` or `url`; `ttl_seconds` as `ttlSeconds`. The target must be a public `http`/`https` URL without credentials, must not point back at the preview domain, and must not resolve to a private or reserved address.

Success `201`:

```json
{
  "preview_url": "https://pv-65gz4d93.p.example.com",
  "subdomain": "pv-65gz4d93",
  "target_url": "https://example.com/",
  "mode": "public",
  "expires_at": "2026-12-17T20:43:29.635Z",
  "ttl_seconds": 300,
  "created_at": "2026-12-17T20:38:29.635Z"
}
```

### cURL

```bash
curl -X POST https://p.example.com/api/temp-preview \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"target_url":"https://example.com","ttl_seconds":300}'
```

### JavaScript (Node.js 18+ / browser)

```js
const res = await fetch('https://p.example.com/api/temp-preview', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer YOUR_API_KEY',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({ target_url: 'https://example.com', ttl_seconds: 300 })
});
if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
const preview = await res.json();
console.log(preview.preview_url, preview.expires_at);
```

### Python 3 (standard library)

```python
import json
import urllib.request

payload = json.dumps({"target_url": "https://example.com", "ttl_seconds": 300}).encode()
req = urllib.request.Request(
    "https://p.example.com/api/temp-preview",
    data=payload,
    headers={"Authorization": "Bearer YOUR_API_KEY", "Content-Type": "application/json"},
    method="POST",
)
with urllib.request.urlopen(req) as res:
    preview = json.load(res)
print(preview["preview_url"], preview["expires_at"])
```

### PowerShell

```powershell
$headers = @{
  "Authorization" = "Bearer YOUR_API_KEY"
  "Content-Type"  = "application/json"
}
$body = '{"target_url":"https://example.com","ttl_seconds":300}'
$preview = Invoke-RestMethod -Method Post `
  -Uri "https://p.example.com/api/temp-preview" -Headers $headers -Body $body
Write-Output $preview.preview_url
```

---

## 2. Create a localhost bridge preview

`POST /api/temp-preview`

Body:

```json
{ "mode": "localhost", "local_port": 3000, "ttl_seconds": 300 }
```

Optional `local_host` (or `localHost`) accepts only `127.0.0.1`, `localhost`, or `::1`; default is `127.0.0.1`. `local_port` must be 1–65535. Supplying `local_port`/`localPort` without `mode` also selects localhost mode.

Success `201` adds bridge fields:

```json
{
  "preview_url": "https://pv-b3qmc659.p.example.com",
  "subdomain": "pv-b3qmc659",
  "target_url": "http://127.0.0.1:3000",
  "mode": "localhost",
  "expires_at": "2026-12-17T20:43:29.635Z",
  "ttl_seconds": 300,
  "created_at": "2026-12-17T20:38:29.635Z",
  "local_port": 3000,
  "bridge_online": false,
  "bridge_token": "YOUR_BRIDGE_TOKEN",
  "bridge_command": "curl -fsSL https://p.example.com/bridge.js -o bridge.js && node bridge.js --server https://p.example.com --id pv-b3qmc659 --token YOUR_BRIDGE_TOKEN --port 3000",
  "bridge_command_python": "curl -fsSL https://p.example.com/bridge.py -o bridge.py && python3 bridge.py --server https://p.example.com --id pv-b3qmc659 --token YOUR_BRIDGE_TOKEN --port 3000"
}
```

### Unlimited preview (when `MAX_TTL_SECONDS=0`)

```bash
curl -X POST https://p.example.com/api/temp-preview \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"target_url":"https://example.com","ttl_seconds":0}'
```

Success `201` with `"ttl_seconds": 0` and `"expires_at": null`. No automatic expiry is scheduled.

The bridge token is shown **only in this response**. Store it as a secret; it is saved server-side only as a SHA-256 hash. See the [Localhost Bridge Guide](BRIDGE.md).

### cURL

```bash
curl -X POST https://p.example.com/api/temp-preview \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"mode":"localhost","local_port":3000,"ttl_seconds":300}'
```

### JavaScript

```js
const res = await fetch('https://p.example.com/api/temp-preview', {
  method: 'POST',
  headers: { Authorization: 'Bearer YOUR_API_KEY', 'Content-Type': 'application/json' },
  body: JSON.stringify({ mode: 'localhost', local_port: 3000, ttl_seconds: 300 })
});
const preview = await res.json();
console.log(preview.bridge_command); // run this on the machine with your dev server
```

### Python 3

```python
import json, urllib.request
payload = json.dumps({"mode": "localhost", "local_port": 3000, "ttl_seconds": 300}).encode()
req = urllib.request.Request(
    "https://p.example.com/api/temp-preview", data=payload,
    headers={"Authorization": "Bearer YOUR_API_KEY", "Content-Type": "application/json"},
    method="POST")
with urllib.request.urlopen(req) as res:
    preview = json.load(res)
print(preview["bridge_command"])
```

### PowerShell

```powershell
$headers = @{ "Authorization" = "Bearer YOUR_API_KEY"; "Content-Type" = "application/json" }
$body = '{"mode":"localhost","local_port":3000,"ttl_seconds":300}'
$preview = Invoke-RestMethod -Method Post `
  -Uri "https://p.example.com/api/temp-preview" -Headers $headers -Body $body
Write-Output $preview.bridge_command
```

---

## 3. List your previews

`GET /api/temp-previews`

Success `200`:

```json
{
  "previews": [
    {
      "preview_url": "https://pv-65gz4d93.p.example.com",
      "subdomain": "pv-65gz4d93",
      "target_url": "https://example.com/",
      "mode": "public",
      "expires_at": "2026-12-17T20:43:29.635Z",
      "ttl_seconds": 300,
      "created_at": "2026-12-17T20:38:29.635Z"
    }
  ],
  "count": 1
}
```

### cURL

```bash
curl -H "Authorization: Bearer YOUR_API_KEY" \
  https://p.example.com/api/temp-previews
```

### JavaScript

```js
const res = await fetch('https://p.example.com/api/temp-previews', {
  headers: { Authorization: 'Bearer YOUR_API_KEY' }
});
const { previews, count } = await res.json();
```

### Python 3

```python
import json, urllib.request
req = urllib.request.Request(
    "https://p.example.com/api/temp-previews",
    headers={"Authorization": "Bearer YOUR_API_KEY"})
with urllib.request.urlopen(req) as res:
    data = json.load(res)
print(data["count"], data["previews"])
```

### PowerShell

```powershell
$headers = @{ "Authorization" = "Bearer YOUR_API_KEY" }
$data = Invoke-RestMethod -Uri "https://p.example.com/api/temp-previews" -Headers $headers
Write-Output $data.count
```

---

## 4. Get one preview

`GET /api/temp-preview/<subdomain>`

Returns the same object shape as a create response. `404` if missing or owned by another key; `410` if expired.

### cURL

```bash
curl -H "Authorization: Bearer YOUR_API_KEY" \
  https://p.example.com/api/temp-preview/pv-65gz4d93
```

### JavaScript

```js
const res = await fetch('https://p.example.com/api/temp-preview/pv-65gz4d93', {
  headers: { Authorization: 'Bearer YOUR_API_KEY' }
});
const preview = await res.json();
```

### Python 3

```python
import json, urllib.request
req = urllib.request.Request(
    "https://p.example.com/api/temp-preview/pv-65gz4d93",
    headers={"Authorization": "Bearer YOUR_API_KEY"})
with urllib.request.urlopen(req) as res:
    print(json.load(res))
```

### PowerShell

```powershell
$headers = @{ "Authorization" = "Bearer YOUR_API_KEY" }
Invoke-RestMethod -Uri "https://p.example.com/api/temp-preview/pv-65gz4d93" -Headers $headers
```

---

## 5. Delete a preview

`DELETE /api/temp-preview/<subdomain>`

Frees the slot immediately and fails any pending bridge requests. Success `200`:

```json
{ "deleted": true, "subdomain": "pv-65gz4d93" }
```

### cURL

```bash
curl -X DELETE -H "Authorization: Bearer YOUR_API_KEY" \
  https://p.example.com/api/temp-preview/pv-65gz4d93
```

### JavaScript

```js
const res = await fetch('https://p.example.com/api/temp-preview/pv-65gz4d93', {
  method: 'DELETE',
  headers: { Authorization: 'Bearer YOUR_API_KEY' }
});
console.log(await res.json());
```

### Python 3

```python
import json, urllib.request
req = urllib.request.Request(
    "https://p.example.com/api/temp-preview/pv-65gz4d93",
    headers={"Authorization": "Bearer YOUR_API_KEY"}, method="DELETE")
with urllib.request.urlopen(req) as res:
    print(json.load(res))
```

### PowerShell

```powershell
$headers = @{ "Authorization" = "Bearer YOUR_API_KEY" }
Invoke-RestMethod -Method Delete `
  -Uri "https://p.example.com/api/temp-preview/pv-65gz4d93" -Headers $headers
```

---

## 6. Health

`GET /health` — no authentication required. Always returns JSON with `Content-Type: application/json`. This endpoint is unchanged and is intended for load balancers, uptime monitors, and scripts.

`GET /status` — no authentication required. Returns a self-contained HTML dashboard (`Content-Type: text/html`) that polls `/health` every 10 seconds. It displays overall state (Healthy / Degraded / Offline), service name, base domain, active previews, human-readable uptime, default/minimum/maximum TTL, and the last successful update time, with manual Refresh and Copy JSON controls. All displayed values come from the live `/health` response; nothing is hardcoded in the page. A missing or malformed health response is shown as Degraded, and an unreachable endpoint as Offline.


```json
{
  "status": "ok",
  "service": "meldrix-temp-preview",
  "base_domain": "p.example.com",
  "active_previews": 3,
  "default_ttl_seconds": 300,
  "min_ttl_seconds": 5,
  "max_ttl_seconds": 3600,
  "unlimited_ttl_enabled": false,
  "storage_backend": "sqlite",
  "uptime_seconds": 128,
  "timestamp": "2026-12-17T20:40:29.635Z"
}
```

### cURL

```bash
curl https://p.example.com/health
```

### JavaScript

```js
const health = await (await fetch('https://p.example.com/health')).json();
console.log(health.status, health.active_previews);
```

### Python 3

```python
import json, urllib.request
with urllib.request.urlopen("https://p.example.com/health") as res:
    print(json.load(res))
```

### PowerShell

```powershell
Invoke-RestMethod -Uri "https://p.example.com/health"
```

---

## 7. Bridge polling and result endpoints

These endpoints are used by the bridge clients, not by preview visitors. They authenticate with the one-time bridge token from the localhost create response, sent as `X-Bridge-Token: <token>` or `?token=<token>`. They only work for `mode: "localhost"` previews.

### `GET /api/temp-preview/<id>/bridge/poll`

Long-polls for the next visitor task, up to `BRIDGE_POLL_TIMEOUT_MS` (default 25s).

- `200` with `{"task":{"reqId":"...","method":"GET","path":"/hello?x=1","headers":{...},"bodyBase64":""}}`
- `204` when no task arrived before the timeout — poll again
- `401` wrong token, `404` missing preview, `410` expired, `400` not a localhost preview

```bash
curl -H "X-Bridge-Token: YOUR_BRIDGE_TOKEN" \
  "https://p.example.com/api/temp-preview/pv-b3qmc659/bridge/poll"
```

### `POST /api/temp-preview/<id>/bridge/result`

Posts the local app's response back. Body limit is 15 MB.

```json
{
  "reqId": "<reqId from the task>",
  "status": 200,
  "headers": { "content-type": "text/plain" },
  "bodyBase64": "aGVsbG8="
}
```

Success `200`: `{"ok":true}`. `ok:false` means no visitor is waiting for that `reqId` (for example it already timed out).

```bash
curl -X POST https://p.example.com/api/temp-preview/pv-b3qmc659/bridge/result \
  -H "X-Bridge-Token: YOUR_BRIDGE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"reqId":"REQ_ID","status":200,"headers":{"content-type":"text/plain"},"bodyBase64":"aGVsbG8="}'
```

The bundled clients implement this protocol for you: `bridge/bridge.js` and `bridge/bridge.py` in the repository root.

---

## Common errors

| Status | Meaning | Typical fix |
|--------|---------|-------------|
| `400` | Invalid JSON, missing `target_url`, bad `local_port`, `ttl_seconds` outside `[MIN_TTL_SECONDS, MAX_TTL_SECONDS]`, `ttl_seconds:0` when unlimited mode is off, blocked or unresolvable target | Check the request body; use a public HTTP(S) target and a valid TTL |
| `401` | Missing/invalid API key or bridge token | Send the exact key/token; check `auth_mode` in startup logs |
| `404` | Preview missing or owned by another key | Create a new preview or use the right key |
| `410` | Preview expired | Create a new preview |
| `413` | Body too large (API body > 64 KB, bridge result > 15 MB, or bridged request > `BRIDGE_MAX_BODY_BYTES`) | Reduce the payload or raise the relevant limit |
| `429` | Rate limit, per-key cap, or global cap | Wait for `retry_after_seconds`, delete old previews, or raise limits |
| `500` | Server misconfigured (no auth mode) | Set `API_KEYS` or `API_KEY_VALIDATE_URL` |
| `502` | Bridge offline or target unreachable | Start the bridge / check the target |
| `504` | Bridge did not respond in time | Check the local app and `BRIDGE_REQUEST_TIMEOUT_MS` |
| `501` | WebSocket upgrade attempted in localhost mode | Use public URL mode for WebSockets |
