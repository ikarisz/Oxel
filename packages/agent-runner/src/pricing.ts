/** Claude Opus 5.5 prices, USD per million tokens. 5-minute cache writes cost 1.25× input. */
export const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };

export function costUsd(u: { input: number; output: number; cacheRead: number; cacheWrite: number }): number {
  const c = (u.input * PRICE.input + u.output * PRICE.output + u.cacheRead * PRICE.cacheRead + u.cacheWrite * PRICE.cacheWrite) / 1e6;
  return Math.round(c * 10000) / 10000;
}
