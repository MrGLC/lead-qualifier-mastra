// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { APP_JS, INDEX_HTML } from '../src/mastra/ui/assets';

/**
 * Smoke test for the zero-build UI: load the real page + script into a DOM,
 * answer its fetches with the captured real run, and check what it renders.
 */
const sample = JSON.parse(readFileSync(path.join(__dirname, '../docs/sample-run.json'), 'utf8'));

describe('demo UI', () => {
  it('renders a completed run: timeline, score, drafts, signed webhook and follow-ups', async () => {
    document.documentElement.innerHTML = INDEX_HTML.replace(/^<!doctype html>/i, '').replace(/<script[^>]*><\/script>/, '').replace(/<link rel="stylesheet"[^>]*>/, '');
    const routes: Record<string, unknown> = {
      '/healthz': { ok: true, config: { analystModel: 'anthropic/claude-sonnet-5-5', writerModel: 'anthropic/claude-haiku-5-5', autoApprove: false, approvalRequiresToken: false, crmTarget: 'built-in demo inbox', emailDelivery: 'simulated', followupDayMs: 20000, repoUrl: 'https://example.com/repo' } },
      '/leads?limit=15': { leads: [{ id: sample.lead.id, createdAt: sample.lead.createdAt, status: 'completed', source: 'landing-page', name: 'Jordan Ellis', email: 'j***@posthog.com', company: 'PostHog', score: sample.lead.score, tier: sample.lead.tier }] },
      [`/leads/${sample.lead.id}`]: sample,
    };
    globalThis.fetch = vi.fn(async (url: string) => new Response(JSON.stringify(routes[url] ?? { error: 'nope' }), { status: routes[url] ? 200 : 404 })) as never;
    window.location.hash = `#${sample.lead.id}`;

    new Function(APP_JS)();
    document.dispatchEvent(new Event('DOMContentLoaded'));
    await vi.waitFor(() => expect(document.querySelectorAll('.step').length).toBe(7));

    const text = document.getElementById('detail')!.textContent!;
    expect(document.querySelectorAll('.step.done').length).toBe(7);
    expect(document.querySelector('.score span')!.textContent).toBe(String(sample.lead.score));
    expect(text).toContain(sample.lead.qualification.recommendedNextAction);
    expect(text).toContain('X-Signature: sha256=');
    expect(text).toContain('signature verified by receiver');
    expect(text).toContain('sent (simulated)');
    expect(document.getElementById('recent')!.textContent).toContain('PostHog');
    expect(document.getElementById('config')!.textContent).toContain('claude-sonnet-5-5');
  });

  it('never injects lead data as HTML', () => {
    expect(APP_JS).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/);
  });
});
