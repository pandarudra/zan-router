import type { ModelEntry } from "./types.ts";

/** Crude but stable pre-flight estimate: ~4 characters per token. */
export function estimateInputTokens(chars: number): number {
  return Math.max(1, Math.ceil(chars / 4));
}

export function callCostUsd(
  entry: Pick<ModelEntry, "inputPerM" | "outputPerM" | "cachedInputPerM">,
  inputTokens: number,
  outputTokens: number,
  cachedInputTokens = 0,
): number {
  const fresh = Math.max(0, inputTokens - cachedInputTokens);
  const input = (fresh / 1e6) * entry.inputPerM;
  const cached = (cachedInputTokens / 1e6) * (entry.cachedInputPerM || entry.inputPerM);
  const output = (outputTokens / 1e6) * entry.outputPerM;
  return roundUsd(input + cached + output);
}

export function roundUsd(v: number): number {
  return Math.round(v * 1e9) / 1e9;
}

export function formatUsd(v: number): string {
  if (v === 0) return "$0";
  if (v < 0.0001) return `$${v.toExponential(2)}`;
  return `$${v.toFixed(6).replace(/0+$/, "").replace(/\.$/, "")}`;
}
