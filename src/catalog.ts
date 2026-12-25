import type { ModelEntry, ModelKind } from "./types.ts";

export const MODELS_INFO_URL = "https://tokenfactory.nebius.com/api/public/models_info";
export const DEFAULT_REGION = "eu-north1";

type Price = number | { status?: string; value?: number } | null | undefined;

function priceOf(p: Price): number {
  if (typeof p === "number") return p;
  if (p && typeof p === "object" && typeof p.value === "number") return p.value;
  return 0;
}

function kindOf(t: unknown): ModelKind {
  switch (t) {
    case "text2text":
    case "image2text":
    case "embedding":
    case "rerank":
      return t as ModelKind;
    default:
      return "other";
  }
}

function regionsOf(flavor: any): string[] {
  const out: string[] = [];
  const regions = flavor?.regions;
  if (Array.isArray(regions)) {
    for (const r of regions) {
      if (typeof r === "string") out.push(r);
      else if (r && typeof r.name === "string") out.push(r.name);
    }
  }
  if (typeof flavor?.region === "string") out.push(flavor.region);
  return [...new Set(out)];
}

/**
 * Normalise the Token Factory models_info payload into flat entries.
 * Prices arrive as a number or as {status, value}, and availability changes
 * without notice, so this is deliberately tolerant: a field we cannot read
 * becomes 0 rather than an exception.
 */
export function normalizeCatalog(raw: unknown): ModelEntry[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as any)?.models) ? (raw as any).models : [];
  const entries: ModelEntry[] = [];

  for (const model of list) {
    const flavors = Array.isArray(model?.flavors) && model.flavors.length > 0 ? model.flavors : [{}];
    for (const flavor of flavors) {
      const id = flavor?.model_id ?? model?.id;
      if (typeof id !== "string" || id.length === 0) continue;
      if (flavor?.deprecated === true) continue;

      const useCases: string[] = [];
      for (const source of [model?.use_cases, flavor?.use_cases, flavor?.tags]) {
        if (Array.isArray(source)) for (const u of source) if (typeof u === "string") useCases.push(u);
      }

      entries.push({
        id,
        label: typeof flavor?.model_name === "string" ? flavor.model_name : String(model?.name ?? id),
        vendor: String(model?.vendor ?? "unknown"),
        kind: kindOf(flavor?.model_type ?? model?.type),
        contextK: Number(flavor?.context_window_k ?? model?.context_window_k ?? 0) || 0,
        sizeB: Number(model?.size_b ?? 0) || 0,
        quality: Number(model?.quality ?? 0) || 0,
        regions: regionsOf(flavor),
        inputPerM: priceOf(flavor?.input_price_per_million_tokens),
        cachedInputPerM: priceOf(flavor?.input_cached_price_per_million_tokens),
        outputPerM: priceOf(flavor?.output_price_per_million_tokens),
        useCases: [...new Set(useCases)],
        tokensPerSecond: Number(flavor?.tokens_per_second ?? 0) || 0,
      });
    }
  }

  return entries.sort((a, b) => a.id.localeCompare(b.id));
}

export async function fetchCatalog(url: string = MODELS_INFO_URL): Promise<ModelEntry[]> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`models_info returned ${res.status}`);
  return normalizeCatalog(await res.json());
}

export function byId(catalog: ModelEntry[], id: string): ModelEntry | undefined {
  return catalog.find((m) => m.id === id);
}
