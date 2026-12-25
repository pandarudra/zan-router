import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeCatalog } from "../src/catalog.ts";

test("prices arrive as numbers or as {status, value} and both are read", () => {
  const raw = [
    {
      name: "Nemotron 3.5 Super VL",
      vendor: "nvidia",
      type: "image2text",
      size_b: 121,
      quality: 70,
      flavors: [
        {
          model_id: "nvidia/Nemotron-3.5-Super-VL",
          context_window_k: 1024,
          input_price_per_million_tokens: { status: "available", value: 0.3 },
          input_cached_price_per_million_tokens: 0.06,
          output_price_per_million_tokens: 0.9,
          regions: [{ name: "us-north1", country_code: "US" }],
          use_cases: ["function_calling", "image"],
          tokens_per_second: 282,
        },
      ],
    },
  ];
  const [entry] = normalizeCatalog(raw);
  assert.equal(entry.id, "nvidia/Nemotron-3.5-Super-VL");
  assert.equal(entry.kind, "image2text");
  assert.equal(entry.inputPerM, 0.3);
  assert.equal(entry.cachedInputPerM, 0.06);
  assert.equal(entry.outputPerM, 0.9);
  assert.deepEqual(entry.regions, ["us-north1"]);
  assert.equal(entry.contextK, 1024);
  assert.ok(entry.useCases.includes("function_calling"));
});

test("deprecated flavors are dropped and junk does not throw", () => {
  const raw = [
    { name: "old", flavors: [{ model_id: "old/model", deprecated: true }] },
    { name: "no id", flavors: [{}] },
    { name: "fine", type: "text2text", flavors: [{ model_id: "fine/model", input_price_per_million_tokens: null }] },
  ];
  const entries = normalizeCatalog(raw);
  assert.deepEqual(entries.map((e) => e.id), ["fine/model"]);
  assert.equal(entries[0].inputPerM, 0);
});
