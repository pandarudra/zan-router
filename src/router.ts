import type { Candidate, JobSpec, ModelEntry, RouteDecision } from "./types.ts";
import { LatencyTable } from "./latency.ts";
import { callCostUsd, estimateInputTokens, roundUsd } from "./pricing.ts";

export interface RouterOptions {
  /** What one second of the caller's waiting time is worth, in USD. Default $0.0005 (~$1.80/hour). */
  usdPerSecondWaiting?: number;
  /** Expected output tokens when the spec does not say. */
  defaultOutputTokens?: number;
}

const TOOL_TAGS = new Set(["function_calling", "tool_calling", "tools", "function-calling"]);
const VISION_TAGS = new Set(["image", "vision", "image2text", "video"]);

function hasTag(entry: ModelEntry, tags: Set<string>): boolean {
  return entry.useCases.some((u) => tags.has(u.toLowerCase()));
}

/**
 * Decide which model should run a job.
 *
 * Hard constraints (modality, tools, context, budget) remove candidates.
 * Survivors are scored on estimated cost plus the cost of making the caller
 * wait, so a slightly pricier model wins when it is enough faster, and a
 * cheap model wins when the difference in latency is not worth paying for.
 * Nothing here calls the network, which is what makes the policy testable.
 */
export function routeJob(
  spec: JobSpec,
  catalog: ModelEntry[],
  latency: LatencyTable,
  options: RouterOptions = {},
): RouteDecision {
  const usdPerSecond = options.usdPerSecondWaiting ?? 0.0005;
  const estOutput = spec.maxOutputTokens ?? options.defaultOutputTokens ?? 400;
  const estInput = estimateInputTokens(spec.inputChars ?? 0);
  const c = spec.constraints ?? {};
  const warnings: string[] = [];

  if (catalog.length === 0) {
    return { jobId: spec.id, chosen: null, candidates: [], refused: "no_models", warnings: ["catalog is empty"] };
  }

  const blockersByModel = new Map<string, Set<string>>();
  const candidates: Candidate[] = catalog.map((entry) => {
    const reasons: string[] = [];
    const blockers = new Set<string>();

    const vision = entry.kind === "image2text" || hasTag(entry, VISION_TAGS);
    if (c.requireVision && !vision) {
      reasons.push("cannot read images");
      blockers.add("modality");
    }
    if (!c.requireVision && entry.kind !== "text2text" && entry.kind !== "image2text") {
      reasons.push(`not a generation model (${entry.kind})`);
      blockers.add("modality");
    }
    if (c.requireTools && !hasTag(entry, TOOL_TAGS)) {
      reasons.push("no tool calling");
      blockers.add("tools");
    }
    if (c.minContextK && entry.contextK > 0 && entry.contextK < c.minContextK) {
      reasons.push(`context ${entry.contextK}K below ${c.minContextK}K`);
      blockers.add("context");
    }

    const estCost = callCostUsd(entry, estInput, estOutput);
    if (c.maxUsd !== undefined && estCost > c.maxUsd) {
      reasons.push(`estimated ${estCost} over budget ${c.maxUsd}`);
      blockers.add("budget");
    }

    const region = latency.bestRegion(entry, estOutput);
    const estMs = latency.estimateMs(entry, region, estOutput);
    let score = estCost + usdPerSecond * (estMs / 1000);
    if (c.p95Ms !== undefined && estMs > c.p95Ms) {
      // Slower than the caller asked for: usable, but only as a last resort.
      score += usdPerSecond * ((estMs - c.p95Ms) / 1000) * 100;
      if (reasons.length === 0) warnings.push(`${entry.id} is slower than the ${c.p95Ms}ms target`);
    }

    blockersByModel.set(entry.id, blockers);
    return {
      modelId: entry.id,
      region,
      estInputTokens: estInput,
      estOutputTokens: estOutput,
      estCostUsd: roundUsd(estCost),
      estLatencyMs: estMs,
      score: roundUsd(score),
      eligible: reasons.length === 0,
      reason: reasons.join("; "),
    };
  });

  const eligible = candidates.filter((x) => x.eligible);
  const ordered = [...candidates].sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    return a.score - b.score;
  });

  if (eligible.length === 0) {
    // A job is only "out of budget" when capable models existed and the ceiling
    // excluded them, not when every model was the wrong kind in the first place.
    const capableButBlocked = candidates.filter((x) => {
      const blockers = blockersByModel.get(x.modelId) ?? new Set<string>();
      return blockers.size > 0 && [...blockers].every((b) => b === "budget" || b === "context");
    });
    const budgetBlocked = capableButBlocked.filter((x) => blockersByModel.get(x.modelId)?.has("budget"));
    const refused =
      capableButBlocked.length > 0 && budgetBlocked.length === capableButBlocked.length
        ? "no_candidate_within_budget"
        : capableButBlocked.length > 0 && capableButBlocked.every((x) => blockersByModel.get(x.modelId)?.has("context"))
          ? "no_candidate_fits_context"
          : "no_models";
    return { jobId: spec.id, chosen: null, candidates: ordered, refused, warnings };
  }

  const orderedEligible = ordered.filter((x) => x.eligible);
  let chosen: Candidate;
  if (spec.quality === "best") {
    // The feed's quality field is a vendor hint that is missing for most models,
    // so size is the fallback and the eval set is the real arbiter.
    const entryOf = (id: string) => catalog.find((m) => m.id === id);
    const byQuality = [...orderedEligible].sort((a, b) => {
      const qa = entryOf(a.modelId)?.quality ?? 0;
      const qb = entryOf(b.modelId)?.quality ?? 0;
      if (qb !== qa) return qb - qa;
      const sa = entryOf(a.modelId)?.sizeB ?? 0;
      const sb = entryOf(b.modelId)?.sizeB ?? 0;
      if (sb !== sa) return sb - sa;
      return a.score - b.score;
    });
    chosen = byQuality[0];
  } else {
    chosen = orderedEligible[0];
  }

  const chosenWarnings = warnings.filter((w) => w.startsWith(chosen.modelId));
  return {
    jobId: spec.id,
    chosen,
    candidates: ordered,
    warnings: chosenWarnings.length > 0 ? chosenWarnings : [],
  };
}

/** Models to try, in order, if the chosen one fails or rate limits. */
export function fallbackChain(decision: RouteDecision, count = 2): Candidate[] {
  const eligible = decision.candidates.filter((x) => x.eligible);
  if (!decision.chosen) return eligible.slice(0, count);
  return eligible.filter((x) => x.modelId !== decision.chosen!.modelId).slice(0, count);
}

export function describeDecision(decision: RouteDecision): string {
  const lines: string[] = [];
  if (decision.refused) {
    lines.push(`refused: ${decision.refused}`);
  } else if (decision.chosen) {
    const c = decision.chosen;
    lines.push(
      `chosen ${c.modelId} in ${c.region}: est ${c.estInputTokens} in / ${c.estOutputTokens} out, ` +
        `$${c.estCostUsd} , ${c.estLatencyMs}ms`,
    );
  }
  for (const cand of decision.candidates) {
    const mark = cand.eligible ? "ok " : "no ";
    lines.push(`  ${mark}${cand.modelId} @ ${cand.region} $${cand.estCostUsd} ${cand.estLatencyMs}ms ${cand.reason}`);
  }
  for (const w of decision.warnings) lines.push(`  warning: ${w}`);
  return lines.join("\n");
}
