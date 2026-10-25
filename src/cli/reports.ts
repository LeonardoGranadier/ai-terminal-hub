import chalk from "chalk";
import { calculateCost, combineCosts, formatCacheShare, formatUSD, type CostInput } from "../core/costs.js";
import { formatTable } from "../core/spend-report.js";
import type { GlobalStats, ModelStats, ProviderStats } from "../database/stats.js";
import type { UsageSummary } from "../database/usage.js";
import { formatPanel, type PanelRow } from "./approval-view.js";
import { HELP_INTRO, HELP_SECTIONS } from "./commands.js";
import type { McpServerPolicy } from "../config/policy.js";
import type { McpChange, McpServerStatus, McpTool } from "../mcp/manager.js";
import { escapeInvisible } from "../core/safe-text.js";

// Telas dos comandos de ajuda e consumo (/help, /stats, /usage, /costs) no mesmo painel das
// aprovações. Só formatação: os dados chegam prontos de quem chama.

const number = (value: number) => value.toLocaleString("pt-BR");
const blank: PanelRow = { text: "" };
const heading = (text: string): PanelRow => ({ text, paint: chalk.bold, span: true });
const note = (text: string): PanelRow => ({ text, paint: chalk.gray, span: true });
const warning = (text: string): PanelRow => ({ text, paint: chalk.yellow, span: true });
const table = (text: string): PanelRow[] => text.split("\n").map((line, index) => ({
  text: line,
  span: true,
  paint: index === 0 ? chalk.gray : undefined
}));

export function formatHelp(columns: number): string {
  const rows: PanelRow[] = HELP_INTRO.map(note);

  for (const section of HELP_SECTIONS) {
    rows.push(blank, { gutter: section.title, gutterPaint: chalk.bold, text: "" });
    rows.push(...section.commands.map(([command, description]) => ({
      gutter: command,
      gutterPaint: chalk.cyan,
      text: description
    })));
  }

  return formatPanel({ title: "Ajuda", rows }, columns);
}

export function formatStats(global: GlobalStats, providers: ProviderStats[], models: ModelStats[], columns: number): string {
  const rows: PanelRow[] = [
    { gutter: "Conversas", text: number(global.sessions) },
    { gutter: "Requisições", text: number(global.requests) },
    { gutter: "Entrada", text: `${number(global.input_tokens)} tokens` },
    { gutter: "Saída", text: `${number(global.output_tokens)} tokens` },
    { gutter: "Total", gutterPaint: chalk.bold, text: `${number(global.total_tokens)} tokens`, paint: chalk.green }
  ].map(row => ({ gutterPaint: chalk.gray, ...row }));

  if (providers.length === 0) {
    rows.push(blank, note("Nenhum consumo registrado."));
  } else {
    rows.push(
      blank,
      heading("Por provedor"),
      ...table(formatTable(
        ["provedor", "requisições", "tokens"],
        providers.map(item => [item.provider, number(item.requests), number(item.total_tokens)])
      )),
      blank,
      heading("Por modelo"),
      ...table(formatTable(
        ["modelo", "requisições", "tokens"],
        models.map(item => [`${item.provider}/${item.model}`, number(item.requests), number(item.total_tokens)])
      ))
    );
  }

  return formatPanel({ title: "Estatísticas", rows }, columns);
}

export function formatUsage(sessionId: number, model: string, usage: UsageSummary, columns: number): string {
  const rows: PanelRow[] = [
    { gutter: "Modelo", text: model },
    { gutter: "Requisições", text: `${number(usage.requests)} (${number(usage.measured_requests)} com métricas)` },
    { gutter: "Entrada", text: `${number(usage.input_tokens)} tokens${formatCacheShare(usage.cached_input_tokens, usage.input_tokens)}` },
    ...(usage.cache_write_tokens > 0 ? [{ gutter: "", text: `${number(usage.cache_write_tokens)} gravados em cache`, paint: chalk.gray }] : []),
    { gutter: "Saída", text: `${number(usage.output_tokens)} tokens` },
    { gutter: "Total", gutterPaint: chalk.bold, text: `${number(usage.total_tokens)} tokens`, paint: chalk.green }
  ].map(row => ({ gutterPaint: chalk.gray, ...row }));

  if (usage.measured_requests < usage.requests) {
    rows.push(blank, warning("Algumas requisições não possuem métricas completas."));
  }

  return formatPanel({ title: `Consumo da conversa #${sessionId}`, rows }, columns);
}

// Custo por modelo da conversa (cada um com o seu preço) e o total; null se nenhum tem preço.
export function formatCosts(sessionId: number, inputs: CostInput[], incomplete: boolean, columns: number): string | null {
  const { cost, unpriced } = combineCosts(inputs);

  if (!cost) {
    return null;
  }

  const rows: PanelRow[] = [
    ...table(formatTable(
      ["modelo", "entrada", "saída", "custo"],
      inputs.map(input => {
        const part = calculateCost(input);
        return [
          `${input.provider}/${input.model}`,
          number(input.inputTokens) + formatCacheShare(input.cachedInputTokens, input.inputTokens),
          number(input.outputTokens),
          part ? formatUSD(part.totalCost) : "sem preço"
        ];
      })
    )),
    blank,
    { gutter: "Entrada", gutterPaint: chalk.gray, text: formatUSD(cost.inputCost) },
    { gutter: "Saída", gutterPaint: chalk.gray, text: formatUSD(cost.outputCost) },
    { gutter: "Total", gutterPaint: chalk.bold, text: formatUSD(cost.totalCost), paint: chalk.green }
  ];

  if (cost.costWithoutCache - cost.totalCost > 0) {
    rows.push({
      gutter: "Sem cache",
      gutterPaint: chalk.gray,
      text: `${formatUSD(cost.costWithoutCache)} (economia de ${Math.round((1 - cost.totalCost / cost.costWithoutCache) * 100)}%)`,
      paint: chalk.gray
    });
  }

  rows.push(blank, note("Estimativa baseada nos preços configurados."));

  if (unpriced.length > 0) {
    rows.push(warning(`Fora do total, sem preço configurado: ${unpriced.join(", ")}.`));
  }

  if (incomplete) {
    rows.push(warning("Atenção: existem registros sem métricas completas."));
  }

  return formatPanel({ title: `Custos da conversa #${sessionId}`, rows }, columns);
}

export interface McpOverview {
  servers: Record<string, McpServerPolicy>;
  status: McpServerStatus[];
  tools: McpTool[];
  errors: { server: string; message: string }[];
  changes: McpChange[];
}

// /mcp: cada servidor da política, de onde vem, o estado e as ferramentas disponíveis.
export function formatMcp(overview: McpOverview, columns: number): string {
  const rows: PanelRow[] = [note("Servidores definidos pela política da empresa. Cada chamada pede aprovação, salvo as marcadas como sem pergunta.")];

  for (const status of overview.status) {
    const server = overview.servers[status.name];
    const tools = overview.tools.filter(tool => tool.server === status.name);
    const error = overview.errors.find(item => item.server === status.name);
    const changed = overview.changes.filter(item => item.server === status.name && item.kind === "changed");
    const origin = server.command
      ? `local: ${[server.command, ...server.args].join(" ")}`
      : `remoto: ${server.url}`;
    const state = error ? chalk.red("indisponível") : chalk.green("conectado");

    rows.push(blank, { text: `${escapeInvisible(status.name)}  ${state}`, paint: chalk.bold, span: true });
    rows.push({ gutter: "Origem", gutterPaint: chalk.gray, text: escapeInvisible(origin), paint: chalk.gray });

    if (error) {
      rows.push({ gutter: "Erro", gutterPaint: chalk.gray, text: escapeInvisible(error.message), paint: chalk.red });
      continue;
    }

    rows.push({
      gutter: "Ferramentas",
      gutterPaint: chalk.gray,
      text: tools.length > 0 ? tools.map(tool => escapeInvisible(tool.name) + (tool.autoApprove ? " (sem pergunta)" : "")).join(", ") : "nenhuma"
    });

    for (const item of changed) {
      rows.push({ gutter: "Bloqueada", gutterPaint: chalk.gray, text: `${escapeInvisible(item.tool)}: a definição mudou desde a primeira vez`, paint: chalk.red });
    }
  }

  return formatPanel({ title: "Servidores MCP", rows }, columns);
}
