import chalk from "chalk";
import type { CostLimits } from "../config/policy.js";
import { formatShortUSD, sqliteTimestamp } from "../core/cost-limits.js";
import { stdout } from "node:process";
import { formatPanel, type PanelRow } from "./approval-view.js";
import { asciiMode } from "./theme.js";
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
const BAR_WIDTH = 10;

// "████░░░░░░ 37% de US$ 1.00 (limite diário)", ou nada sem limite.
export function limitUse(label: string, spent: number, limit: number | undefined, ascii = asciiMode): string {
  if (limit === undefined) {
    return "";
  }

  const ratio = Math.min(spent / limit, 1);
  const filled = Math.round(ratio * BAR_WIDTH);
  const [full, empty] = ascii ? ["#", "-"] : ["█", "░"];
  const bar = full.repeat(filled) + empty.repeat(BAR_WIDTH - filled);

  return `${bar} ${Math.floor((spent / limit) * 100)}% de ${formatShortUSD(limit)} (limite ${label})`;
}

// O /spend: gasto de hoje e do mês, uso dos limites, por modelo no mês e por dia.
export function spendReport(
  limits: CostLimits,
  entriesSince: (cutoff: string) => SpendEntry[] = spendEntriesSince,
  now = new Date(),
  columns = stdout.columns ?? 80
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

  const total = (gutter: string, value: number, use: string): PanelRow[] => [
    { gutter, gutterPaint: chalk.gray, text: formatSpendUSD(value), paint: chalk.bold },
    ...(use ? [{ gutter: "", text: use, paint: chalk.gray }] : [])
  ];
  const table = (text: string): PanelRow[] => text.split("\n").map((line, index) => ({
    text: line,
    span: true,
    paint: index === 0 ? chalk.gray : undefined
  }));

  const rows: PanelRow[] = [
    ...total("Hoje", todayTotals.costUsd, limitUse("diário", todayTotals.costUsd, limits.dailyUsd)),
    ...total("Este mês", monthTotals.costUsd, limitUse("mensal", monthTotals.costUsd, limits.monthlyUsd))
  ];

  if (limits.taskUsd !== undefined) {
    rows.push({ gutter: "Por tarefa", gutterPaint: chalk.gray, text: `limite de ${formatShortUSD(limits.taskUsd)}` });
  }

  if (monthEntries.length === 0) {
    rows.push({ text: "" }, { text: "Nenhuma chamada ao modelo registrada neste mês.", paint: chalk.gray, span: true });
  } else {
    rows.push(
      { text: "" },
      { text: "Este mês, por modelo", paint: chalk.bold, span: true },
      ...table(formatTable(
        ["modelo", ...TOTALS_HEADERS],
        groupSpend(monthEntries, entry => `${entry.provider}/${entry.model}`).map(([name, totals]) => totalsRow(name, totals))
      ))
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

  rows.push(
    { text: "" },
    { text: `Últimos ${DAYS} dias`, paint: chalk.bold, span: true },
    ...table(formatTable(["dia", ...TOTALS_HEADERS], days))
  );

  if (monthTotals.unpricedCalls > 0) {
    rows.push({ text: "" }, {
      text: `${monthTotals.unpricedCalls} chamada(s) neste mês sem preço cadastrado, fora dos totais.`,
      paint: chalk.yellow,
      span: true
    });
  }

  rows.push(
    { text: "" },
    { text: "Todas as conversas, inclusive as apagadas. Estimativa pelos preços cadastrados.", paint: chalk.gray, span: true }
  );

  return `\n${formatPanel({ title: "Gastos", rows }, columns)}\n`;
}
