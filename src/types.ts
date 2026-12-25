/** Core types for zan-router. Prices are USD per 1M tokens. */

export type ModelKind = "text2text" | "image2text" | "embedding" | "rerank" | "other";

export interface ModelEntry {
  /** Token Factory model id, e.g. "nvidia/Nemotron-3.5-Super-VL". */
  id: string;
  label: string;
  vendor: string;
  kind: ModelKind;
  /** Context window in thousands of tokens. */
  contextK: number;
  /** Parameter count in billions, 0 when unknown. */
  sizeB: number;
  /** Vendor-reported quality hint, 0 when unknown. */
  quality: number;
  regions: string[];
  inputPerM: number;
  cachedInputPerM: number;
  outputPerM: number;
  /** Capability tags, e.g. "function_calling", "reasoning", "image". */
  useCases: string[];
  /** Vendor-reported output tokens per second, 0 when unknown. */
  tokensPerSecond: number;
}

export interface Constraints {
  /** Hard ceiling for one job, in USD. */
  maxUsd?: number;
  /** Soft latency target in ms; candidates above it are penalised, and only used if nothing else fits. */
  p95Ms?: number;
  requireVision?: boolean;
  requireTools?: boolean;
  /** Minimum context window in thousands of tokens. */
  minContextK?: number;
}

export interface JobSpec {
  id?: string;
  task: string;
  /** Rough input size in characters; used for the pre-flight token estimate. */
  inputChars?: number;
  maxOutputTokens?: number;
  constraints?: Constraints;
  quality?: "cheapest_that_passes" | "best";
}

export interface LatencySample {
  modelId: string;
  region: string;
  ttftMs: number;
  tokensPerSecond: number;
}

export interface Candidate {
  modelId: string;
  region: string;
  estInputTokens: number;
  estOutputTokens: number;
  estCostUsd: number;
  estLatencyMs: number;
  score: number;
  eligible: boolean;
  /** Why a candidate was dropped, empty when eligible. */
  reason: string;
}

export interface RouteDecision {
  jobId?: string;
  chosen: Candidate | null;
  candidates: Candidate[];
  /** Set when nothing could serve the job. */
  refused?: "no_models" | "no_candidate_within_budget" | "no_candidate_fits_context";
  warnings: string[];
}

export interface UsageRecord {
  jobId?: string;
  tenant?: string;
  modelId: string;
  region: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
  ttftMs: number;
  totalMs: number;
  at: string;
}
