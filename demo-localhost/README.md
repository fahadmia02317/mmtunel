# Demo Localhost App

A tiny standalone landing page plus API, served on port 3000 with only the Node.js standard library. It exists to prove the Meldrix localhost bridge: run this app, create a localhost-mode preview through the API, run the bridge, and open the preview URL from anywhere.

## Step 1: Run the local app

```bash
node demo-localhost/server.js
# demo localhost app listening on http://127.0.0.1:3000
```

Check it in your own browser at `http://localhost:3000`, or with curl:

```bash
curl http://localhost:3000/health
curl http://localhost:3000/api/info
```

## Step 2: Create a localhost preview

```bash
curl -X POST https://p.meldrixai.xyz/api/temp-preview \
  -H "Authorization: Bearer YOUR_MELDRIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"mode":"localhost","local_port":3000,"ttl_seconds":300}'
```

Save the response. You need `preview_url`, `subdomain`, `bridge_token` and `bridge_command` from it.

## Step 3: Run the bridge

Run the `bridge_command` from the response (Node), or the Python variant:

```bash
curl -fsSL https://p.meldrixai.xyz/bridge.js -o bridge.js
node bridge.js --server https://p.meldrixai.xyz --id pv-xxxxxxxx --token YOUR_BRIDGE_TOKEN --port 3000
```

Keep this terminal open. Ctrl+C stops the bridge.

## Step 4: Open the preview

Open `preview_url` from any browser. The landing page heading reads "Hello from localhost:3000", and `GET /api/info` on the preview URL returns JSON with `"servedFrom": "localhost:3000"` and `"viaBridge": true`.

## Step 5: Expiry

After the configured TTL (300 seconds by default) the preview URL returns `410 Gone` and the bridge exits by itself. Create a new preview (Step 2) for a new link.

## Troubleshooting

- `502 Bridge Offline`: the bridge is not running. Start it again with the same id and token.
- Bridge cannot reach the local app: this demo is not listening on the port you passed. Check `curl http://localhost:3000/health`.
- `401`: wrong bridge token. Use the exact `bridge_command` from the create response.
- `410 Gone`: the configured lifetime elapsed. Create a new preview.

