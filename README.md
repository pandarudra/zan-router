# zan-router

A cost- and latency-aware router for AI jobs on [Nebius Token Factory](https://tokenfactory.nebius.com).

Give it a job with a budget and a latency target. It picks which of Token Factory's public models should run it, calls the model directly, enforces the budget, falls back when a model or region fails, and records what the call actually cost.

Early work in progress. The registry and the routing policy work today and are tested; the queue integration, the dashboard and the eval set are next.

## What this builds on

The scheduling model comes from [Zan](https://github.com/pandarudra/Zan), a decentralized compute marketplace I co-built with [@uk-2149](https://github.com/uk-2149) and [@Sambit-Kumar-Mohanty-26](https://github.com/Sambit-Kumar-Mohanty-26): clients submit work, a queue holds it, workers claim and run it, and usage is metered.

That project schedules GPU jobs. This one schedules inference calls, and the new problem is which model in which region should serve a given job. None of Zan's code is copied here; the link is the idea and the job model, and the files in this repo are new.

## Why it exists

Token Factory serves 17 public models, and they are not close in price. As of December 2026, per million tokens:

| Model | In | Out | Region |
| --- | --- | --- | --- |
| `nvidia/Nemotron-3_5-Lightning` | $0.06 | $0.24 | eu-north1 |
| `Qwen/Qwen3-30B-A3B-Instruct-2507` | $0.10 | $0.30 | eu-north1 |
| `zai-org/GLM-5.3-Flash` | $0.15 | $0.50 | us-north1 |
| `nvidia/Nemotron-3.5-Super-VL` | $0.30 | $0.90 | us-north1 |
| `deepseek-ai/DeepSeek-V4-Pro-0813` | $1.32 | $3.96 | uk-south1 |
| `moonshotai/Kimi-K3` | $3.00 | $15.00 | eu-west2 |

Output price spans about 60x from cheapest to dearest, and every model lives in a different region, so latency differs by model even for identical work. Most applications solve this by picking one model and living with it. This routes per job instead, and meters the result so the saving is measured rather than assumed.

## How it decides

A job is a small declarative spec:

```json
{
  "task": "summarise this thread",
  "inputChars": 8000,
  "maxOutputTokens": 500,
  "quality": "cheapest_that_passes",
  "constraints": { "maxUsd": 0.002, "p95Ms": 4000, "requireTools": false }
}
```

The pipeline:

1. **Hard filter.** Modality (vision or text), tool calling, context window, and a pre-flight cost estimate against the budget. Anything that fails is dropped with a reason attached.
2. **Estimate.** Cost from the token estimate and the live price table; latency from an EWMA table of time to first token and tokens per second, measured per model and region by this router's own calls.
3. **Score.** `cost + usdPerSecondWaiting × latency`. A slightly pricier model wins when it is enough faster; a cheaper one wins when the latency difference is not worth paying for. The weight is a single number you can set.
4. **Choose and fall back.** Lowest score wins. If that model rate limits, errors or times out, the next eligible candidate runs instead.
5. **Meter.** Every call is recorded with tokens, region, time to first token and priced cost.

A model slower than the job's latency target is still usable, but only as a last resort, and the decision says so.

## Quick start

Needs Node 22.6 or newer (it runs TypeScript directly).

```sh
git clone https://github.com/pandarudra/zan-router
cd zan-router
npm test
node --experimental-strip-types src/cli.ts catalog
```

Routing does not need an API key:

```sh
node --experimental-strip-types src/cli.ts route --chars 8000 --out 500
```

```
chosen nvidia/Nemotron-3_5-Lightning in eu-north1: est 2000 in / 500 out, $0.00024, 2292ms
  ok nvidia/Nemotron-3_5-Lightning @ eu-north1 $0.00024 2292ms
  ok zai-org/GLM-5.3-Flash @ us-north1 $0.00055 2133ms
  ok reflection/beam @ us-north1 $0.001 1518ms
```

Running a job needs a Token Factory key:

```sh
export NEBIUS_API_KEY=...
node --experimental-strip-types src/cli.ts run --chars 8000 --out 500 --max-usd 0.001
```

Vision and tool-calling jobs:

```sh
node --experimental-strip-types src/cli.ts route --chars 3000 --out 600 --vision --tools
```

## Layout

```
src/catalog.ts   fetch and normalise the live models_info feed
src/pricing.ts   token estimates and per-call cost
src/latency.ts   EWMA latency table per model and region
src/router.ts    the policy: filter, score, choose, fall back
src/nebius.ts    one streaming call to Token Factory, with measured TTFT
src/ledger.ts    append-only usage ledger
src/cli.ts       catalog / route / run
test/            13 tests over the policy, pricing and feed parsing
```

## What is not here yet

- Queue integration, so jobs arrive from BullMQ instead of the CLI.
- A dashboard showing the route trace and spend against a single-model baseline.
- An eval set, because "the cheap model was good enough" is a claim that needs a measured pass rate behind it.

## Licence

MIT.
