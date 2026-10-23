import { db } from "./connection.js";
import { calculateCost } from "../core/costs.js";
import type { TokenUsage } from "../providers/types.js";

// Registra o custo de uma chamada ao modelo (null: modelo sem preço cadastrado).
export function recordSpend(provider: string, model: string, usage: TokenUsage): number | null {
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  const cost = calculateCost({
    provider,
    model,
    inputTokens,
    outputTokens,
    cachedInputTokens: usage.cachedInputTokens ?? 0,
    cacheWriteTokens: usage.cacheWriteTokens ?? 0
  });

  db.prepare(`
    INSERT INTO spend_ledger (provider, model, input_tokens, output_tokens, cost_usd)
    VALUES (?, ?, ?, ?, ?)
  `).run(provider, model, inputTokens, outputTokens, cost?.totalCost ?? null);

  return cost?.totalCost ?? null;
}

// Gasto desde o instante indicado (formato do CURRENT_TIMESTAMP, em UTC).
export function spentSince(cutoff: string): number {
  const row = db.prepare(
    "SELECT COALESCE(SUM(cost_usd), 0) AS total FROM spend_ledger WHERE created_at >= ?"
  ).get(cutoff) as { total: number };

  return row.total;
}
