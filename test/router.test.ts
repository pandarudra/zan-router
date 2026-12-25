import assert from "node:assert/strict";
import { test } from "node:test";
import { LatencyTable } from "../src/latency.ts";
import { routeJob, fallbackChain } from "../src/router.ts";
import { callCostUsd, estimateInputTokens } from "../src/pricing.ts";
import type { ModelEntry } from "../src/types.ts";

function model(partial: Partial<ModelEntry> & { id: string }): ModelEntry {
  return {
    label: partial.id,
    vendor: "test",
    kind: "text2text",
    contextK: 128,
    sizeB: 30,
    quality: 50,
    regions: ["eu-north1"],
    inputPerM: 0.1,
    cachedInputPerM: 0.1,
    outputPerM: 0.3,
    useCases: [],
    tokensPerSecond: 0,
    ...partial,
  };
}

const lightning = model({ id: "nvidia/Nemotron-3_5-Lightning", inputPerM: 0.06, outputPerM: 0.24, quality: 40 });
const qwen = model({ id: "Qwen/Qwen3-30B-A3B-Instruct-2507", inputPerM: 0.1, outputPerM: 0.3, quality: 50, contextK: 262 });
const nemotron = model({
  id: "nvidia/Nemotron-3.5-Super-VL",
  kind: "image2text",
  inputPerM: 0.3,
  outputPerM: 0.9,
  quality: 70,
  contextK: 1024,
  regions: ["us-north1"],
  useCases: ["function_calling", "image", "reasoning"],
});
const kimi = model({
  id: "moonshotai/Kimi-K3",
  kind: "image2text",
  inputPerM: 3,
  outputPerM: 15,
  quality: 90,
  contextK: 1024,
  regions: ["eu-west2"],
});
const embedding = model({ id: "Qwen/Qwen3-Embedding-8B", kind: "embedding", inputPerM: 0.01, outputPerM: 0, contextK: 41 });

const catalog = [lightning, qwen, nemotron, kimi, embedding];

test("cheapest capable model wins a plain text job", () => {
  const d = routeJob({ task: "summarise", inputChars: 4000, maxOutputTokens: 400 }, catalog, new LatencyTable());
  assert.equal(d.chosen?.modelId, lightning.id);
  assert.equal(d.refused, undefined);
});

test("a vision job never routes to a text model", () => {
  const d = routeJob(
    { task: "read screenshot", inputChars: 2000, constraints: { requireVision: true } },
    catalog,
    new LatencyTable(),
  );
  assert.equal(d.chosen?.modelId, nemotron.id);
  const textCandidates = d.candidates.filter((c) => c.modelId === lightning.id || c.modelId === qwen.id);
  assert.ok(textCandidates.every((c) => !c.eligible));
  assert.match(textCandidates[0].reason, /images/);
});

test("quality:best prefers the strongest model that fits", () => {
  const d = routeJob({ task: "hard reasoning", quality: "best" }, catalog, new LatencyTable());
  assert.equal(d.chosen?.modelId, kimi.id);
});

test("an impossible budget is refused, not silently overspent", () => {
  const d = routeJob(
    { task: "job", inputChars: 4000, maxOutputTokens: 400, constraints: { maxUsd: 0.00001 } },
    catalog,
    new LatencyTable(),
  );
  assert.equal(d.chosen, null);
  assert.equal(d.refused, "no_candidate_within_budget");
});

test("a context floor removes models that cannot hold the input", () => {
  const d = routeJob(
    { task: "long doc", inputChars: 400000, constraints: { minContextK: 200 } },
    catalog,
    new LatencyTable(),
  );
  assert.ok(d.candidates.filter((c) => c.eligible).every((c) => c.modelId !== embedding.id));
  assert.equal(d.chosen?.modelId, qwen.id);
});

test("tool calling is a hard requirement when asked for", () => {
  const d = routeJob({ task: "call a tool", constraints: { requireTools: true } }, catalog, new LatencyTable());
  assert.equal(d.chosen?.modelId, nemotron.id);
});

test("observed latency can outweigh a small price difference", () => {
  const slow = model({ id: "slow/model", inputPerM: 0.1, outputPerM: 0.3 });
  const fast = model({ id: "fast/model", inputPerM: 0.1, outputPerM: 0.3 });
  const latency = new LatencyTable();
  latency.record({ modelId: "slow/model", region: "eu-north1", ttftMs: 4000, tokensPerSecond: 5 });
  latency.record({ modelId: "fast/model", region: "eu-north1", ttftMs: 300, tokensPerSecond: 120 });
  const d = routeJob({ task: "chat", maxOutputTokens: 400 }, [slow, fast], latency, { usdPerSecondWaiting: 0.001 });
  assert.equal(d.chosen?.modelId, "fast/model");
});

test("a model slower than the target is used only when nothing else fits", () => {
  const only = model({ id: "only/model" });
  const latency = new LatencyTable();
  latency.record({ modelId: "only/model", region: "eu-north1", ttftMs: 5000, tokensPerSecond: 2 });
  const d = routeJob({ task: "x", maxOutputTokens: 400, constraints: { p95Ms: 1000 } }, [only], latency);
  assert.equal(d.chosen?.modelId, "only/model");
  assert.ok(d.warnings.some((w) => w.includes("slower")));
});

test("fallback chain excludes the chosen model and keeps eligible order", () => {
  const d = routeJob({ task: "x" }, catalog, new LatencyTable());
  const chain = fallbackChain(d, 2);
  assert.equal(chain.length, 2);
  assert.ok(chain.every((c) => c.modelId !== d.chosen?.modelId));
});

test("cost arithmetic matches the published per-million prices", () => {
  assert.equal(estimateInputTokens(4000), 1000);
  assert.equal(callCostUsd(nemotron, 1000, 400), 0.00066);
  assert.equal(callCostUsd(kimi, 1000, 400), 0.009);
});

test("quality:best falls back to model size when the vendor quality hint is missing", () => {
  const small = model({ id: "small/model", quality: 0, sizeB: 30 });
  const large = model({ id: "large/model", quality: 0, sizeB: 750, inputPerM: 1.4, outputPerM: 4.4 });
  const d = routeJob({ task: "hard", quality: "best" }, [small, large], new LatencyTable());
  assert.equal(d.chosen?.modelId, "large/model");
});
