/**
 * Approximate list prices in USD per million tokens (Anthropic first-party API,
 * as published in December 2026). Used only to show an estimated cost per lead.
 */
const PRICES: Record<string, { input: number; output: number }> = {
  'anthropic/claude-sonnet-5-5': { input: 2, output: 10 },
  'anthropic/claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'anthropic/claude-opus-5-5': { input: 4, output: 20 },
};

export interface UsageEntry {
  step: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
}

export function estimateCostUsd(entries: UsageEntry[]): number | null {
  let total = 0;
  for (const e of entries) {
    const p = PRICES[e.model];
    if (!p) return null;
    total += (e.inputTokens * p.input + e.outputTokens * p.output) / 1_000_000;
  }
  return Math.round(total * 1_000_000) / 1_000_000;
}
