import { readFileSync } from "node:fs";
import { fetchCatalog, normalizeCatalog } from "./catalog.ts";
import { LatencyTable } from "./latency.ts";
import { Ledger } from "./ledger.ts";
import { callModel } from "./nebius.ts";
import { describeDecision, fallbackChain, routeJob } from "./router.ts";
import { formatUsd } from "./pricing.ts";
import type { JobSpec, ModelEntry } from "./types.ts";

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function has(args: string[], name: string): boolean {
  return args.includes(`--${name}`);
}

function specFromArgs(args: string[]): JobSpec {
  const file = flag(args, "spec");
  if (file) return JSON.parse(readFileSync(file, "utf8")) as JobSpec;
  return {
    task: flag(args, "task") ?? "job",
    inputChars: Number(flag(args, "chars") ?? 4000),
    maxOutputTokens: Number(flag(args, "out") ?? 400),
    quality: (flag(args, "quality") as JobSpec["quality"]) ?? "cheapest_that_passes",
    constraints: {
      maxUsd: flag(args, "max-usd") ? Number(flag(args, "max-usd")) : undefined,
      p95Ms: flag(args, "p95") ? Number(flag(args, "p95")) : undefined,
      requireVision: has(args, "vision") || undefined,
      requireTools: has(args, "tools") || undefined,
      minContextK: flag(args, "min-context") ? Number(flag(args, "min-context")) : undefined,
    },
  };
}

async function loadCatalog(args: string[]): Promise<ModelEntry[]> {
  const file = flag(args, "catalog-file");
  if (file) return normalizeCatalog(JSON.parse(readFileSync(file, "utf8")));
  return fetchCatalog();
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  if (command === "catalog") {
    const catalog = await loadCatalog(args);
    for (const m of catalog) {
      console.log(
        `${m.id.padEnd(44)} ${m.kind.padEnd(10)} ${String(m.contextK).padStart(6)}K  ` +
          `in $${m.inputPerM}/M out $${m.outputPerM}/M  ${m.regions.join(",") || "-"}`,
      );
    }
    return;
  }

  if (command === "route" || command === "run") {
    const spec = specFromArgs(args);
    const catalog = await loadCatalog(args);
    const latency = new LatencyTable();
    const decision = routeJob(spec, catalog, latency, {});
    console.log(describeDecision(decision));
    if (command === "route" || !decision.chosen) return;

    const apiKey = process.env.NEBIUS_API_KEY;
    if (!apiKey) {
      console.error("NEBIUS_API_KEY is not set");
      process.exit(2);
    }
    const entry = catalog.find((m) => m.id === decision.chosen!.modelId)!;
    const attempts = [decision.chosen!, ...fallbackChain(decision, 2)];
    let lastError: unknown;
    for (const attempt of attempts) {
      try {
        const result = await callModel({
          apiKey,
          modelId: attempt.modelId,
          region: attempt.region,
          messages: [{ role: "user", content: spec.task }],
          maxTokens: spec.maxOutputTokens ?? 400,
          budgetUsd: spec.constraints?.maxUsd,
          inputPerM: entry.inputPerM,
          outputPerM: entry.outputPerM,
        });
        latency.record({
          modelId: result.modelId,
          region: result.region,
          ttftMs: result.ttftMs,
          tokensPerSecond: result.outputTokens > 0 ? result.outputTokens / (result.totalMs / 1000) : 0,
        });
        const record = {
          jobId: spec.id,
          modelId: result.modelId,
          region: result.region,
          inputTokens: result.inputTokens,
          cachedInputTokens: result.cachedInputTokens,
          outputTokens: result.outputTokens,
          costUsd: result.costUsd,
          ttftMs: result.ttftMs,
          totalMs: result.totalMs,
          at: new Date().toISOString(),
        };
        new Ledger().append(record);
        console.log(`\n${result.text}\n`);
        console.log(
          `ran on ${result.modelId} @ ${result.region}: ${result.inputTokens} in / ${result.outputTokens} out, ` +
            `${formatUsd(result.costUsd)}, ttft ${result.ttftMs}ms, total ${result.totalMs}ms` +
            (result.budgetStopped ? " (stopped at budget)" : ""),
        );
        return;
      } catch (error) {
        lastError = error;
        console.error(`attempt on ${attempt.modelId} failed: ${(error as Error).message}`);
      }
    }
    throw lastError;
  }

  console.error(
    "usage: cli.ts <catalog|route|run> [--chars N] [--out N] [--max-usd X] [--p95 MS] [--vision] [--tools] [--min-context K] [--quality best] [--spec file] [--catalog-file file]",
  );
  process.exit(1);
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
