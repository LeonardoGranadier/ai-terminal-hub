import { db } from "./connection.js";
import { calculateCost } from "../core/costs.js";
import { parseLedgerTimestamp, type SpendEntry } from "../core/spend-report.js";
import type { TokenUsage } from "../providers/types.js";

// Custo estimado de uma chamada ao modelo (null: modelo sem preço cadastrado).
export function estimateSpend(provider: string, model: string, usage: TokenUsage): number | null {
  const cost = calculateCost({
    provider,
    model,
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cachedInputTokens: usage.cachedInputTokens ?? 0,
    cacheWriteTokens: usage.cacheWriteTokens ?? 0
  });

  return cost?.totalCost ?? null;
}

// Registra o custo de uma chamada ao modelo (null: modelo sem preço cadastrado).
export function recordSpend(provider: string, model: string, usage: TokenUsage): number | null {
  const cost = estimateSpend(provider, model, usage);

  db.prepare(`
    INSERT INTO spend_ledger (provider, model, input_tokens, output_tokens, cost_usd)
    VALUES (?, ?, ?, ?, ?)
  `).run(provider, model, usage.inputTokens ?? 0, usage.outputTokens ?? 0, cost);

  return cost;
}

// Gasto desde o instante indicado (formato do CURRENT_TIMESTAMP, em UTC).
export function spentSince(cutoff: string): number {
  const row = db.prepare(
    "SELECT COALESCE(SUM(cost_usd), 0) AS total FROM spend_ledger WHERE created_at >= ?"
  ).get(cutoff) as { total: number };

  return row.total;
}

interface LedgerRow {
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
  created_at: string;
}

// Chamadas desde o instante indicado, para o /spend.
export function spendEntriesSince(cutoff: string): SpendEntry[] {
  const rows = db.prepare(`
    SELECT provider, model, input_tokens, output_tokens, cost_usd, created_at
    FROM spend_ledger
    WHERE created_at >= ?
    ORDER BY id
  `).all(cutoff) as unknown as LedgerRow[];

  return rows.map(row => ({
    at: parseLedgerTimestamp(row.created_at),
    provider: row.provider,
    model: row.model,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    costUsd: row.cost_usd
  }));
}
