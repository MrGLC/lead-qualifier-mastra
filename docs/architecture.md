# Architecture

One Node process, built with `mastra build`, serves everything: the Mastra
runtime (agents, the `lead-pipeline` workflow, durable snapshots), the custom
HTTP routes, the demo UI and the follow-up scheduler. State lives in two LibSQL
files under `DATA_DIR`.

```mermaid
flowchart LR
  subgraph Sources
    F[Landing page / Typeform / form tool]
    U[Demo UI]
  end

  subgraph App["Mastra server (one process)"]
    W["POST /webhooks/lead<br/>HMAC verify (optional)"]
    L["POST /leads<br/>(demo form)"]
    G["Guards<br/>size limit, schema, per-IP rate limit, daily cap"]
    subgraph WF["workflow: lead-pipeline"]
      direction TB
      S1[intake] --> S2[enrich]
      S2 --> S3["qualify<br/>agent: lead-analyst (Sonnet)"]
      S3 --> S4["draft-followups<br/>agent: followup-writer (Haiku)"]
      S4 --> S5{"approval<br/>suspend / resume"}
      S5 --> S6[dispatch]
    end
    T1["tool: fetch-website<br/>SSRF guard"]
    T2["tool: lookup-domain<br/>DNS MX / SPF"]
    A["POST /leads/:id/approve"]
    SCH["scheduler<br/>(in-process ticker)"]
    INBOX["/crm/inbox<br/>built-in demo CRM"]
    DB[("LibSQL<br/>mastra.db: workflow snapshots<br/>app.db: leads, events, outbox, followups")]
  end

  CRM["CRM_WEBHOOK_URL<br/>n8n / Make / Zapier"]
  WEB[(Public websites)]
  DNS[(DNS)]
  MAIL["Resend<br/>(only if configured)"]

  F --> W --> G
  U --> L --> G
  G -->|createRun + start| S1
  S2 --> T1 --> WEB
  S2 --> T2 --> DNS
  U -->|Approve / Edit / Reject| A -->|run.resume| S5
  S6 -->|signed POST, retries| CRM
  S6 -.->|no URL configured| INBOX
  S6 -->|persist jobs| DB
  SCH -->|claim due jobs| DB
  SCH -.-> MAIL
  WF <--> DB
  U -->|poll GET /leads/:id| DB
```

## Request lifecycle

1. **Intake (HTTP).** `POST /webhooks/lead` reads the raw body (max 16 KB),
   verifies `X-Signature` when `INBOUND_WEBHOOK_SECRET` is set, maps
   Typeform/flat/wrapped payloads into one shape, validates it with zod, then
   applies the per-IP sliding-window limit and the daily cap. It stores a
   `leads` row, starts the workflow run in the background and returns
   `202 { leadId, runId, statusUrl }` immediately.
2. **`intake` step.** Re-validates and normalises (lowercased email, email
   domain, free-mail flag, `https://` website, first name).
3. **`enrich` step.** Runs `fetch-website` and `lookup-domain` in parallel.
   Neither throws for "the site said no": a 403 becomes
   `status: blocked, reason: "could not read site (HTTP 403 …)"` and the run
   continues on DNS facts and the message.
4. **`qualify` step.** `lead-analyst` (Sonnet 5.5, effort `medium`) returns a
   `QualificationSchema` object. The tier is then recomputed from the score so
   thresholds in `icp.ts` are the single source of truth.
5. **`draft-followups` step.** `followup-writer` (Haiku 5.5, effort `low`)
   returns three emails and a CRM note; the sequence is pinned to days 0/3/7.
6. **`approval` step.** Hot leads always suspend; others suspend unless
   `AUTO_APPROVE=true`. The suspend payload carries the drafts. The run's
   snapshot is persisted by Mastra, so a restart does not lose a pending
   approval. `POST /leads/:id/approve` flips the lead from
   `awaiting_approval` to `running` with a compare-and-set (double clicks get
   `409`) and calls `run.resume({ step: 'approval', resumeData })`.
7. **`dispatch` step.** Schedules follow-up jobs (unless rejected), then POSTs
   `lead.qualified` / `lead.rejected` to the CRM webhook with HMAC signature,
   idempotency key and up to 4 attempts with exponential backoff. Every
   attempt and the response are stored in `outbox`.
8. **Scheduler.** Every `SCHEDULER_INTERVAL_MS` it atomically claims due jobs
   (`UPDATE … RETURNING`) and sends them — simulated by default.

## Data model (app.db)

| Table | Purpose |
|---|---|
| `leads` | One row per lead: status, score/tier, and JSON columns for each step's output plus model usage. |
| `events` | Append-only timeline (`started`, `completed`, `failed`, `suspended`, `resumed`, `info`) with durations. The UI renders this. |
| `outbox` | Each webhook delivery: payload, signature, attempts, response. |
| `followups` | Persisted jobs with absolute `due_at`, status and delivery mode. |
| `crm_inbox` | What the built-in demo CRM received (signature-verified). |

Mastra's own tables (workflow snapshots, traces) live in `mastra.db`.

## Security boundaries

| Threat | Control |
|---|---|
| SSRF via the submitted website | http/https only, ports 80/443, no credentials, no internal hostnames; every resolved IP checked inside the socket `lookup` hook (no DNS-rebinding gap); private, loopback, link-local, CGNAT, metadata, multicast and reserved ranges refused (IPv4, IPv6 and IPv4-mapped); max 2 redirects, each re-checked; 8 s deadline; 1.5 MB cap; HTML/text only. |
| Prompt injection from scraped pages | Untrusted text is wrapped in `<lead>`, `<website>`, `<dns>` tags with angle brackets stripped, and both agents are told never to follow instructions inside them. Agents have no tools, so a successful injection can only change text a human then reviews. |
| Abuse / cost | Per-IP rate limit (default 5 runs / 10 min), global daily cap, 16 KB bodies, zod field limits, `maxOutputTokens` caps, cheap model for drafting. |
| Forged webhooks | Inbound and outbound HMAC-SHA256 over `timestamp.body`, timing-safe compare, 5-minute replay window. |
| Admin surface exposure | Caddy proxies only app routes; `PUBLIC_DEMO=true` also makes `/api/*` return 404 without `ADMIN_TOKEN`; Studio is not built into the image. |
| XSS in the UI | Lead data is rendered with `textContent` only; strict CSP (`script-src 'self'`, no inline script or style). |
| Secrets in responses | `publicConfig()` is the only config that leaves the server; outbound URLs are shown without query strings; IPs are stored hashed; emails are masked in the public list. |
| Accidental email | Sending is simulated unless `RESEND_API_KEY` and `EMAIL_FROM` are set; `EMAIL_ALLOWLIST` narrows real sends further. |

## Scaling notes (what would change for production)

- The rate limiter and scheduler are in-process; with more than one replica,
  move the limiter to Redis and run the scheduler as one worker (the claim
  query is already atomic, so two tickers would not double-send).
- LibSQL files are fine for one instance; Mastra's `PostgresStore` and a
  Postgres app schema are the drop-in path for HA.
- Follow-up replies should cancel pending touches (webhook from the email
  provider → `UPDATE followups SET status='cancelled'`).
