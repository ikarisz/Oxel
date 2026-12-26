export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Claude Opus 5.5 prices, USD per million tokens. 5-minute cache writes cost 1.25× input. */
export const PRICE: ModelPrice = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };

const MODEL_PRICES: { match: RegExp; price: ModelPrice }[] = [
  { match: /claude-opus-5/i, price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } },
  { match: /claude-opus-4/i, price: { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 } },
  { match: /claude-sonnet/i, price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } },
  { match: /claude-haiku/i, price: { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1 } },
  { match: /gpt-4o-mini/i, price: { input: 0.15, output: 0.6, cacheRead: 0.075, cacheWrite: 0.15 } },
  { match: /gpt-4o/i, price: { input: 2.5, output: 10, cacheRead: 1.25, cacheWrite: 2.5 } },
  { match: /gpt-4\.1-mini/i, price: { input: 0.4, output: 1.6, cacheRead: 0.1, cacheWrite: 0.4 } },
  { match: /gpt-4\.1/i, price: { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 2 } },
  { match: /gpt-5/i, price: { input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 1.25 } },
  { match: /o3-mini|o4-mini/i, price: { input: 1.1, output: 4.4, cacheRead: 0.275, cacheWrite: 1.1 } },
  { match: /gemini-2\.5-pro/i, price: { input: 1.25, output: 10, cacheRead: 0.31, cacheWrite: 1.25 } },
  { match: /gemini-2\.5-flash/i, price: { input: 0.3, output: 2.5, cacheRead: 0.075, cacheWrite: 0.3 } },
  { match: /gemini-2\.0-flash|gemini-flash/i, price: { input: 0.1, output: 0.4, cacheRead: 0.025, cacheWrite: 0.1 } },
];

export function priceForModel(model?: string): ModelPrice {
  if (!model) return PRICE;
  const hit = MODEL_PRICES.find((p) => p.match.test(model));
  return hit ? hit.price : PRICE;
}

export function costUsd(u: { input: number; output: number; cacheRead: number; cacheWrite: number }, model?: string): number {
  const p = priceForModel(model);
  const c = (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1e6;
  return Math.round(c * 10000) / 10000;
}
