import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { models } from "../src/config/models.js";
import { getModelPricing } from "../src/config/pricing.js";
import { calculateCost, combineCosts, formatCacheShare } from "../src/core/costs.js";

describe("pricing", () => {
  it("tem preço para o modelo padrão de cada provedor", () => {
    for (const provider of ["openai", "anthropic", "gemini", "deepseek", "grok"] as const) {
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
    assert.equal(calculateCost({ provider: "grok", model: "modelo-inexistente", inputTokens: 1, outputTokens: 1 }), null);
  });

  it("soma sessões com mais de um modelo, cada um com o seu preço", () => {
    const openai = { provider: "openai", model: "gpt-5.5", inputTokens: 2_000_000, outputTokens: 100_000 };
    const grok = { provider: "grok", model: "grok-4.7", inputTokens: 1_000, outputTokens: 100 };
    const unknown = { provider: "grok", model: "modelo-inexistente", inputTokens: 1, outputTokens: 1 };

    const { cost, unpriced } = combineCosts([openai, grok, unknown]);
    const expected = calculateCost(openai)!.totalCost + calculateCost(grok)!.totalCost;

    assert.ok(cost);
    assert.ok(Math.abs(cost.totalCost - expected) < 1e-12);
    assert.deepEqual(unpriced, ["grok/modelo-inexistente"]);
    assert.deepEqual(combineCosts([unknown]), { cost: null, unpriced: ["grok/modelo-inexistente"] });
  });

  it("mostra a parte da entrada que veio do cache", () => {
    assert.equal(formatCacheShare(720, 1_000), " (72% do cache)");
    assert.equal(formatCacheShare(0, 1_000), "");
    assert.equal(formatCacheShare(null, 0), "");
  });
});
