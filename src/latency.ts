import type { LatencySample, ModelEntry } from "./types.ts";

export const DEFAULT_TTFT_MS = 700;
export const DEFAULT_TPS = 40;

function key(modelId: string, region: string): string {
  return `${modelId}@${region}`;
}

/**
 * Exponentially weighted latency table, one row per model and region.
 * The router treats it as an estimate, never a guarantee: a stale row
 * simply loses weight as new samples arrive.
 */
export class LatencyTable {
  private rows = new Map<string, { ttftMs: number; tokensPerSecond: number; samples: number }>();
  private alpha: number;

  constructor(alpha = 0.3) {
    this.alpha = alpha;
  }

  record(sample: LatencySample): void {
    const k = key(sample.modelId, sample.region);
    const prev = this.rows.get(k);
    if (!prev) {
      this.rows.set(k, { ttftMs: sample.ttftMs, tokensPerSecond: sample.tokensPerSecond, samples: 1 });
      return;
    }
    const a = this.alpha;
    this.rows.set(k, {
      ttftMs: prev.ttftMs * (1 - a) + sample.ttftMs * a,
      tokensPerSecond: prev.tokensPerSecond * (1 - a) + sample.tokensPerSecond * a,
      samples: prev.samples + 1,
    });
  }

  get(modelId: string, region: string): { ttftMs: number; tokensPerSecond: number; samples: number } | null {
    return this.rows.get(key(modelId, region)) ?? null;
  }

  /** Fastest known region for a model, falling back to the model's first region. */
  bestRegion(entry: ModelEntry, outputTokens: number): string {
    const regions = entry.regions.length > 0 ? entry.regions : ["unknown"];
    let best = regions[0];
    let bestMs = Number.POSITIVE_INFINITY;
    for (const region of regions) {
      const ms = this.estimateMs(entry, region, outputTokens);
      if (ms < bestMs) {
        bestMs = ms;
        best = region;
      }
    }
    return best;
  }

  estimateMs(entry: ModelEntry, region: string, outputTokens: number): number {
    const row = this.get(entry.id, region);
    const ttft = row?.ttftMs ?? DEFAULT_TTFT_MS;
    const tps = row?.tokensPerSecond ?? (entry.tokensPerSecond > 0 ? entry.tokensPerSecond : DEFAULT_TPS);
    return Math.round(ttft + (outputTokens / Math.max(1, tps)) * 1000);
  }

  toJSON(): Record<string, { ttftMs: number; tokensPerSecond: number; samples: number }> {
    return Object.fromEntries(this.rows);
  }
}
