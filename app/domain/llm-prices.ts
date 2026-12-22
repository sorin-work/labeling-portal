/**
 * What the Claude API costs per million tokens, for the estimate before a run
 * and for what a run has used. This is the only place with prices.
 *
 * They are the list prices of the API itself, in US dollars, without
 * discounts, taxes or the prices of a cloud provider, copied by hand from
 * `PRICES_FROM` on `PRICES_AS_OF`. To update them, change the numbers and the
 * date together. The pages show the date, so an old number looks old.
 *
 * A request that a safety classifier declines can be answered by another
 * model at that model's price; such a call is still counted here at the price
 * of the model that was asked. Claude Haiku 5.5 costs five times as much for
 * a prompt over 100,000 tokens, which `MAX_CONTENT_CHARS` keeps out of reach
 * for ordinary text.
 */
export const PRICES_AS_OF = '2026-12-22';
export const PRICES_FROM = 'https://platform.claude.com/docs/en/about-claude/pricing';

/** Model id to US dollars per million tokens. */
export const LLM_PRICES: Record<string, { input: number; output: number }> = {
  'claude-opus-5-6': { input: 4, output: 20 },
  'claude-sonnet-5-6': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-opus-5-5': { input: 4, output: 20 },
};

/** Tokens in US dollars, or null for a model without a price here. */
export function tokenCost(model: string, input: number, output: number): number | null {
  if (!Object.hasOwn(LLM_PRICES, model)) return null;
  const price = LLM_PRICES[model];
  return (input * price.input + output * price.output) / 1_000_000;
}

/** "$12.30"; an amount under a cent says so instead of "$0.00". */
export function describeCost(dollars: number): string {
  if (dollars > 0 && dollars < 0.01) return 'less than $0.01';
  return `$${dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
