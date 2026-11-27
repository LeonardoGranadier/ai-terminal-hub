import type { AgentRunResult } from "../agents/agent-loop.js";
import type { ApprovalRequest } from "../agents/tool-registry.js";
import { formatShortUSD } from "../core/cost-limits.js";
import { formatDuration, noticeText } from "../core/notify.js";

// Textos dos avisos pelo Telegram. Só um resumo: o nome da pasta do projeto, caminhos de
// arquivos e um comando curto — nunca o pedido do usuário, código, diffs ou saídas, que podem
// conter dados sensíveis. noticeText ainda omite segredos reconhecidos antes do envio.

const COMMAND_CHARS = 120;

function header(icon: string, project: string): string {
  return `${icon} ai-hub · ${project}`;
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

export interface TaskNotice {
  project: string;
  result: AgentRunResult;
  durationMs: number;
  costUsd: number | null;
}

// Null quando não há o que avisar: tarefa cancelada pelo próprio usuário, que está no terminal.
export function taskEndNotice({ project, result, durationMs, costUsd }: TaskNotice): string | null {
  if (result.stopReason === "cancelled") {
    return null;
  }

  const status = result.stopReason === "done"
    ? `Tarefa concluída em ${formatDuration(durationMs)}.`
    : result.stopReason === "cost_limit"
      ? `Tarefa parada pelo limite de custo, depois de ${formatDuration(durationMs)}.`
      : `Tarefa parada em ${result.steps} etapas, antes da resposta final. Peça para continuar.`;

  const changed = new Set([...result.changedFiles, ...result.commandChanges.map(change => change.path)]).size;
  const details = [
    changed > 0 ? plural(changed, "arquivo alterado", "arquivos alterados") : "nenhum arquivo alterado",
    costUsd !== null && costUsd > 0 ? `custo estimado ${formatShortUSD(costUsd)}` : ""
  ].filter(Boolean).join(" · ");

  return [header(result.stopReason === "done" ? "✅" : "\u26a0\ufe0f", project), status, details].join("\n");
}

export function taskErrorNotice(project: string, error: string, durationMs: number): string {
  return [header("❌", project), `Erro no agente depois de ${formatDuration(durationMs)}:`, noticeText(error, 300)].join("\n");
}

// O que está esperando aprovação, em uma linha.
export function describeApproval(request: ApprovalRequest): string {
  if (request.kind === "file") {
    return `${request.change.kind === "create" ? "criar" : "alterar"} ${request.change.path}`;
  }

  if (request.kind === "commit") {
    return `commit de ${plural(request.plan.files.length, "arquivo", "arquivos")}`;
  }

  if (request.kind === "browser") {
    return `no navegador: ${noticeText(request.action, COMMAND_CHARS)}`;
  }

  if (request.kind === "mcp") {
    return `usar a ferramenta ${request.tool} do servidor MCP ${request.server}`;
  }

  return `rodar o comando: ${noticeText(request.command, COMMAND_CHARS)}`;
}

export function approvalNotice(project: string, request: ApprovalRequest, waitedMs: number): string {
  return [
    header("⏳", project),
    `Esperando sua aprovação há ${formatDuration(waitedMs)}:`,
    describeApproval(request)
  ].join("\n");
}
