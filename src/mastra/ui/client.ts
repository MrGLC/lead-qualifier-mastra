// Served at /assets/app.js. Vanilla JS, no build step. All text goes through
// textContent (never innerHTML) because lead data is visitor-controlled.
// NOTE: kept free of backticks so it can live inside a String.raw template.
export const APP_JS = String.raw`
(function () {
  'use strict';

  var SAMPLES = [
    {
      label: 'B2B SaaS, clear intent',
      data: {
        name: 'Jordan Ellis', title: 'Head of Growth', email: 'jordan.ellis@posthog.com', company: 'PostHog',
        website: 'posthog.com',
        message: 'We are launching an enterprise tier next quarter and need outbound + paid LinkedIn to book ~40 qualified demos a month. Budget is approved; we would like to start in January. Can we talk this week?'
      }
    },
    {
      label: 'Logistics, vague ask',
      data: {
        name: 'Priya Raman', title: 'Marketing Manager', email: 'priya.raman@shipbob.com', company: 'ShipBob',
        website: 'shipbob.com',
        message: 'Saw your post on LinkedIn. What do you charge for lead gen?'
      }
    },
    {
      label: 'Not a buyer',
      data: {
        name: 'Sam Torres', title: 'Student', email: 'samtorres.dev@gmail.com', company: '', website: '',
        message: 'Hi! I am a marketing student looking for an internship, do you have openings?'
      }
    }
  ];

  var STEPS = [
    { id: 'intake', name: 'Intake', desc: 'validate + normalise' },
    { id: 'enrich', name: 'Enrich', desc: 'fetch-website + lookup-domain tools' },
    { id: 'qualify', name: 'Qualify', desc: 'lead-analyst agent' },
    { id: 'draft-followups', name: 'Draft follow-ups', desc: 'followup-writer agent' },
    { id: 'approval', name: 'Approval', desc: 'human in the loop (suspend / resume)' },
    { id: 'dispatch', name: 'Dispatch', desc: 'signed CRM webhook + scheduling' },
    { id: 'followups', name: 'Follow-ups', desc: 'in-process scheduler' }
  ];

  var state = { selected: null, timer: null, data: null, editing: false, config: null };

  // ------------------------------------------------------------ tiny DOM helper
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else if (k === 'style') v.split(';').forEach(function (decl) {
          var i = decl.indexOf(':');
          if (i > 0) el.style.setProperty(decl.slice(0, i).trim(), decl.slice(i + 1).trim());
        });
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(el, c); }); return; }
    el.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  function $(id) { return document.getElementById(id); }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }

  function fmtMs(ms) {
    if (ms === null || ms === undefined) return '';
    if (ms < 1000) return ms + ' ms';
    if (ms < 60000) return (ms / 1000).toFixed(1) + ' s';
    return Math.floor(ms / 60000) + 'm ' + Math.round((ms % 60000) / 1000) + 's';
  }
  function fmtDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  function ago(iso) {
    var s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return s + 's ago';
    if (s < 3600) return Math.round(s / 60) + 'm ago';
    if (s < 86400) return Math.round(s / 3600) + 'h ago';
    return Math.round(s / 86400) + 'd ago';
  }
  function chip(text, kind) { return h('span', { class: 'chip' + (kind ? ' ' + kind : ''), text: text }); }
  function statusChip(status) {
    var map = { received: ['received', ''], running: ['running', 'accent'], awaiting_approval: ['awaiting approval', 'warn'],
      completed: ['completed', 'ok'], rejected: ['rejected', ''], failed: ['failed', 'bad'] };
    var m = map[status] || [status, ''];
    return chip(m[0], m[1]);
  }
  function list(items) {
    if (!items || !items.length) return h('p', { class: 'empty', text: 'None' });
    return h('ul', null, items.map(function (i) { return h('li', { text: i }); }));
  }
  function facts(pairs) {
    var dl = h('dl', { class: 'facts' });
    pairs.forEach(function (p) {
      if (p[1] === null || p[1] === undefined || p[1] === '') return;
      dl.appendChild(h('dt', { text: p[0] }));
      dl.appendChild(h('dd', null, p[1]));
    });
    return dl;
  }

  async function api(path, opts) {
    var res = await fetch(path, Object.assign({ headers: { 'content-type': 'application/json' } }, opts || {}));
    var body = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var msg = body.error || ('HTTP ' + res.status);
      if (body.issues) msg += ': ' + body.issues.map(function (i) { return i.field + ' ' + i.message; }).join('; ');
      throw new Error(msg);
    }
    return body;
  }

  // ------------------------------------------------------------ config + footer
  async function loadConfig() {
    try {
      var h1 = await api('/healthz');
      var c = h1.config;
      state.config = c;
      var box = $('config');
      clear(box);
      append(box, [
        chip(c.analystModel.replace('anthropic/', ''), 'accent'),
        chip(c.writerModel.replace('anthropic/', ''), 'accent'),
        chip(c.autoApprove ? 'auto-approve non-hot' : 'human approval on', c.autoApprove ? '' : 'warn'),
        chip('CRM: ' + c.crmTarget),
        chip('email: ' + c.emailDelivery, c.emailDelivery === 'simulated' ? '' : 'ok')
      ]);
      var repo = c.repoUrl;
      $('repo-link').href = repo;
      $('readme-api').href = repo + '#api-reference';
      $('readme-arch').href = repo + '#architecture';
      $('readme-signing').href = repo + '#how-webhook-signing-works';
    } catch (e) { /* non-fatal */ }
  }

  // ------------------------------------------------------------ form
  function fillSample(sample) {
    var f = $('lead-form');
    ['name', 'title', 'email', 'company', 'website', 'message'].forEach(function (k) { f.elements[k].value = sample.data[k] || ''; });
    $('form-error').textContent = '';
  }
  function renderSamples() {
    var box = $('samples');
    SAMPLES.forEach(function (s) {
      box.appendChild(h('button', { class: 'btn small', type: 'button', text: s.label, onclick: function () { fillSample(s); } }));
    });
  }
  async function submitLead(ev) {
    ev.preventDefault();
    var f = ev.target;
    var payload = {};
    ['name', 'title', 'email', 'company', 'website', 'message'].forEach(function (k) { payload[k] = f.elements[k].value.trim(); });
    payload.source = 'demo-form';
    $('form-error').textContent = '';
    if (!payload.name || !payload.email) { $('form-error').textContent = 'Name and email are required.'; return; }
    var btn = $('submit');
    btn.disabled = true; btn.textContent = 'Starting…';
    try {
      var res = await api('/leads', { method: 'POST', body: JSON.stringify(payload) });
      select(res.leadId);
      loadRecent();
    } catch (e) {
      $('form-error').textContent = e.message;
    } finally {
      btn.disabled = false; btn.textContent = 'Run the agent';
    }
  }

  // ------------------------------------------------------------ recent
  async function loadRecent() {
    var ul = $('recent');
    try {
      var res = await api('/leads?limit=15');
      clear(ul);
      if (!res.leads.length) { ul.appendChild(h('li', { class: 'empty', text: 'No leads yet. Try a sample.' })); return; }
      res.leads.forEach(function (l) {
        ul.appendChild(h('li', null, h('button', {
          type: 'button', 'aria-current': state.selected === l.id ? 'true' : 'false',
          onclick: function () { select(l.id); }
        },
          h('span', { class: 'who', text: (l.company || l.name) + (l.company ? ' · ' + l.name : '') }),
          h('span', { class: 'chips' }, l.tier ? chip(l.tier + ' ' + l.score, l.tier) : null, statusChip(l.status)),
          h('span', { class: 'meta', text: l.email + ' · ' + l.source + ' · ' + ago(l.createdAt) })
        )));
      });
    } catch (e) { /* keep last list */ }
  }

  // ------------------------------------------------------------ detail
  function select(id) {
    state.selected = id;
    state.editing = false;
    if (location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
    poll(true);
    loadRecent();
  }

  function stepStatus(stepId, d) {
    var ev = d.events.filter(function (e) { return e.step === stepId; });
    if (stepId === 'followups') {
      if (!d.followups.length) return { cls: d.lead.status === 'rejected' ? 'done' : 'pending', ms: null };
      var allSent = d.followups.every(function (f) { return f.status === 'sent'; });
      return { cls: allSent ? 'done' : 'waiting', ms: null };
    }
    if (!ev.length) return { cls: 'pending', ms: null };
    var last = ev[ev.length - 1];
    if (last.type === 'completed') return { cls: 'done', ms: last.durationMs };
    if (last.type === 'failed') return { cls: 'failed', ms: last.durationMs };
    if (last.type === 'suspended') return { cls: 'waiting', ms: null };
    return { cls: 'running', ms: null };
  }

  function render(d) {
    var root = $('detail');
    var lead = d.lead;
    var q = lead.qualification;
    clear(root);

    var head = h('div', { class: 'lead-head' },
      h('div', null,
        h('h2', { text: lead.name + (lead.company ? ' · ' + lead.company : '') }),
        h('div', { class: 'sub' }, lead.email + ' · source: ' + lead.source + ' · ' + fmtDate(lead.createdAt)),
        h('div', { class: 'chips', style: 'margin-top:8px' }, statusChip(lead.status), q ? chip(q.tier.toUpperCase(), q.tier) : null,
          d.runStatus ? chip('workflow: ' + d.runStatus) : null)
      ),
      q ? h('div', { class: 'score ' + q.tier, style: '--p:' + q.score, title: 'ICP score' }, h('span', { text: String(q.score) })) : null
    );
    root.appendChild(head);
    if (lead.error) root.appendChild(h('div', { class: 'box warn' }, h('strong', { text: 'Run failed: ' }), lead.error));

    var tl = h('ol', { class: 'timeline' });
    STEPS.forEach(function (s, i) {
      var st = stepStatus(s.id, d);
      var icon = st.cls === 'done' ? '✓' : st.cls === 'failed' ? '!' : st.cls === 'waiting' ? '…' : String(i + 1);
      var body = st.cls === 'pending' ? null : renderStep(s.id, d);
      tl.appendChild(h('li', { class: 'step ' + st.cls },
        h('span', { class: 'dot', 'aria-hidden': 'true', text: icon }),
        h('div', { class: 'step-head' },
          h('span', { class: 'step-name', text: s.name }),
          h('span', { class: 'step-desc', text: s.desc }),
          h('span', { class: 'step-time', text: st.cls === 'running' ? 'running…' : st.cls === 'waiting' && s.id === 'approval' ? 'waiting for you' : fmtMs(st.ms) })
        ),
        body ? h('div', { class: 'step-body' }, body) : null
      ));
    });
    root.appendChild(tl);

    var u = d.usage;
    var total = 0;
    d.events.forEach(function (e) { if (e.type === 'completed' && e.step !== 'approval' && e.durationMs) total += e.durationMs; });
    root.appendChild(h('div', { class: 'usage' },
      h('span', null, 'Machine time ', h('b', { text: fmtMs(total) })),
      h('span', null, 'Tokens ', h('b', { text: u.inputTokens + ' in / ' + u.outputTokens + ' out' })),
      h('span', null, 'Est. model cost ', h('b', { text: u.estimatedCostUsd === null ? 'n/a' : '$' + u.estimatedCostUsd.toFixed(4) })),
      h('span', null, 'Lead id ', h('b', { class: 'mono', text: lead.id }))
    ));
  }

  function renderStep(id, d) {
    var lead = d.lead;
    if (id === 'intake') {
      var n = lead.lead;
      if (!n) return null;
      return facts([
        ['Email', n.email + (n.isFreeEmail ? ' (personal mailbox)' : '')],
        ['Company', n.company || '—'],
        ['Title', n.title || '—'],
        ['Website', n.website || '—'],
        ['Message', n.message || '—']
      ]);
    }
    if (id === 'enrich') {
      var e = lead.enrichment;
      if (!e) return null;
      var w = e.website, dn = e.domain;
      var siteBox = w.status === 'ok'
        ? h('div', { class: 'box' },
            h('div', { class: 'kicker', text: 'Website · ' + w.pagesRead.length + ' page(s) read' }),
            facts([
              ['Title', w.title], ['Description', w.description],
              ['Headings', w.headings.slice(0, 5).join(' · ')],
              ['Tech', w.techHints.length ? h('span', { class: 'chips' }, w.techHints.map(function (t) { return chip(t); })) : 'none detected'],
              ['Social', w.socialLinks.length ? w.socialLinks.map(function (s) { return s.replace(/^https?:\/\/(www\.)?/, ''); }).join(', ') : null],
              ['Emails on site', w.contactEmails.join(', ')]
            ]),
            h('details', null, h('summary', { text: 'Text excerpt sent to the model' }), h('pre', { text: w.textExcerpt }))
          )
        : h('div', { class: 'box warn' }, h('div', { class: 'kicker', text: 'Website · ' + w.status }), h('p', { text: w.reason || 'not read' }),
            h('p', { class: 'step-desc', text: 'The pipeline continues with DNS facts and the message only.' }));
      var dnsBox = h('div', { class: 'box' }, h('div', { class: 'kicker', text: 'Email domain (DNS)' }), facts([
        ['Domain', dn.emailDomain],
        ['Provider', dn.emailProvider || 'unknown'],
        ['Accepts mail', dn.acceptsEmail ? 'yes' : 'no'],
        ['Matches website', dn.matchesWebsite === null ? 'n/a' : dn.matchesWebsite ? 'yes' : 'no'],
        ['SPF senders', dn.sendingTools.join(', ') || 'none recognised']
      ]));
      return h('div', { class: 'cols' }, siteBox, dnsBox);
    }
    if (id === 'qualify') {
      var q = lead.qualification;
      if (!q) return null;
      return h('div', null,
        h('p', { text: q.companySummary }),
        h('div', { class: 'cols' },
          h('div', { class: 'box' }, h('div', { class: 'kicker', text: 'ICP fit' }), list(q.icpFitReasons)),
          h('div', { class: 'box' }, h('div', { class: 'kicker good', text: 'Buying signals' }), list(q.buyingSignals)),
          h('div', { class: 'box' }, h('div', { class: 'kicker badk', text: 'Red flags' }), list(q.redFlags)),
          h('div', { class: 'box' }, h('div', { class: 'kicker', text: 'Ask on the first call' }), list(q.missingInfo))
        ),
        h('div', { class: 'box ok' }, h('div', { class: 'kicker', text: 'Recommended next action' }), h('p', { text: q.recommendedNextAction }))
      );
    }
    if (id === 'draft-followups') {
      var dr = lead.drafts;
      if (!dr) return null;
      return h('div', null, renderEmails(dr.emails), h('p', { class: 'step-desc', style: 'margin-top:8px' }, 'CRM note: ' + dr.crmNote));
    }
    if (id === 'approval') return renderApproval(d);
    if (id === 'dispatch') return renderDispatch(d);
    if (id === 'followups') return renderFollowups(d);
    return null;
  }

  function renderEmails(emails) {
    return h('div', { class: 'emails' }, emails.map(function (m) {
      return h('div', { class: 'email' },
        h('div', { class: 'email-head' }, chip('Day ' + m.dayOffset), h('strong', { text: m.subject })),
        h('div', { class: 'email-body', text: m.body }));
    }));
  }

  function renderApproval(d) {
    var lead = d.lead;
    var ev = d.events.filter(function (e) { return e.step === 'approval'; });
    var suspended = ev.filter(function (e) { return e.type === 'suspended'; })[0];
    if (lead.approval) {
      var a = lead.approval;
      var kind = a.decision === 'reject' ? 'bad' : 'ok';
      return h('div', { class: 'box' },
        h('div', { class: 'chips' }, chip(a.decision, kind), chip(a.requiredHuman ? 'human required' : 'no human needed')),
        h('p', { style: 'margin-top:8px', text: a.policy }),
        a.note ? h('p', { class: 'step-desc', text: 'Note: ' + a.note }) : null);
    }
    if (lead.status !== 'awaiting_approval' || !lead.drafts) {
      return suspended ? h('p', { class: 'step-desc', text: 'Resuming…' }) : null;
    }
    var policy = suspended && suspended.data ? suspended.data.policy : 'Human approval required.';
    var drafts = lead.drafts.emails;
    var editor = h('div', { class: 'emails' }, drafts.map(function (m) {
      return h('div', { class: 'email' },
        h('div', { class: 'email-head' }, chip('Day ' + m.dayOffset), h('label', { class: 'sr-only', for: 'subj-' + m.touch, text: 'Subject' }),
          h('input', { id: 'subj-' + m.touch, value: m.subject, maxlength: '140', 'data-touch': m.touch, 'data-field': 'subject' })),
        h('label', { class: 'sr-only', for: 'body-' + m.touch, text: 'Body' }),
        (function () { var t = h('textarea', { id: 'body-' + m.touch, maxlength: '2500', 'data-touch': m.touch, 'data-field': 'body' }); t.value = m.body; return t; })());
    }));
    editor.addEventListener('input', function () { state.editing = true; });
    var note = h('input', { id: 'approval-note', placeholder: 'Optional note for the CRM', maxlength: '500' });
    note.addEventListener('input', function () { state.editing = true; });
    var err = h('div', { class: 'error', role: 'alert' });

    async function decide(decision) {
      var body = { decision: decision, note: note.value.trim() || undefined, reviewer: 'demo visitor' };
      if (decision === 'edit') {
        body.emails = drafts.map(function (m) {
          return { touch: m.touch, subject: $('subj-' + m.touch).value.trim(), body: $('body-' + m.touch).value.trim() };
        });
      }
      root.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
      try {
        var headers = { 'content-type': 'application/json' };
        if (state.config && state.config.approvalRequiresToken) {
          var tok = window.prompt('Approval token');
          if (!tok) throw new Error('approval cancelled');
          headers.authorization = 'Bearer ' + tok;
        }
        await api('/leads/' + lead.id + '/approve', { method: 'POST', headers: headers, body: JSON.stringify(body) });
        state.editing = false;
        poll(true);
      } catch (e) {
        err.textContent = e.message;
        root.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
      }
    }
    var root = h('div', { class: 'box warn' },
      h('div', { class: 'kicker', text: 'Workflow suspended — your call' }),
      h('p', { text: policy }),
      h('p', { class: 'step-desc', text: 'Edit any subject or body, then approve. Nothing is sent until you decide.' }),
      editor,
      h('div', { style: 'margin-top:10px' }, note),
      h('div', { class: 'actions' },
        h('button', { class: 'btn ok', type: 'button', text: 'Approve', onclick: function () { decide(state.editing ? 'edit' : 'approve'); } }),
        h('button', { class: 'btn bad', type: 'button', text: 'Reject', onclick: function () { decide('reject'); } })
      ),
      err);
    return root;
  }

  function renderDispatch(d) {
    var o = d.outbox[0];
    if (!o) return null;
    var ok = o.status === 'delivered';
    var headers = 'POST ' + o.url + '\nContent-Type: application/json\nX-Signature: ' + o.signature +
      '\nX-Signature-Timestamp: ' + o.signatureTimestamp + '\nX-Lead-Id: ' + o.leadId + '\nIdempotency-Key: ' + o.id;
    return h('div', null,
      h('div', { class: 'chips' }, chip(o.status, ok ? 'ok' : 'bad'), chip(o.target === 'builtin' ? 'built-in demo CRM' : 'external webhook'),
        chip(o.attempts.length + ' attempt' + (o.attempts.length === 1 ? '' : 's')),
        o.responseStatus ? chip('HTTP ' + o.responseStatus, ok ? 'ok' : 'bad') : null,
        d.crmInbox.length ? chip('signature verified by receiver', 'ok') : null),
      h('pre', { text: headers }),
      h('details', null, h('summary', { text: 'Payload (JSON)' }), h('pre', { text: JSON.stringify(o.payload, null, 2) })),
      h('details', null, h('summary', { text: 'Response' }), h('pre', { text: o.responseBody || '(empty)' })));
  }

  function renderFollowups(d) {
    if (!d.followups.length) {
      return d.lead.status === 'rejected' ? h('p', { class: 'step-desc', text: 'Rejected — nothing scheduled.' }) : null;
    }
    var simulated = !state.config || state.config.emailDelivery === 'simulated';
    var dayMs = state.config ? state.config.followupDayMs : 86400000;
    return h('div', null,
      simulated ? h('p', { class: 'step-desc', text: 'Sending is SIMULATED: jobs are persisted and marked sent by the scheduler, no email leaves the server.' + (dayMs < 86400000 ? ' Demo clock: 1 day = ' + fmtMs(dayMs) + '.' : '') }) : null,
      h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', { text: 'Touch' }), h('th', { text: 'Due' }), h('th', { text: 'Subject' }), h('th', { text: 'Status' }))),
        h('tbody', null, d.followups.map(function (f) {
          return h('tr', null,
            h('td', { text: 'Day ' + f.dayOffset }),
            h('td', { text: fmtDate(f.dueAt) }),
            h('td', { text: f.subject }),
            h('td', null, chip(f.status === 'sent' ? 'sent' + (f.delivery === 'simulated' ? ' (simulated)' : '') : f.status,
              f.status === 'sent' ? 'ok' : f.status === 'failed' ? 'bad' : '')));
        }))
      )));
  }

  // ------------------------------------------------------------ polling
  async function poll(immediate) {
    clearTimeout(state.timer);
    var id = state.selected;
    if (!id) return;
    try {
      var d = await api('/leads/' + encodeURIComponent(id));
      if (id !== state.selected) return;
      state.data = d;
      // Do not re-render under the reviewer's cursor while they edit drafts.
      if (!(state.editing && d.lead.status === 'awaiting_approval')) render(d);
      var s = d.lead.status;
      var pendingJobs = d.followups.some(function (f) { return f.status !== 'sent' && f.status !== 'failed'; });
      var delay = s === 'running' || s === 'received' ? 1200 : s === 'awaiting_approval' ? 4000 : pendingJobs ? 5000 : 0;
      if (delay) state.timer = setTimeout(poll, delay);
      if (!delay || immediate) loadRecent();
    } catch (e) {
      var root = $('detail');
      clear(root);
      root.appendChild(h('div', { class: 'placeholder' }, h('h2', { text: 'Could not load lead' }), h('p', { text: e.message })));
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    renderSamples();
    $('lead-form').addEventListener('submit', submitLead);
    $('refresh').addEventListener('click', loadRecent);
    loadConfig();
    loadRecent();
    var fromHash = location.hash.replace('#', '');
    if (/^lead_[a-z0-9]+$/.test(fromHash)) select(fromHash);
  });
})();
`;
