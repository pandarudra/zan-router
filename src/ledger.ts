import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { UsageRecord } from "./types.ts";

export class Ledger {
  private path: string;

  constructor(path = ".ledger/usage.jsonl") {
    this.path = path;
  }

  append(record: UsageRecord): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, JSON.stringify(record) + "\n", "utf8");
  }

  read(): UsageRecord[] {
    if (!existsSync(this.path)) return [];
    return readFileSync(this.path, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as UsageRecord);
  }

  summary(): { calls: number; costUsd: number; byModel: Record<string, { calls: number; costUsd: number }> } {
    const records = this.read();
    const byModel: Record<string, { calls: number; costUsd: number }> = {};
    let costUsd = 0;
    for (const r of records) {
      costUsd += r.costUsd;
      const row = (byModel[r.modelId] ??= { calls: 0, costUsd: 0 });
      row.calls += 1;
      row.costUsd += r.costUsd;
    }
    return { calls: records.length, costUsd, byModel };
  }
}
