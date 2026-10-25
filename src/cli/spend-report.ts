import { createReadStream, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  csvField,
  formatSpendUSD,
  formatTable,
  groupSpend,
  localDay,
  parseAuditLine,
  sumSpend,
  totalsRow,
  TOTALS_HEADERS,
  type SpendEntry
} from "../core/spend-report.js";

// `ai-hub spend-report`: para quem administra. Soma os eventos model_call dos arquivos de
// auditoria (um por usuário, com {user} no caminho, ou um só) por usuário, dia e modelo.
// Não abre a CLI, não lê o banco local nem cria configuração.

export const SPEND_REPORT_USAGE = [
  "Uso: ai-hub spend-report <arquivo.jsonl | pasta>... [--from AAAA-MM-DD] [--to AAAA-MM-DD] [--csv]",
  "",
  "Soma o custo estimado das chamadas ao modelo registradas na auditoria (eventos model_call).",
  "Uma pasta inclui os arquivos .jsonl dentro dela. As datas seguem o horário local e incluem",
  "os dois dias. Com --csv, imprime uma linha por usuário, dia e modelo, para planilhas."
].join("\n");

export interface SpendReportOptions {
  paths: string[];
  from?: string;
  to?: string;
  csv: boolean;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: string): boolean {
  if (!DATE.test(value)) {
    return false;
  }

  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

// Opções do comando, ou a mensagem de erro.
export function parseSpendReportArgs(args: string[]): SpendReportOptions | string {
  const options: SpendReportOptions = { paths: [], csv: false };

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];

    if (arg === "--csv") {
      options.csv = true;
    } else if (arg === "--from" || arg === "--to") {
      const value = args[++index];

      if (value === undefined || !validDate(value)) {
        return `${arg} espera uma data no formato AAAA-MM-DD.`;
      }

      options[arg === "--from" ? "from" : "to"] = value;
    } else if (arg.startsWith("--")) {
      return `Opção desconhecida: ${arg}.`;
    } else {
      options.paths.push(arg);
    }
  }

  if (options.paths.length === 0) {
    return "Indique pelo menos um arquivo ou pasta de auditoria.";
  }

  if (options.from && options.to && options.from > options.to) {
    return "--from deve ser uma data anterior ou igual a --to.";
  }

  return options;
}

// Arquivos a ler: os indicados e os .jsonl das pastas indicadas (sem descer em subpastas).
export function auditFiles(paths: string[]): string[] {
  const files: string[] = [];

  for (const path of paths) {
    let isDirectory: boolean;

    try {
      isDirectory = statSync(path).isDirectory();
    } catch {
      throw new Error(`Arquivo ou pasta não encontrado: ${path}`);
    }

    if (!isDirectory) {
      files.push(path);
      continue;
    }

    const inside = readdirSync(path, { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith(".jsonl"))
      .map(entry => join(path, entry.name))
      .sort();

    if (inside.length === 0) {
      throw new Error(`Nenhum arquivo .jsonl em ${path}`);
    }

    files.push(...inside);
  }

  return files;
}

export interface AuditSpend {
  entries: SpendEntry[];
  invalidLines: number;
  otherEvents: number;
}

// Lê linha a linha: arquivos de auditoria podem ser grandes. Guarda só os model_call do período.
export async function readAuditSpend(files: string[], from?: string, to?: string): Promise<AuditSpend> {
  const result: AuditSpend = { entries: [], invalidLines: 0, otherEvents: 0 };

  for (const file of files) {
    const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });

    for await (const line of lines) {
      if (!line.trim()) {
        continue;
      }

      const parsed = parseAuditLine(line);

      if (parsed.kind === "invalid") {
        result.invalidLines++;
      } else if (parsed.kind === "other") {
        result.otherEvents++;
      } else {
        const day = localDay(parsed.entry.at);

        if ((!from || day >= from) && (!to || day <= to)) {
          result.entries.push(parsed.entry);
        }
      }
    }
  }

  return result;
}

const userOf = (entry: SpendEntry) => entry.user ?? "?";

// Uma linha por usuário, dia e modelo.
export function spendCsv(entries: SpendEntry[]): string {
  const header = ["user", "day", "provider", "model", "calls", "input_tokens", "output_tokens", "cost_usd", "unpriced_calls"];
  const groups = groupSpend(entries, entry =>
    JSON.stringify([userOf(entry), localDay(entry.at), entry.provider, entry.model])
  );

  const rows = groups.map(([key, totals]) => {
    const [user, day, provider, model] = JSON.parse(key) as string[];
    return [user, day, provider, model, totals.calls, totals.inputTokens, totals.outputTokens, totals.costUsd.toFixed(6), totals.unpricedCalls]
      .map(csvField)
      .join(",");
  });

  return [header.join(","), ...rows].join("\n") + "\n";
}

export function formatSpendReport(spend: AuditSpend, files: number, options: SpendReportOptions): string {
  const period = options.from || options.to
    ? `${options.from ?? "início"} a ${options.to ?? "hoje"}`
    : "todo o registro";
  const total = sumSpend(spend.entries);
  const lines = [
    "AI TERMINAL HUB — RELATÓRIO DE GASTOS",
    `${files} arquivo(s) de auditoria · período: ${period} (horário local)`,
    "Estimativa pelos preços cadastrados em cada máquina, não é a fatura do provedor.",
    ""
  ];

  if (spend.entries.length === 0) {
    lines.push("Nenhuma chamada ao modelo no período.");

    if (spend.otherEvents > 0 && !options.from && !options.to) {
      lines.push("Os arquivos têm outros eventos: podem ser de uma versão que ainda não registrava o custo de cada chamada (model_call).");
    }
  } else {
    const section = (title: string, column: string, key: (entry: SpendEntry) => string) => [
      title,
      formatTable([column, ...TOTALS_HEADERS], groupSpend(spend.entries, key).map(([name, totals]) => totalsRow(name, totals))),
      ""
    ];

    lines.push(
      `Total: ${formatSpendUSD(total.costUsd)} em ${total.calls.toLocaleString("pt-BR")} chamada(s)`,
      "",
      ...section("Por usuário", "usuário", userOf),
      ...section("Por dia", "dia", entry => localDay(entry.at)),
      ...section("Por modelo", "modelo", entry => `${entry.provider}/${entry.model}`)
    );

    if (total.unpricedCalls > 0) {
      lines.push(`${total.unpricedCalls} chamada(s) de modelos sem preço cadastrado, fora dos totais.`);
    }
  }

  if (spend.invalidLines > 0) {
    lines.push(`${spend.invalidLines} linha(s) ignorada(s) por não estarem no formato da auditoria.`);
  }

  return lines.join("\n").trimEnd() + "\n";
}

// Código de saída: 0 com o relatório, 1 com erro de uso ou de leitura.
export async function runSpendReport(args: string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(SPEND_REPORT_USAGE);
    return 0;
  }

  const options = parseSpendReportArgs(args);

  if (typeof options === "string") {
    console.error(`${options}\n\n${SPEND_REPORT_USAGE}`);
    return 1;
  }

  try {
    const files = auditFiles(options.paths);
    const spend = await readAuditSpend(files, options.from, options.to);

    process.stdout.write(options.csv ? spendCsv(spend.entries) : formatSpendReport(spend, files.length, options));

    if (options.csv && spend.invalidLines > 0) {
      console.error(`${spend.invalidLines} linha(s) ignorada(s) por não estarem no formato da auditoria.`);
    }

    return 0;
  } catch (error) {
    console.error(`Não foi possível gerar o relatório: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
