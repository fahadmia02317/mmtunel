# Contributing to Meldrix Tunnel

Thanks for helping improve this project. Meldrix Tunnel is MIT-licensed and built to stay small, self-hostable, and free of mandatory accounts, dashboards, or subscriptions. Please keep that philosophy in mind when proposing changes.

## Issues

Use the GitHub issue tracker for bug reports and feature requests. A useful report includes:

- What you expected and what happened instead.
- Your deployment method (local Node, Docker, VPS, Vercel) and Node.js version.
- Relevant environment variable names (never values — do not paste API keys or bridge tokens).
- Steps to reproduce, including the API request and response with secrets redacted.

Do not open issues for security disclosures in public. Contact the maintainers privately instead.

## Development setup

```bash
git clone https://github.com/fahadmia02317/mmtunel.git
cd mmtunel
cp .env.example .env
# edit .env with your own values; never commit it
npm start
```

Run `npm install` once — the service uses `better-sqlite3` and `pg`; both bridge clients still use only their language's standard libraries. Node.js 18.17+ is required. If no prebuilt `better-sqlite3` binary is available for your platform, `node-gyp` needs Python 3, `make` and a C++ compiler; the Docker build installs these in a builder stage automatically.

## Before opening a pull request

1. Keep changes focused. Do not rewrite the architecture without discussing it in an issue first.
2. Run all three test suites:

   ```bash
   npm test
   npm run smoke:localhost
   npm run test:persistence
   ```

3. If you changed the Dockerfile or `.dockerignore`, verify the image builds:

   ```bash
   docker build -t meldrix-tunnel .
   ```

4. If you added or renamed an environment variable, update `src/config.js`, `.env.example`, and the configuration table in `README.md` together.
5. If you changed an API route or response shape, update `docs/API.md` and keep `public/docs.html` consistent.
6. Never commit `.env`, API keys, bridge tokens, or other secrets.

## Documentation

- `README.md` — overview, quick start, configuration table, links.
- `docs/API.md` — every endpoint with cURL, JavaScript, Python, and PowerShell examples.
- `docs/BRIDGE.md` — localhost bridge usage and limitations.
- `docs/DEPLOYMENT.md` — Docker, VPS, DNS, TLS, CI/CD, security, limitations.
- `docs/VERCEL.md` — verified Vercel Hobby deployment steps and limitations.

## Code style

The codebase uses plain CommonJS JavaScript with two-space indentation and no build step. Match the surrounding style. Prefer small, readable functions over abstractions. Comments should explain *why*, not restate the code.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE), Copyright (c) 2026 Meldrix.
