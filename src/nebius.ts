export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface CallOptions {
  apiKey: string;
  modelId: string;
  region: string;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  /** Abort the stream once the running cost passes this, in USD. */
  budgetUsd?: number;
  inputPerM?: number;
  outputPerM?: number;
  signal?: AbortSignal;
}

export interface CallResult {
  text: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  ttftMs: number;
  totalMs: number;
  costUsd: number;
  budgetStopped: boolean;
  region: string;
  modelId: string;
}

export function baseUrl(region: string): string {
  return `https://api.tokenfactory.${region}.nebius.com/v1`;
}

/**
 * One streaming call to Nebius Token Factory, OpenAI-compatible.
 * Time to first token is measured here rather than inferred, because the
 * router's latency table is only as good as what it actually observes.
 */
export async function callModel(opts: CallOptions): Promise<CallResult> {
  const started = Date.now();
  const res = await fetch(`${baseUrl(opts.region)}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${opts.apiKey}`,
    },
    body: JSON.stringify({
      model: opts.modelId,
      messages: opts.messages,
      max_tokens: opts.maxTokens ?? 400,
      temperature: opts.temperature ?? 0.2,
      stream: true,
      stream_options: { include_usage: true },
    }),
    signal: opts.signal,
  });

  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => "");
    throw new Error(`Token Factory ${res.status} for ${opts.modelId} in ${opts.region}: ${body.slice(0, 300)}`);
  }

  let text = "";
  let ttftMs = 0;
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let budgetStopped = false;

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === "[DONE]") continue;
      let chunk: any;
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }
      const delta = chunk?.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta.length > 0) {
        if (ttftMs === 0) ttftMs = Date.now() - started;
        text += delta;
      }
      if (chunk?.usage) {
        inputTokens = Number(chunk.usage.prompt_tokens ?? inputTokens);
        outputTokens = Number(chunk.usage.completion_tokens ?? outputTokens);
        cachedInputTokens = Number(
          chunk.usage.prompt_tokens_details?.cached_tokens ?? chunk.usage.cached_tokens ?? cachedInputTokens,
        );
      }
      if (opts.budgetUsd !== undefined && opts.inputPerM !== undefined && opts.outputPerM !== undefined) {
        const running =
          ((inputTokens || 0) / 1e6) * opts.inputPerM + (outputTokens / 1e6) * opts.outputPerM;
        if (running > opts.budgetUsd) {
          budgetStopped = true;
          await reader.cancel().catch(() => {});
          break;
        }
      }
    }
    if (budgetStopped) break;
  }

  const totalMs = Date.now() - started;
  const costUsd =
    opts.inputPerM !== undefined && opts.outputPerM !== undefined
      ? (inputTokens / 1e6) * opts.inputPerM + (outputTokens / 1e6) * opts.outputPerM
      : 0;

  return {
    text,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    ttftMs: ttftMs || totalMs,
    totalMs,
    costUsd,
    budgetStopped,
    region: opts.region,
    modelId: opts.modelId,
  };
}
