import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { models } from "../src/config/models.js";
import { getModelPricing } from "../src/config/pricing.js";
import { calculateCost } from "../src/core/costs.js";

describe("pricing", () => {
  it("tem preço para o modelo padrão de cada provedor com chave de teste comum", () => {
    for (const provider of ["openai", "anthropic", "gemini", "deepseek"] as const) {
      assert.ok(getModelPricing(provider, models[provider]), `${provider}:${models[provider]} sem preço`);
    }
  });

  it("calcula o custo por milhão de tokens", () => {
    const cost = calculateCost({ provider: "openai", model: "gpt-5.5", inputTokens: 2_000_000, outputTokens: 100_000 });
    assert.ok(cost);
    assert.equal(cost.inputCost, 10);
    assert.equal(cost.outputCost, 3);
    assert.equal(cost.totalCost, 13);
  });

  it("devolve null para modelo sem preço", () => {
    assert.equal(calculateCost({ provider: "grok", model: "x", inputTokens: 1, outputTokens: 1 }), null);
  });
});
