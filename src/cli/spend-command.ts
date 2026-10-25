import chalk from "chalk";
import type { CostLimits } from "../config/policy.js";
import { sqliteTimestamp } from "../core/cost-limits.js";
import {
  emptyTotals,
  formatSpendUSD,
  formatTable,
  groupSpend,
  localDay,
  sumSpend,
  totalsRow,
  TOTALS_HEADERS,
  type SpendEntry
} from "../core/spend-report.js";
import { spendEntriesSince } from "../database/spend.js";

const DAYS = 7;

// "· limite diário US$ 1.00 (37%)", ou nada sem limite.
function limitUse(label: string, spent: number, limit: number | undefined): string {
  if (limit === undefined) {
    return "";
  }

  return ` · limite ${label} ${formatSpendUSD(limit)} (${Math.floor((spent / limit) * 100)}%)`;
}

// Texto do /spend: gasto de hoje e do mês, uso dos limites, por modelo no mês e por dia.
export function spendReport(
  limits: CostLimits,
  entriesSince: (cutoff: string) => SpendEntry[] = spendEntriesSince,
  now = new Date()
): string {
  const monthStart = new Date(now);
  monthStart.setHours(0, 0, 0, 0);
  monthStart.setDate(1);

  const firstDay = new Date(now);
  firstDay.setHours(0, 0, 0, 0);
  firstDay.setDate(firstDay.getDate() - (DAYS - 1));

  // Uma consulta cobre o mês e os últimos dias, que podem começar no mês anterior.
  const entries = entriesSince(sqliteTimestamp(firstDay < monthStart ? firstDay : monthStart));
  const today = localDay(now);
  const month = today.slice(0, 7);
  const monthEntries = entries.filter(entry => localDay(entry.at).startsWith(month));
  const todayTotals = sumSpend(entries.filter(entry => localDay(entry.at) === today));
  const monthTotals = sumSpend(monthEntries);

  const lines = [
    "",
    chalk.cyan("AI TERMINAL HUB — GASTOS"),
    chalk.gray("Todas as conversas, inclusive as apagadas. Estimativa pelos preços cadastrados."),
    "",
    `Hoje:      ${formatSpendUSD(todayTotals.costUsd)}${limitUse("diário", todayTotals.costUsd, limits.dailyUsd)}`,
    `Este mês:  ${formatSpendUSD(monthTotals.costUsd)}${limitUse("mensal", monthTotals.costUsd, limits.monthlyUsd)}`
  ];

  if (limits.taskUsd !== undefined) {
    lines.push(`Por tarefa: limite de ${formatSpendUSD(limits.taskUsd)}`);
  }

  if (monthEntries.length === 0) {
    lines.push("", chalk.gray("Nenhuma chamada ao modelo registrada neste mês."));
  } else {
    lines.push(
      "",
      chalk.bold("Este mês, por modelo"),
      formatTable(
        ["modelo", ...TOTALS_HEADERS],
        groupSpend(monthEntries, entry => `${entry.provider}/${entry.model}`).map(([name, totals]) => totalsRow(name, totals))
      )
    );
  }

  const byDay = new Map(groupSpend(entries, entry => localDay(entry.at)));
  const days: string[][] = [];

  for (let offset = 0; offset < DAYS; offset++) {
    const day = new Date(firstDay);
    day.setDate(firstDay.getDate() + offset);
    const key = localDay(day);
    days.push(totalsRow(key, byDay.get(key) ?? emptyTotals()));
  }

  lines.push("", chalk.bold(`Últimos ${DAYS} dias`), formatTable(["dia", ...TOTALS_HEADERS], days));

  if (monthTotals.unpricedCalls > 0) {
    lines.push("", chalk.yellow(`${monthTotals.unpricedCalls} chamada(s) neste mês sem preço cadastrado, fora dos totais.`));
  }

  lines.push("");
  return lines.join("\n");
}
