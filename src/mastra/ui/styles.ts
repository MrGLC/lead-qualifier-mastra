// Served at /assets/app.css. Plain CSS, no framework; light/dark via prefers-color-scheme.
export const APP_CSS = String.raw`
:root {
  --bg: #f6f7f9;
  --panel: #ffffff;
  --panel-2: #f1f3f6;
  --text: #14171c;
  --muted: #5d6673;
  --faint: #8a93a0;
  --border: #e2e6eb;
  --accent: #4f46e5;
  --accent-ink: #ffffff;
  --accent-soft: #eef0ff;
  --hot: #dc2626;
  --hot-soft: #fdecec;
  --warm: #d97706;
  --warm-soft: #fdf3e3;
  --cold: #2563eb;
  --cold-soft: #e8f0fe;
  --ok: #059669;
  --ok-soft: #e3f6ef;
  --warn: #b45309;
  --warn-soft: #fff4e0;
  --bad: #dc2626;
  --code: #0f172a;
  --code-ink: #e2e8f0;
  --radius: 14px;
  --shadow: 0 1px 2px rgba(16, 24, 40, .04), 0 4px 16px rgba(16, 24, 40, .04);
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  --sans: Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0b0d11;
    --panel: #12151b;
    --panel-2: #181c24;
    --text: #e7eaf0;
    --muted: #a0a8b5;
    --faint: #6f7886;
    --border: #232833;
    --accent: #818cf8;
    --accent-ink: #0b0d11;
    --accent-soft: #1e2140;
    --hot: #f87171; --hot-soft: #3a1717;
    --warm: #fbbf24; --warm-soft: #352a10;
    --cold: #60a5fa; --cold-soft: #132540;
    --ok: #34d399; --ok-soft: #0f2c22;
    --warn: #fbbf24; --warn-soft: #33270d;
    --bad: #f87171;
    --code: #07090c;
    --shadow: none;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; }
body {
  font: 15px/1.55 var(--sans);
  background: var(--bg);
  color: var(--text);
  -webkit-font-smoothing: antialiased;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
h1, h2, h3 { margin: 0; letter-spacing: -.01em; }
h2 { font-size: 15px; font-weight: 650; }
h3 { font-size: 13px; font-weight: 650; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 18px 0 8px; }
p { margin: 0 0 8px; }
code, pre, .mono { font-family: var(--mono); font-size: 12.5px; }

.topbar {
  display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
  max-width: 1320px; margin: 0 auto; padding: 22px 24px 8px;
}
.brand { display: flex; align-items: center; gap: 12px; }
.logo {
  width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center;
  background: linear-gradient(135deg, var(--accent), #06b6d4); color: #fff; font-weight: 800; font-size: 15px;
}
.brand h1 { font-size: 18px; font-weight: 700; }
.brand p { margin: 0; color: var(--muted); font-size: 13px; }
.config { display: flex; gap: 6px; flex-wrap: wrap; }

.layout {
  max-width: 1320px; margin: 0 auto; padding: 12px 24px 24px;
  display: grid; grid-template-columns: minmax(300px, 380px) minmax(0, 1fr); gap: 20px; align-items: start;
}
@media (max-width: 920px) { .layout { grid-template-columns: 1fr; } }
.stack { display: grid; gap: 20px; }
.card {
  background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow);
  padding: 18px;
}
.card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
.card-head .hint { color: var(--faint); font-size: 12.5px; }

label { display: block; font-size: 12.5px; font-weight: 600; color: var(--muted); margin: 10px 0 4px; }
input, textarea {
  width: 100%; font: inherit; color: var(--text); background: var(--panel-2);
  border: 1px solid var(--border); border-radius: 10px; padding: 9px 11px; outline: none;
  transition: border-color .15s, box-shadow .15s;
}
textarea { resize: vertical; min-height: 84px; }
input:focus, textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
@media (max-width: 420px) { .row2 { grid-template-columns: 1fr; } }

.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  font: inherit; font-weight: 600; font-size: 14px; border-radius: 10px; padding: 9px 14px; cursor: pointer;
  border: 1px solid var(--border); background: var(--panel); color: var(--text);
  transition: transform .05s, background .15s, border-color .15s, opacity .15s;
}
.btn:hover { border-color: var(--faint); }
.btn:active { transform: translateY(1px); }
.btn:disabled { opacity: .55; cursor: not-allowed; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
.btn.ok { background: var(--ok); border-color: var(--ok); color: #fff; }
.btn.bad { color: var(--bad); }
.btn.small { font-size: 12.5px; padding: 6px 10px; }
.btn.block { width: 100%; margin-top: 14px; }
.samples { display: flex; flex-wrap: wrap; gap: 6px; }
.chip {
  display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600;
  padding: 3px 9px; border-radius: 999px; background: var(--panel-2); color: var(--muted); border: 1px solid var(--border);
  white-space: nowrap;
}
.chip.hot { background: var(--hot-soft); color: var(--hot); border-color: transparent; }
.chip.warm { background: var(--warm-soft); color: var(--warm); border-color: transparent; }
.chip.cold { background: var(--cold-soft); color: var(--cold); border-color: transparent; }
.chip.ok { background: var(--ok-soft); color: var(--ok); border-color: transparent; }
.chip.warn { background: var(--warn-soft); color: var(--warn); border-color: transparent; }
.chip.bad { background: var(--hot-soft); color: var(--bad); border-color: transparent; }
.chip.accent { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.error { color: var(--bad); font-size: 13px; margin-top: 10px; min-height: 1em; }

.recent { list-style: none; margin: 0; padding: 0; }
.recent li button {
  width: 100%; text-align: left; display: grid; grid-template-columns: 1fr auto; gap: 2px 10px; align-items: center;
  font: inherit; color: inherit; background: none; border: 0; border-radius: 10px; padding: 9px 10px; cursor: pointer;
}
.recent li button:hover, .recent li button[aria-current="true"] { background: var(--panel-2); }
.recent .who { font-weight: 600; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.recent .meta { grid-column: 1 / -1; color: var(--faint); font-size: 12px; }
.empty { color: var(--faint); font-size: 13.5px; padding: 6px 2px; }

.lead-head { display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.lead-head h2 { font-size: 19px; }
.lead-head .sub { color: var(--muted); font-size: 13.5px; }
.score {
  --p: 0; --c: var(--accent);
  width: 64px; height: 64px; border-radius: 50%; display: grid; place-items: center; flex: none;
  background: conic-gradient(var(--c) calc(var(--p) * 1%), var(--panel-2) 0);
}
.score span {
  width: 50px; height: 50px; border-radius: 50%; background: var(--panel); display: grid; place-items: center;
  font-weight: 750; font-size: 18px;
}
.score.hot { --c: var(--hot); } .score.warm { --c: var(--warm); } .score.cold { --c: var(--cold); }

.timeline { list-style: none; margin: 18px 0 0; padding: 0; position: relative; }
.step { position: relative; padding: 0 0 18px 34px; }
.step::before {
  content: ""; position: absolute; left: 11px; top: 24px; bottom: 0; width: 2px; background: var(--border);
}
.step:last-child::before { display: none; }
.dot {
  position: absolute; left: 0; top: 2px; width: 24px; height: 24px; border-radius: 50%;
  display: grid; place-items: center; font-size: 12px; font-weight: 800;
  background: var(--panel-2); color: var(--faint); border: 2px solid var(--border);
}
.step.done .dot { background: var(--ok-soft); color: var(--ok); border-color: var(--ok); }
.step.running .dot { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); animation: pulse 1.2s infinite; }
.step.waiting .dot { border-color: var(--warn); color: var(--warn); background: var(--warn-soft); }
.step.failed .dot { border-color: var(--bad); color: var(--bad); background: var(--hot-soft); }
@keyframes pulse { 50% { box-shadow: 0 0 0 6px var(--accent-soft); } }
@media (prefers-reduced-motion: reduce) { .step.running .dot { animation: none; } }
.step-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.step-name { font-weight: 650; }
.step-desc { color: var(--faint); font-size: 12.5px; }
.step-time { margin-left: auto; color: var(--faint); font-size: 12px; font-variant-numeric: tabular-nums; }
.step-body { margin-top: 8px; }
.step.pending .step-body { display: none; }

.facts { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; font-size: 13.5px; margin: 0; }
.facts dt { color: var(--faint); }
.facts dd { margin: 0; overflow-wrap: anywhere; }
.box {
  background: var(--panel-2); border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; margin-top: 8px;
}
.box.warn { background: var(--warn-soft); border-color: transparent; color: var(--text); }
.box.ok { background: var(--ok-soft); border-color: transparent; }
.cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
.cols ul { margin: 4px 0 0; padding-left: 18px; font-size: 13.5px; }
.cols li { margin: 2px 0; }
.kicker { font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
.kicker.good { color: var(--ok); } .kicker.badk { color: var(--bad); }

.emails { display: grid; gap: 10px; margin-top: 8px; }
.email { border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
.email-head { display: flex; gap: 10px; align-items: center; padding: 8px 12px; background: var(--panel-2); font-size: 13px; }
.email-head strong { overflow: hidden; text-overflow: ellipsis; }
.email-body { padding: 10px 12px; white-space: pre-wrap; font-size: 13.5px; }
.email input, .email textarea { border-radius: 0; border: 0; background: var(--panel); }
.email textarea { min-height: 150px; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }

pre {
  background: var(--code); color: var(--code-ink); border-radius: 12px; padding: 12px 14px; overflow: auto;
  max-height: 360px; margin: 8px 0 0; line-height: 1.5;
}
details { margin-top: 8px; }
summary { cursor: pointer; color: var(--muted); font-size: 13px; font-weight: 600; }
table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
th { color: var(--faint); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .05em; }
.table-wrap { overflow-x: auto; }

.usage { display: flex; gap: 18px; flex-wrap: wrap; color: var(--muted); font-size: 13px; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border); }
.usage b { color: var(--text); font-variant-numeric: tabular-nums; }
.placeholder { text-align: center; color: var(--muted); padding: 48px 12px; }
.placeholder h2 { font-size: 17px; color: var(--text); margin-bottom: 6px; }
.placeholder ol { text-align: left; display: inline-block; margin: 12px 0 0; padding-left: 18px; font-size: 14px; }

footer {
  max-width: 1320px; margin: 0 auto; padding: 8px 24px 36px; color: var(--faint); font-size: 13px;
  display: flex; gap: 14px; flex-wrap: wrap; justify-content: space-between;
}
footer nav { display: flex; gap: 14px; flex-wrap: wrap; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
`;
