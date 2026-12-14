# CLAUDE.md

Mastra (TypeScript) demo: inbound lead → enrich → qualify → draft follow-ups →
human approval (suspend/resume) → signed CRM webhook + scheduled follow-ups.

## Commands

- `npm run dev` — Mastra dev server (UI at `/`, Studio at `/studio`)
- `npm run build` — `mastra build` → `.mastra/output`
- `npm start` — run the build with `.env`
- `npm test` — vitest (no network, no real model calls)
- `npm run typecheck` — `tsc --noEmit`

npm only. Node ≥ 22.13.

## Map

- `src/mastra/index.ts` — Mastra instance (agents, workflow, LibSQL storage, server, middleware)
- `src/mastra/workflows/lead-pipeline.ts` — the six steps; `prompts.ts` builds model input
- `src/mastra/agents/index.ts` — `createLeadAnalyst` / `createFollowupWriter` (accept a model override for tests)
- `src/mastra/icp.ts` — ICP and score thresholds (tier is always derived from score)
- `src/mastra/lib/` — `ssrf` (fetch guard), `hmac`, `rate-limit`, `inbound` (payload mapping), `db` (app tables), `deliver` (webhook + retries), `scheduler`
- `src/mastra/routes/index.ts` — all custom HTTP routes (`registerApiRoute`; paths must not start with `/api`)
- `src/mastra/ui/` — page/CSS/JS served as strings; client JS must stay free of backticks and use `textContent`

## Rules

- Check current Mastra APIs before using new ones: docs ship in `node_modules/@mastra/core/dist/docs/references/`.
- Anything fetched from a user-supplied URL goes through `safeFetch` — never `fetch()` directly.
- Visitor/scraped text reaches models only inside the data tags in `prompts.ts`. Agents get no tools.
- Do not add temperature/top_p for Claude 5.5 models (rejected); tune `effort` via `providerOptions.anthropic`.
- Steps record progress through `track()` / `addEvent()` so the UI timeline stays accurate.
- Never log or return secrets; expose config only through `publicConfig()`.
- `.env` and `data/` are gitignored; keep it that way.
- Tests mock the model with `createMockModel` from `@mastra/core/test-utils/llm-mock`; keep `npm test` offline.
