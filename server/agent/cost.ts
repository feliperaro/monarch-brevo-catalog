export type Usage = { input: number; output: number; cacheRead: number };

/** Estimated USD at the model's rates (Opus 5.5): $4 / $20 per million input / output tokens, $0.20 per million cache reads. */
export function estimateCostUsd(u: Usage): number {
  return (u.input * 4 + u.output * 20 + u.cacheRead * 0.2) / 1e6;
}
