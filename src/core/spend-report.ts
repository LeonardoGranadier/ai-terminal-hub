import { escapeInvisible } from "./safe-text.js";

// Relatórios de gasto. O /spend lê o registro local (spend_ledger); o `ai-hub spend-report`
// soma os eventos model_call dos arquivos de auditoria de todos os usuários. Os valores são
// estimados pelos preços cadastrados, não são a fatura do provedor.

export interface SpendEntry {
  at: Date;
  user?: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  // null: modelo sem preço cadastrado.
  costUsd: number | null;
}

export interface SpendTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  unpricedCalls: number;
}

export function emptyTotals(): SpendTotals {
  return { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedCalls: 0 };
}

export function addEntry(totals: SpendTotals, entry: SpendEntry): void {
  totals.calls++;
  totals.inputTokens += entry.inputTokens;
  totals.outputTokens += entry.outputTokens;

  if (entry.costUsd === null) {
    totals.unpricedCalls++;
  } else {
    totals.costUsd += entry.costUsd;
  }
}

export function sumSpend(entries: Iterable<SpendEntry>): SpendTotals {
  const totals = emptyTotals();

  for (const entry of entries) {
    addEntry(totals, entry);
  }

  return totals;
}

// Totais por chave, em ordem alfabética da chave.
export function groupSpend(entries: Iterable<SpendEntry>, key: (entry: SpendEntry) => string): [string, SpendTotals][] {
  const groups = new Map<string, SpendTotals>();

  for (const entry of entries) {
    const name = key(entry);
    let totals = groups.get(name);

    if (!totals) {
      totals = emptyTotals();
      groups.set(name, totals);
    }

    addEntry(totals, entry);
  }

  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

// AAAA-MM-DD no horário local.
export function localDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// created_at do SQLite (CURRENT_TIMESTAMP, em UTC, sem fuso no texto).
export function parseLedgerTimestamp(value: string): Date {
  return new Date(`${value.replace(" ", "T")}Z`);
}

export type AuditLineResult =
  | { kind: "entry"; entry: SpendEntry }
  | { kind: "other" }
  | { kind: "invalid" };

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

// Uma linha do JSONL de auditoria. Só model_call interessa; linhas que não são JSON ou com
// campos fora do formato são contadas como inválidas, sem interromper o relatório.
export function parseAuditLine(line: string): AuditLineResult {
  let data: unknown;

  try {
    data = JSON.parse(line);
  } catch {
    return { kind: "invalid" };
  }

  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { kind: "invalid" };
  }

  const record = data as Record<string, unknown>;

  if (record.event !== "model_call") {
    return { kind: "other" };
  }

  const at = typeof record.ts === "string" ? new Date(record.ts) : new Date(NaN);
  const cost = record.costUsd;

  if (
    Number.isNaN(at.getTime()) ||
    typeof record.user !== "string" ||
    typeof record.provider !== "string" ||
    typeof record.model !== "string" ||
    !isCount(record.inputTokens) ||
    !isCount(record.outputTokens) ||
    !(cost === null || isCount(cost))
  ) {
    return { kind: "invalid" };
  }

  return {
    kind: "entry",
    entry: {
      at,
      user: record.user,
      provider: record.provider,
      model: record.model,
      inputTokens: record.inputTokens,
      outputTokens: record.outputTokens,
      costUsd: cost
    }
  };
}

export function formatSpendUSD(value: number): string {
  return `US$ ${value.toFixed(4)}`;
}

// Tabela em texto. Os nomes vêm de arquivos (usuários, modelos): sem controles nem quebras de linha.
export function formatTable(headers: string[], rows: string[][]): string {
  const safe = rows.map(row => row.map(cell => escapeInvisible(cell).replace(/[\t\n]/g, " ")));
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...safe.map(row => row[column].length))
  );
  const line = (cells: string[]) => cells
    .map((cell, column) => column === 0 ? cell.padEnd(widths[column]) : cell.padStart(widths[column]))
    .join("  ")
    .trimEnd();

  return [line(headers), ...safe.map(line)].join("\n");
}

export function totalsRow(name: string, totals: SpendTotals): string[] {
  return [
    name,
    totals.calls.toLocaleString("pt-BR"),
    totals.inputTokens.toLocaleString("pt-BR"),
    totals.outputTokens.toLocaleString("pt-BR"),
    formatSpendUSD(totals.costUsd) + (totals.unpricedCalls > 0 ? ` (+${totals.unpricedCalls} sem preço)` : "")
  ];
}

export const TOTALS_HEADERS = ["chamadas", "entrada", "saída", "custo estimado"];

// Campo de CSV entre aspas. Um texto que começa com = + - @ viraria fórmula na planilha, e
// caracteres de controle mexeriam no terminal de quem imprime o CSV na tela.
export function csvField(value: string | number): string {
  const text = typeof value === "string" ? escapeInvisible(value) : String(value);
  const safe = typeof value === "string" && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll("\"", "\"\"")}"`;
}
