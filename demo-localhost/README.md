# Demo Localhost App

A tiny standalone landing page plus API, served on port 3000 with only the Node.js standard library. It exists to prove the Meldrix localhost bridge: run this app, create a localhost-mode preview through the API, run the bridge, and open the preview URL from anywhere.

## Run the local app

```bash
node demo-localhost/server.js
# demo localhost app listening on http://127.0.0.1:3000
```

## Expose it for 5 minutes

```bash
curl -X POST https://p.meldrixai.xyz/api/temp-preview \
  -H "Authorization: Bearer YOUR_MELDRIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"mode":"localhost","local_port":3000,"ttl_seconds":300}'
```

Then run the `bridge_command` from the response (Node) or `bridge_command_python` (Python), and open the returned `preview_url`.

