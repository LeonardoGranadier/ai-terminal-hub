import type { CostLimits } from "../config/policy.js";

// Limites de gasto da política da empresa. O gasto vem do registro de gastos local
// (spend_ledger), estimado pelos preços cadastrados; o dia e o mês seguem o horário local.

export type CostLimitKind = keyof CostLimits;

export interface CostLimitHit {
  kind: CostLimitKind;
  spent: number;
  limit: number;
}

const LABELS: Record<CostLimitKind, string> = {
  dailyUsd: "diário",
  monthlyUsd: "mensal",
  taskUsd: "por tarefa"
};

// Um instante no formato do CURRENT_TIMESTAMP (UTC), para comparar com created_at.
export function sqliteTimestamp(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

// Início do dia e do mês no horário local, no formato do CURRENT_TIMESTAMP (UTC).
export function periodStarts(now = new Date()): { day: string; month: string } {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);

  const month = new Date(day);
  month.setDate(1);

  return { day: sqliteTimestamp(day), month: sqliteTimestamp(month) };
}

// Primeiro limite atingido, ou null. taskSpent: gasto da tarefa em andamento (0 fora dela).
export function checkCostLimits(
  limits: CostLimits,
  spentSince: (cutoff: string) => number,
  taskSpent = 0,
  now = new Date()
): CostLimitHit | null {
  const periods = periodStarts(now);
  const spent: Record<CostLimitKind, () => number> = {
    dailyUsd: () => spentSince(periods.day),
    monthlyUsd: () => spentSince(periods.month),
    taskUsd: () => taskSpent
  };

  for (const kind of ["taskUsd", "dailyUsd", "monthlyUsd"] as const) {
    const limit = limits[kind];

    if (limit === undefined) {
      continue;
    }

    const value = spent[kind]();

    if (value >= limit) {
      return { kind, spent: value, limit };
    }
  }

  return null;
}

// Centavos para valores comuns; limites menores que isso não podem aparecer como "0.00".
function usd(value: number): string {
  return value >= 0.01 || value === 0 ? value.toFixed(2) : String(Number(value.toPrecision(2)));
}

export function formatShortUSD(value: number): string {
  return `US$ ${usd(value)}`;
}

export function describeCostLimit(hit: CostLimitHit): string {
  const when = hit.kind === "dailyUsd"
    ? " O gasto do dia volta a zero amanhã."
    : hit.kind === "monthlyUsd"
      ? " O gasto do mês volta a zero no próximo mês."
      : "";

  return `Limite de custo ${LABELS[hit.kind]} da política da empresa atingido: ` +
    `US$ ${hit.spent.toFixed(4)} de US$ ${usd(hit.limit)}.${when}`;
}

export function formatCostLimits(limits: CostLimits): string {
  return (Object.entries(limits) as [CostLimitKind, number][])
    .map(([kind, value]) => `US$ ${usd(value)} ${LABELS[kind]}`)
    .join(", ");
}
