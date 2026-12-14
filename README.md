# Lead Qualifier: a Mastra agent for inbound B2B leads

An agent pipeline that **qualifies** an inbound lead, **enriches** it from the
company website and DNS, drafts a **3-touch follow-up sequence**, waits for a
**human to approve** it, then **triggers the follow-ups**: a signed webhook to
the CRM (n8n, Make or Zapier) and persisted, scheduled follow-up jobs.

Built with [Mastra](https://mastra.ai) (TypeScript) and Claude: Sonnet 5.5 scores
the lead, Haiku 5.5 writes the emails. One process, no frontend build, LibSQL
for state.

- **Live pipeline UI** at `/`: submit a lead (or click a sample) and watch each
  step run with its real output, then approve, edit or reject the drafts.
- **Inbound webhook** at `POST /webhooks/lead` for landing pages, Typeform and
  similar tools, with optional HMAC verification.
- **Outbound webhook** to your CRM, signed with HMAC-SHA256, with retries,
  stored attempts and an importable [n8n receiver](integrations/n8n-crm-webhook.json).

## 60-second tour

```bash
npm install
cp .env.example .env            # set ANTHROPIC_API_KEY (and optionally FOLLOWUP_DAY_MS=20000)
npm run build && npm start      # http://127.0.0.1:4111
```

1. Open `http://127.0.0.1:4111`, click **B2B SaaS, clear intent**, then **Run the agent**.
2. Watch **Intake → Enrich → Qualify → Draft follow-ups** fill in (about 15 s).
   Enrichment shows what the site runs (HubSpot, GTM, ...), who hosts the
   email (MX) and whether the email matches the website.
3. The run **suspends at Approval**. Edit a subject or body if you like and
   press **Approve** (or **Reject**).
4. **Dispatch** shows the exact signed request sent to the CRM (headers,
   payload, response) and **Follow-ups** shows the three scheduled jobs. With
   `FOLLOWUP_DAY_MS=20000` you can watch the scheduler mark them sent
   (simulated) over about 2.5 minutes.

Try **Logistics, vague ask** for a warm lead and **Not a buyer** for a cold one.
A site that blocks bots (HTTP 403) does not fail the run: enrichment reports
"could not read site" and the analyst lowers its confidence instead of guessing.

A real captured run is in [`docs/sample-run.json`](docs/sample-run.json).

## Architecture

```
POST /webhooks/lead ─┐
POST /leads (UI) ────┴─> guards ─> lead-pipeline workflow
                                    intake
                                    enrich ──────── fetch-website (SSRF guard) + lookup-domain (DNS)
                                    qualify ─────── agent lead-analyst (Sonnet, zod structured output)
                                    draft-followups agent followup-writer (Haiku, zod structured output)
                                    approval ────── suspend() … POST /leads/:id/approve → resume()
                                    dispatch ────── signed CRM webhook + follow-up jobs
                                                           │
                                          scheduler ───────┘ (simulated send unless Resend is configured)
```

The full diagram (mermaid), the data model and the security boundaries are in
[`docs/architecture.md`](docs/architecture.md).

| Piece | Where |
|---|---|
| Workflow and steps | `src/mastra/workflows/lead-pipeline.ts` |
| Agents | `src/mastra/agents/index.ts` |
| ICP (who is a good lead, score thresholds) | `src/mastra/icp.ts` |
| Tools | `src/mastra/tools/fetch-website.ts`, `src/mastra/tools/lookup-domain.ts` |
| SSRF guard | `src/mastra/lib/ssrf.ts` |
| Webhook signing | `src/mastra/lib/hmac.ts`, delivery in `src/mastra/lib/deliver.ts` |
| Scheduler | `src/mastra/lib/scheduler.ts` |
| HTTP routes | `src/mastra/routes/index.ts` |
| UI (vanilla JS/CSS, served as strings) | `src/mastra/ui/` |

### Design decisions

- **A workflow, not a free-roaming agent.** The order of operations is known,
  so the code owns it. The models do what they are good at (judgment and
  writing) on evidence that deterministic code collected. That keeps runs
  cheap, predictable and easy to test.
- **Enrichment is code, not tool calls.** `fetch-website` and `lookup-domain`
  are Mastra tools (they also show up in Studio), but the workflow calls them
  directly. The agents get no tools, so a prompt injection hidden in a scraped
  page can at most change text that a human reviews.
- **The score decides the tier.** The model returns both, and the code
  recomputes the tier from thresholds in `icp.ts`.
- **Human in the loop is real suspension.** The approval step calls
  `suspend()`; Mastra persists the snapshot in LibSQL, so a restart does not
  lose a pending approval. Hot leads always wait for a human.
- **Two models, routed by cost.** Sonnet for the judgment call, Haiku for copy,
  each with an effort level and an output-token cap.

## API reference

All responses are JSON. Base URL locally: `http://127.0.0.1:4111`.

### `POST /webhooks/lead`

Start a run from a form, landing page or automation tool. Accepts:

- flat JSON: `{ name, email, company, website, message, title, source }`
- wrapped: `{ "data": { ... } }` (also `fields`, `lead`, `contact`)
- Typeform webhooks: `{ "form_response": { "answers": [...], "hidden": {...} } }`

Aliases such as `full_name`, `first_name`/`last_name`, `work_email`,
`company_name`, `url`, `comments` and `utm_source` are mapped automatically.

```bash
curl -s -X POST http://127.0.0.1:4111/webhooks/lead \
  -H 'content-type: application/json' \
  -d '{"name":"Jordan Ellis","title":"Head of Growth","email":"jordan.ellis@posthog.com",
       "company":"PostHog","website":"posthog.com","source":"landing-page",
       "message":"Launching an enterprise tier, need outbound + paid LinkedIn for ~40 demos/month."}'
```

```json
{ "leadId": "lead_90abd0c3c1674bfbbe53", "runId": "ba35f857-…", "statusUrl": "http://127.0.0.1:4111/leads/lead_90abd0c3c1674bfbbe53" }
```

`202` on success. Errors: `401` bad signature (when `INBOUND_WEBHOOK_SECRET`
is set), `413` body over 16 KB, `422` validation issues
(`{ error, issues: [{ field, message }] }`), `429` rate limited (with
`Retry-After`), `503` daily cap reached.

With `INBOUND_WEBHOOK_SECRET` set, sign the request the same way the app signs
its outbound webhooks:

```bash
BODY='{"name":"Ada Lovelace","email":"ada@acme.io","website":"acme.io"}'
TS=$(date +%s)
SIG=sha256=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$INBOUND_WEBHOOK_SECRET" -r | cut -d' ' -f1)
curl -s -X POST http://127.0.0.1:4111/webhooks/lead -H 'content-type: application/json' \
  -H "X-Signature: $SIG" -H "X-Signature-Timestamp: $TS" -d "$BODY"
```

### `POST /leads`

Same as above, used by the demo form (no signature, same rate limits).

### `GET /leads/:id`

Full state of one lead: normalised input, enrichment, qualification, drafts,
approval, dispatch result, the event timeline with durations, the webhook
outbox (payload, signature, attempts, response), follow-up jobs, what the
built-in CRM received, and model usage with an estimated cost.

```bash
curl -s http://127.0.0.1:4111/leads/lead_90abd0c3c1674bfbbe53 | jq '{status: .lead.status, score: .lead.score, tier: .lead.tier, usage}'
```

`lead.status` is one of `received`, `running`, `awaiting_approval`,
`completed`, `rejected`, `failed`.

### `POST /leads/:id/approve`

Resume a suspended run. Body:

```json
{ "decision": "approve" }
{ "decision": "edit", "emails": [{ "touch": 1, "subject": "…", "body": "…" }], "note": "tightened touch 1" }
{ "decision": "reject", "note": "competitor" }
```

```bash
curl -s -X POST http://127.0.0.1:4111/leads/$LEAD_ID/approve \
  -H 'content-type: application/json' -d '{"decision":"approve"}'
```

`202` when resumed, `409` if the lead is not awaiting approval (including a
second click), `401` if `APPROVAL_TOKEN` is set and the
`Authorization: Bearer` header does not match.

### `GET /leads?limit=20`

Most recent leads (max 50). Emails are masked (`j***@posthog.com`).

### `GET /healthz`

`{ ok, uptimeSeconds, storage, config }` where `config` is the non-secret
runtime configuration (models, approval mode, CRM target, email mode, limits).

### `POST /crm/inbox` (internal)

The built-in demo CRM used when `CRM_WEBHOOK_URL` is empty. It verifies the
signature and stores the payload. Caddy does not expose it publicly.

## How webhook signing works

Every outbound CRM webhook is a `POST` with a compact JSON body and these headers:

```
Content-Type: application/json
X-Signature: sha256=<hex HMAC-SHA256(CRM_WEBHOOK_SECRET, "<timestamp>.<raw body>")>
X-Signature-Timestamp: <unix seconds>
X-Lead-Id: lead_…
Idempotency-Key: <uuid, stable across retries of the same delivery>
```

To verify, the receiver:

1. reads the **raw** request body (before any JSON re-formatting);
2. rejects timestamps more than 5 minutes from now (replay protection);
3. computes `HMAC-SHA256(secret, timestamp + "." + rawBody)` as hex;
4. compares it with the header value using a constant-time comparison.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';
const expected = 'sha256=' + createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
const ok = Math.abs(Date.now() / 1000 - Number(ts)) <= 300 &&
  expected.length === sig.length && timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
```

Delivery retries timeouts, network errors, `408`, `425`, `429` and `5xx` up to
4 attempts with exponential backoff (0.5 s, 1 s, 2 s, plus jitter); other `4xx`
fail fast. Every attempt and the final response are stored and shown in the UI.

**n8n:** import [`integrations/n8n-crm-webhook.json`](integrations/n8n-crm-webhook.json).
It receives the webhook with *Raw Body* on, verifies the signature in a Code
node, maps the payload to CRM fields and answers `200` (or `401`). The n8n
instance needs `NODE_FUNCTION_ALLOW_BUILTIN=crypto`,
`N8N_BLOCK_ENV_ACCESS_IN_NODE=false` and `LEAD_WEBHOOK_SECRET` set to the
app's `CRM_WEBHOOK_SECRET`. Then set `CRM_WEBHOOK_URL` to the production
webhook URL (`https://<n8n>/webhook/lead-qualifier`). This was tested against a
real n8n container: a live lead was delivered and acknowledged, and a forged
signature got `401 signature mismatch`.

Make and Zapier work the same way: point `CRM_WEBHOOK_URL` at their custom
webhook URL and verify the signature in a code step.

## Run it

### Locally

Requires Node 22.13+ and an Anthropic API key.

```bash
npm install
cp .env.example .env              # set ANTHROPIC_API_KEY
npm run build                     # mastra build -> .mastra/output
npm start                         # node --env-file-if-exists=.env .mastra/output/index.mjs
```

For development with Mastra Studio and hot reload:

```bash
npm run dev                       # UI at http://localhost:4111, Studio at http://localhost:4111/studio
```

Tests and type checks:

```bash
npm test                          # vitest: SSRF guard, HMAC, rate limiter, schemas, workflow (mocked model), UI
npm run typecheck
```

### With Docker Compose (public, with HTTPS)

On a VPS with ports 80/443 open and a DNS record pointing at it:

```bash
cp .env.example .env    # set ANTHROPIC_API_KEY, DOMAIN, CRM_WEBHOOK_SECRET, and optionally CRM_WEBHOOK_URL
docker compose up -d --build
docker compose logs -f app
```

Caddy obtains the certificate for `DOMAIN` automatically. The app container
is not published on a host port; Caddy only proxies `/`, `/assets/*`,
`/healthz`, `/leads*` and `/webhooks/lead`. Mastra's `/api/*` (agents,
workflows, tools) is not proxied, and `PUBLIC_DEMO=true` makes the app itself
return `404` there unless `Authorization: Bearer $ADMIN_TOKEN` is sent. Studio
is not built into the image. The `Caddyfile` has a commented block for exposing
`/api/*` behind basic auth if you need it. Lead data lives in the `lead-data`
volume.

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | (required) | Claude API key used by Mastra's model router. |
| `DOMAIN` | | Hostname for Caddy (compose only). |
| `ANALYST_MODEL` / `WRITER_MODEL` | `anthropic/claude-sonnet-5-5` / `anthropic/claude-haiku-5-5` | Models for scoring and drafting. |
| `ANALYST_MAX_OUTPUT_TOKENS` / `WRITER_MAX_OUTPUT_TOKENS` | `4000` / `4000` | Output caps (include thinking tokens). |
| `PORT`, `MASTRA_HOST` | `4111`, `localhost` | Bind address. Use `127.0.0.1` locally; compose sets `0.0.0.0`. |
| `DATA_DIR` | `./data` | LibSQL files (`mastra.db`, `app.db`). |
| `PUBLIC_BASE_URL` | request origin | Used for `statusUrl`. |
| `AUTO_APPROVE` | `false` | `true`: only hot leads wait for a human. |
| `APPROVAL_TOKEN` | | Require a bearer token to approve. |
| `CRM_WEBHOOK_URL` | built-in inbox | Where to POST qualified leads. |
| `CRM_WEBHOOK_SECRET` | random per process | HMAC secret for outbound webhooks. Set it. |
| `INBOUND_WEBHOOK_SECRET` | | Require signed requests on `/webhooks/lead`. |
| `RATE_LIMIT_RUNS`, `RATE_LIMIT_WINDOW_MINUTES` | `5`, `10` | Per-IP limit on new runs. |
| `DAILY_RUN_CAP` | `100` | Global runs per UTC day. |
| `TRUST_PROXY` | `false` | Use `X-Forwarded-For` for the client IP (behind Caddy). |
| `PUBLIC_DEMO` | `false` | Close Mastra's `/api/*` unless `ADMIN_TOKEN` is sent. |
| `ADMIN_TOKEN` | | Bearer token for `/api/*` when `PUBLIC_DEMO=true`. |
| `FOLLOWUP_DAY_MS` | `86400000` | Length of a "day" in the 0/3/7 sequence (shorten for demos). |
| `SCHEDULER_INTERVAL_MS` | `10000` | Scheduler tick. |
| `RESEND_API_KEY`, `EMAIL_FROM` | | Real email via Resend, only when both are set. |
| `EMAIL_ALLOWLIST` | | Comma-separated addresses/domains allowed to receive real email. |
| `REPO_URL` | placeholder | Links in the UI footer. |

## Cost, latency and safety

Measured on real runs (local server, real Claude models, December 2026):

| Lead | Website | Time to approval* | Tokens in / out | Est. cost |
|---|---|---|---|---|
| B2B SaaS, clear intent (hot, 88–92) | read, homepage + /about | 16.6 s / 21.9 s (two runs) | 6,826 / 1,642 | $0.016 |
| Agency whose site returns 403 (cold, 35–42) | blocked, degraded gracefully | 11.5 s / 16.7 s (two runs) | 3,248 / 2,709 | $0.011 |
| Logistics, vague ask (warm, 68), Docker image → real n8n | read | 18.8 s incl. dispatch | 6,894 / 1,939 | $0.015 |
| Student, Gmail, no website (cold, 2) | skipped | 14.3 s | 3,026 / 2,060 | $0.008 |

\* Webhook received → workflow suspended for approval (or completed, when
auto-approved). The two model calls are over 90% of it (Sonnet 4–14 s, Haiku
5–10 s); enrichment takes 0.02–1.1 s and dispatch to the CRM 40–220 ms.

So roughly **1–2 cents and 12–22 seconds of machine time per lead**. Costs use list prices
(Sonnet 5.5 $2 / $10 and Haiku 5.5 $0.10 / $0.50 per million input / output
tokens) and are computed per lead from the usage Mastra reports.

Safety for a public demo:

- **SSRF guard** on every fetched URL and redirect (see `docs/architecture.md`).
- **Rate limit** per IP (5 runs / 10 minutes) and a **daily cap** (100 runs),
  16 KB bodies, field length limits, output token caps.
- **No secrets in responses**: only `publicConfig()` leaves the server, IPs are
  stored hashed and emails are masked in the public list.
- **No real email by default**: follow-ups are persisted and marked sent by the
  scheduler, clearly labelled **simulated**.
- **Admin surface closed**: Caddy proxies only app routes; `/api/*` and Studio
  are not public.

## Built with Claude Code

This repository was built with [Claude Code](https://claude.com/claude-code).
A lead Claude session planned the work and delegated the implementation to a
subagent that worked from a written spec. Before writing code it checked the
current Mastra APIs against the documentation (Context7 and the docs bundled
with `@mastra/core` 1.89), scaffolded the project with `npm create mastra`, and
then built, tested and ran the pipeline against the real models. Problems found
during those real runs (an IPv4-mapped block rule that blocked every IPv4 host,
output caps too low once adaptive thinking was on, tech fingerprints matching
prose) were fixed and covered by tests. A human reviews and owns the result.

## Project layout

```
src/mastra/
  index.ts              Mastra instance: agents, workflow, storage, server, middleware
  config.ts  icp.ts  schemas.ts
  agents/               lead-analyst, followup-writer
  tools/                fetch-website, lookup-domain
  workflows/            lead-pipeline + prompts
  routes/               registerApiRoute handlers
  lib/                  ssrf, html, domain, hmac, rate-limit, inbound, db, deliver, scheduler, cost
  ui/                   page, styles, client (served as strings)
tests/                  vitest
integrations/           n8n workflow
docs/                   architecture, sample run
```
