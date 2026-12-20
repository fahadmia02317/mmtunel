# Localhost Bridge Guide

Expose an app running on your own machine for a few minutes, without installing packages, opening inbound ports, or changing your router.

## Why a public server cannot reach your localhost

Public URL mode proxies visitor requests from the tunnel server to a `target_url`. Your laptop sits behind NAT and a firewall, has no public address, and the tunnel's SSRF rules deliberately block private and loopback targets. So the server cannot dial `127.0.0.1:3000` on your machine — that address means *the server itself*, not your computer.

## How the outbound bridge solves it

Instead of the server dialing in, **your machine dials out**:

```
Visitor browser
   |
   |  https://pv-xxxx.p.example.com/path
   v
Tunnel server  <---- long-poll for tasks ----  Bridge client (your machine)
   |                                              |
   |  queued task (method, path, headers, body)    |
   ---------------------------------------------->|
   |                                              |  forwards to 127.0.0.1:3000
   |  <-------- result (status, headers, body) ----|
   v
Visitor browser receives the response
```

The bridge client makes outbound HTTPS requests to the tunnel, waits for visitor tasks, forwards them to your local app, and posts responses back. No inbound connection to your machine is needed. Both clients use only their language's standard library — no `npm install` or `pip install`.

## Step-by-step

### 1. Start your local app

Any local HTTP server works. The repo includes a demo:

```bash
node demo-localhost/server.js
# demo localhost app listening on http://127.0.0.1:3000
```

Verify it locally first:

```bash
curl http://localhost:3000/health
curl http://localhost:3000/api/info
```

### 2. Create a localhost preview

```bash
curl -X POST https://p.example.com/api/temp-preview \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"mode":"localhost","local_port":3000,"ttl_seconds":300}'
```

The `201` response contains `preview_url`, `subdomain`, `expires_at`, `local_port`, a one-time `bridge_token`, and ready-made `bridge_command` / `bridge_command_python` strings with your id and token filled in. Save the response.

`local_host` is optional and accepts only `127.0.0.1`, `localhost`, or `::1` (default `127.0.0.1`). `local_port` must be 1–65535.

### 3. Run the bridge client

Download the client first, review it, then run it. The Node.js client:

```bash
curl -fsSL https://p.example.com/bridge.js -o bridge.js
node bridge.js --server https://p.example.com --id pv-xxxxxxxx --token YOUR_BRIDGE_TOKEN --port 3000
```

Or the Python 3 client (identical protocol):

```bash
curl -fsSL https://p.example.com/bridge.py -o bridge.py
python3 bridge.py --server https://p.example.com --id pv-xxxxxxxx --token YOUR_BRIDGE_TOKEN --port 3000
```

Both clients accept `--host` to override the loopback address (default `127.0.0.1`). Expected output:

```
Meldrix localhost bridge connected
  preview id : pv-xxxxxxxx
  forwarding : http://127.0.0.1:3000  ->  preview subdomain (expires with the preview)
  server     : https://p.example.com
Keep this running while the preview is live. Ctrl+C to stop.
```

Keep the terminal open while the preview is live. Each client runs four worker threads so several visitors can be served concurrently.

### 4. Open the preview URL

Open `preview_url` from any browser or device. With the demo app, the landing page reads "Hello from localhost:3000" and `GET /api/info` on the preview URL returns `"servedFrom": "localhost:3000"` with `"viaBridge": true`, proving the response came from your machine.

## Bridge token security

- The token is 24 random bytes (48 hex characters), generated per preview.
- The server stores only its full SHA-256 hash; the raw token is returned once in the create response and never again.
- Bridge endpoints compare tokens with a constant-time check. Wrong tokens get `401`.
- Treat the token like a password: anyone holding it can claim the bridge slot for that preview. Do not commit it, paste it in public channels, or reuse it.
- The bridge only dials loopback addresses on your own machine, on the port you configured. The tunnel never dials into your private network.

## Stopping a bridge

- **Ctrl+C** in the bridge terminal stops it early. Visitors then get `502 Bridge Offline` immediately instead of hanging.
- **Delete the preview** via `DELETE /api/temp-preview/<subdomain>`; pending bridge requests are failed and the bridge exits on its next poll.
- **Automatic expiration** — at `expires_at` the preview, token, and bridge connection all end. The bridge notices on its next poll and exits by itself. After expiry the preview URL returns `410 Gone`. Every preview gets a fresh subdomain and token. The lifetime is the same configurable TTL used by public mode: `DEFAULT_TTL_SECONDS` (300 by default) when omitted, a positive value within `MIN_TTL_SECONDS`–`MAX_TTL_SECONDS`, or `ttl_seconds: 0` with `MAX_TTL_SECONDS=0` for an unlimited preview (`expires_at: null`, no automatic expiry). Unlimited means no automatic expiry, not guaranteed uptime.

## Limits and unsupported features

- Request and response bodies are buffered. A visitor request body larger than `BRIDGE_MAX_BODY_BYTES` (default 10 MB) returns `413`; the bridge result endpoint accepts up to 15 MB.
- **Streaming responses are not supported** — the whole body is collected before being returned.
- **WebSocket upgrades are not supported** in localhost mode. A visitor upgrade attempt returns `501 Not Implemented`. Use public URL mode for WebSocket-heavy apps.
- One bridge process per preview URL. Each preview needs its own API call and its own token.
- Bridge online detection uses `BRIDGE_OFFLINE_AFTER_MS` (default 5000). Long-poll waits up to `BRIDGE_POLL_TIMEOUT_MS` (default 25000); visitor requests wait up to `BRIDGE_REQUEST_TIMEOUT_MS` (default 30000). On platforms with short request-duration limits, lower the poll timeout accordingly.
- On multi-instance or scale-to-zero hosting (for example Vercel containers), bridge mode is best-effort: long-polls and in-memory task queues are tied to one process even when PostgreSQL shares preview records. A VPS or a single long-running Docker container is the reliable choice.

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| `502 Bridge Offline` | Bridge is not running or was marked offline | Start the bridge again with the same id and token |
| Bridge cannot reach the local app | App is not listening on that port | Check `curl http://localhost:3000/health`, then fix `local_port` |
| `401` invalid bridge token | Token does not match this preview | Use the exact token from the create response |
| `410 Gone` | TTL elapsed | Create a new preview and run its new bridge command |
| Page loads but API calls fail | App hardcodes localhost URLs | Use relative URLs or set the app's public base URL to the preview URL |
| `501 Not Implemented` | WebSocket upgrade in localhost mode | Use public URL mode |

## Test it locally

```bash
npm run smoke:localhost
```

This starts a dummy local target, creates a localhost preview through the API, starts the Node bridge, verifies a visitor request is proxied through it, checks wrong-token `401`, bridge-offline `502`, and expiry cleanup. The Python client implements the same protocol.

## Streaming responses (SSE, local AI models)

Bridge responses stream chunk by chunk when the visitor request asks for
Server-Sent Events (`Accept: text/event-stream`) or is a JSON API call with
`"stream": true` — the shape LM Studio, Ollama, vLLM and other
OpenAI-compatible local servers use. The bridge client opens one long-lived
NDJSON uplink (`POST /api/temp-preview/:id/bridge/stream`, same bridge-token
auth) and forwards the local app's headers and every chunk as they arrive, so
the first token reaches the visitor immediately instead of after the whole
reply.

Streams have no total-duration cap: `BRIDGE_STREAM_IDLE_TIMEOUT_MS`
(default 120000) is an idle timeout reset on every chunk. Total streamed
bytes stay capped at `BRIDGE_MAX_BODY_BYTES`. Note that a hosting platform
can still impose its own ceiling — for example a serverless function
duration limit — and bridge state is process-local, so a single instance
(VPS/Docker) is the reliable setup for long streams.

Everything else keeps the original buffered request/result path, and old
bridge clients still work: if a client ignores the streaming flag and posts
one buffered result, the server delivers that. To get streaming, re-download
`bridge.js` (or `bridge.py`) from the tunnel server.

Verify locally with `npm run test:streaming`.
