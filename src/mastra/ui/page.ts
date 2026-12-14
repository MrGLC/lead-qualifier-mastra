// Served at "/". Static shell; all data comes from the JSON routes via /assets/app.js.
export const INDEX_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="description" content="A Mastra agent that qualifies inbound B2B leads, enriches them, drafts follow-ups and waits for human approval before dispatching.">
  <title>Lead Qualifier · Mastra agent demo</title>
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%234f46e5'/%3E%3Cpath d='M9 22V10h3v9h6v3z' fill='white'/%3E%3C/svg%3E">
  <link rel="stylesheet" href="/assets/app.css">
  <script src="/assets/app.js" defer></script>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <div class="logo" aria-hidden="true">LQ</div>
      <div>
        <h1>Lead Qualifier</h1>
        <p>Inbound lead → enrich → qualify → draft follow-ups → human approval → CRM webhook</p>
      </div>
    </div>
    <div class="config" id="config" aria-label="Runtime configuration"></div>
  </header>

  <main class="layout">
    <div class="stack">
      <section class="card" aria-labelledby="new-lead-title">
        <div class="card-head">
          <h2 id="new-lead-title">New lead</h2>
          <span class="hint">or POST /webhooks/lead</span>
        </div>
        <div class="samples" id="samples" aria-label="Sample leads"></div>
        <form id="lead-form" novalidate>
          <div class="row2">
            <div><label for="f-name">Name</label><input id="f-name" name="name" required maxlength="120" autocomplete="off"></div>
            <div><label for="f-title">Title</label><input id="f-title" name="title" maxlength="120" autocomplete="off"></div>
          </div>
          <label for="f-email">Work email</label>
          <input id="f-email" name="email" type="email" required maxlength="254" autocomplete="off">
          <div class="row2">
            <div><label for="f-company">Company</label><input id="f-company" name="company" maxlength="160" autocomplete="off"></div>
            <div><label for="f-website">Website</label><input id="f-website" name="website" maxlength="2048" placeholder="acme.com" autocomplete="off"></div>
          </div>
          <label for="f-message">Message</label>
          <textarea id="f-message" name="message" maxlength="4000" placeholder="What are they asking for?"></textarea>
          <button class="btn primary block" type="submit" id="submit">Run the agent</button>
          <div class="error" id="form-error" role="alert"></div>
        </form>
      </section>

      <section class="card" aria-labelledby="recent-title">
        <div class="card-head">
          <h2 id="recent-title">Recent leads</h2>
          <button class="btn small" id="refresh" type="button">Refresh</button>
        </div>
        <ul class="recent" id="recent"></ul>
      </section>
    </div>

    <section class="card" id="detail" aria-live="polite">
      <div class="placeholder">
        <h2>Pick a sample or submit a lead</h2>
        <p>The pipeline runs live. Each step shows its status, duration and real output.</p>
        <ol>
          <li>Enrichment reads the website (SSRF-guarded) and DNS.</li>
          <li>Claude Sonnet scores the lead against the ICP.</li>
          <li>Claude Haiku drafts a 3-touch follow-up sequence.</li>
          <li>The workflow suspends for your approval.</li>
          <li>A signed webhook hits the CRM and follow-ups get scheduled.</li>
        </ol>
      </div>
    </section>
  </main>

  <footer>
    <span>Built with <a href="https://mastra.ai" rel="noopener">Mastra</a> + Claude Code</span>
    <nav aria-label="Documentation">
      <a id="repo-link" href="#" rel="noopener">Repository</a>
      <a id="readme-api" href="#" rel="noopener">API reference</a>
      <a id="readme-arch" href="#" rel="noopener">Architecture</a>
      <a id="readme-signing" href="#" rel="noopener">Webhook signing</a>
    </nav>
  </footer>
</body>
</html>`;
