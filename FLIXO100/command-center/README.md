# FLIXO Command Center — prototype 0.1

A mobile-friendly Russian-language owner dashboard prototype.

## Current functionality
- Select a recipient (planned AI Director, Social Media Content Planner, Product Description Writer).
- Enter a natural-language instruction.
- Prepare and inspect a local draft before execution.
- Shows honest development status and owner approval boundaries.

## Current state
- `worker.js` is a Cloudflare Worker API (`GET /api/health`, `POST /api/command`, `POST /api/execute`) protected by an owner token; setup is in `API-SETUP.md`.
- `index.html` calls that API when an API address and owner token are entered. The token is kept in page memory only and is never stored.
- Preparing a draft does not publish, contact customers, or spend money; execution requires an explicit owner approval.
- Still missing: persistent task queue, audit log, customer accounts, payment processing, and revenue reporting.

Security controls and known gaps are listed in `API-SETUP.md`.

## Next implementation steps
1. ~~Add authenticated server endpoint for command submission.~~ Done.
2. Connect the shared AI brain using server-side secrets only.
3. Add persistent task queue, audit log, and approval workflow.
4. Connect and test the first two specialist workflows.
5. Add real order, cost, refund, and net-profit reporting.

Never put API keys in this static page or commit secrets to Git.
