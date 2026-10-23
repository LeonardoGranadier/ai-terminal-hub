import assert from "node:assert/strict";
import { describe, it } from "node:test";

process.env.AI_HUB_DB_PATH = ":memory:";

const { checkCostLimits, describeCostLimit, formatCostLimits, periodStarts } = await import("../src/core/cost-limits.js");
const { recordSpend, spentSince } = await import("../src/database/spend.js");
const { parsePolicy, mergePolicies } = await import("../src/config/policy.js");
const { db } = await import("../src/database/connection.js");

describe("limites de custo", () => {
  it("dia e mês começam no horário local", () => {
    const now = new Date(2026, 9, 23, 15, 30);
    const day = new Date(2026, 9, 23, 0, 0);
    const month = new Date(2026, 9, 1, 0, 0);
    const sqlite = (date: Date) => date.toISOString().replace("T", " ").slice(0, 19);

    assert.deepEqual(periodStarts(now), { day: sqlite(day), month: sqlite(month) });
  });

  it("verifica tarefa, dia e mês; abaixo do limite, libera", () => {
    const now = new Date(2026, 9, 23, 15, 30);
    const { day, month } = periodStarts(now);
    const spent = (cutoff: string) => cutoff === day ? 0.8 : cutoff === month ? 4 : 0;

    assert.equal(checkCostLimits({ dailyUsd: 1, monthlyUsd: 5, taskUsd: 0.5 }, spent, 0.1, now), null);
    assert.deepEqual(checkCostLimits({ dailyUsd: 0.8 }, spent, 0, now), { kind: "dailyUsd", spent: 0.8, limit: 0.8 });
    assert.deepEqual(checkCostLimits({ monthlyUsd: 3, dailyUsd: 10 }, spent, 0, now), { kind: "monthlyUsd", spent: 4, limit: 3 });
    assert.deepEqual(checkCostLimits({ taskUsd: 0.05, dailyUsd: 0.1 }, spent, 0.06, now)?.kind, "taskUsd");

    assert.match(describeCostLimit({ kind: "dailyUsd", spent: 0.8, limit: 0.8 }), /diário .*US\$ 0\.8000 de US\$ 0\.80.*amanhã/);
    assert.equal(formatCostLimits({ dailyUsd: 2, taskUsd: 0.5 }), "US$ 2.00 diário, US$ 0.50 por tarefa");
    assert.equal(formatCostLimits({ taskUsd: 0.005 }), "US$ 0.005 por tarefa");
  });

  it("registro de gastos: custo estimado pelo preço, null sem preço, e não depende das conversas", () => {
    const cost = recordSpend("deepseek", "deepseek-flash", { inputTokens: 1_000_000, outputTokens: 0, totalTokens: 1_000_000 });
    assert.ok(cost !== null && cost > 0);
    assert.equal(recordSpend("deepseek", "modelo-sem-preco", { inputTokens: 1000, outputTokens: 10, totalTokens: 1010 }), null);

    const before = spentSince("2000-01-01 00:00:00");
    assert.ok(Math.abs(before - cost) < 1e-9);

    // Apagar conversas (como o /delete faz) não zera o gasto.
    db.exec("DELETE FROM sessions");
    assert.equal(spentSince("2000-01-01 00:00:00"), before);
    assert.equal(spentSince("2999-01-01 00:00:00"), 0);
  });

  it("política: valores positivos, chaves conhecidas e o menor limite vence", () => {
    for (const [value, message] of [
      [{}, /pelo menos um limite/],
      [{ dailyUSD: 1 }, /limite desconhecido/],
      [{ dailyUsd: 0 }, /maior que zero/],
      [{ dailyUsd: "5" }, /maior que zero/]
    ] as [unknown, RegExp][]) {
      assert.throws(() => parsePolicy(JSON.stringify({ costLimits: value }), "p.json"), message, JSON.stringify(value));
    }

    assert.deepEqual(mergePolicies([
      parsePolicy(JSON.stringify({ costLimits: { dailyUsd: 10, taskUsd: 1 } }), "a.json"),
      parsePolicy(JSON.stringify({ costLimits: { dailyUsd: 5, monthlyUsd: 50 } }), "b.json")
    ]).costLimits, { dailyUsd: 5, taskUsd: 1, monthlyUsd: 50 });
  });
});
