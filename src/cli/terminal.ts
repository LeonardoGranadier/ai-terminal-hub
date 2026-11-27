import { getSessionUsage, getSessionUsageByModel } from "../database/usage.js";
import { rmSync } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import chalk from "chalk";

import { ChatManager } from "../core/chat.js";
import { createProvider } from "../providers/index.js";
import { supportsTools, type TokenUsage, type ToolImage } from "../providers/types.js";
import { extractPromptImages, type PromptWithImages } from "../core/prompt-images.js";
import { describeProviderError } from "../providers/errors.js";
import type { RetryInfo } from "../core/retry.js";
import { CodingAgent } from "../agents/coding-agent.js";
import type { AgentEvent, AgentRunResult } from "../agents/agent-loop.js";
import type {
  ApprovalDecision,
  ApprovalRequest
} from "../agents/tool-registry.js";

import {
  providerNames,
  type ProviderName
} from "../config/models.js";

import {
  getSession,
  getLastSession,
  listSessionsWithCount,
  deleteSession
} from "../database/sessions.js";


import {
  calculateCost,
  combineCosts,
  formatUSD
} from "../core/costs.js";

import {
  getGlobalStats,
  getProviderStats,
  getModelStats
} from "../database/stats.js";

import { ProjectContext } from "../workspace/project-context.js";
import { ChangeJournal } from "../workspace/change-journal.js";
import { sqliteJournalStore } from "../database/journal.js";
import {
  getToolCall,
  listToolCalls,
  pruneToolCalls,
  saveToolCall
} from "../database/tool-log.js";
import { randomUUID } from "node:crypto";
import { InterruptController } from "./interrupts.js";
import { escapeInvisible } from "../core/safe-text.js";
import { notifyMinSeconds, notifyState, sendTelegram, setNotify, telegramConfig } from "../core/notify.js";
import { approvalNotice, describeApproval, taskEndNotice, taskErrorNotice } from "./notices.js";
import {
  autoApproves,
  describePermissionMode,
  parsePermissionMode,
  permissionMode,
  setPermissionMode
} from "../config/permissions.js";
import { CHANGE_LABELS } from "../workspace/workspace-snapshot.js";
import { reflowSubmittedLine } from "./input-reflow.js";
import { listProjectFiles } from "../tools/list-files.js";
import { readProjectFile } from "../tools/read-file.js";
import { hashContent } from "../tools/edit-file.js";
import { formatCosts, formatHelp, formatMcp, formatStats, formatUsage } from "./reports.js";
import { loadSettings } from "../config/settings.js";
import { isCloudConfigured } from "../config/cloud.js";
import { getPolicy, hasCostLimits, isModelAllowed, isProviderAllowed, loadPolicy, minDefined, modelsFor, setPolicy } from "../config/policy.js";
import { purgedCount, purgeOlderThan } from "../database/retention.js";
import { estimateSpend, recordSpend, spentSince } from "../database/spend.js";
import { checkCostLimits, describeCostLimit, formatCostLimits, formatShortUSD, periodStarts } from "../core/cost-limits.js";
import { currentBranch } from "../workspace/git-head.js";
import { asciiMode, plural, statusLine, symbols } from "./theme.js";
import { formatSplash } from "./splash.js";
import { applyTerminalBackground, exitOnSignals, onProcessExit, wantsTerminalBackground } from "./terminal-theme.js";
import { InputBox } from "./input-box.js";
import { diffBadge, diffRows, formatPanel, type PanelRow } from "./approval-view.js";
import { Activity, hubiFace, toolResultDetail, type HubiMood } from "./activity.js";
import { MarkdownStream } from "./markdown.js";
import { McpManager } from "../mcp/manager.js";
import { mcpWorkingDir } from "../mcp/working-dir.js";
import type { CostLimits } from "../config/policy.js";
import { spendReport } from "./spend-command.js";
import { getModelPricing } from "../config/pricing.js";
import { appVersion, userEnvPath } from "../config/paths.js";
import { AuditLog, auditCallArgs, auditCallError, auditText, expandAuditPath } from "../core/audit.js";
import { dbPath, migratedFrom } from "../database/connection.js";
import { encryptExistingHistory, historyKey, historyKeyStatus } from "../database/history-crypto.js";
import { keyFilePath, type HistoryKey } from "../database/history-key.js";
import {
  EFFORT_LEVELS,
  getClaudeEffort,
  parseEffort,
  setClaudeEffort,
  supportsEffort
} from "../config/effort.js";
import {
  instructionsPath,
  mentorEnabled,
  personalizationAllowed,
  setMentor
} from "../config/mentor.js";
import {
  formatToolAction,
  printToolCallDetail,
  printToolCallList,
  printCommandResult,
  printBanner,
  printError,
  shortenHome,
  workspaceLine,
  printFileList
} from "./renderer.js";

// O que configurar no .env para usar cada provedor: a chave de API ou, nas nuvens da empresa,
// a região (Bedrock) e o projeto (Vertex); as credenciais vêm do login da AWS ou do Google.
const keys: Record<ProviderName, string> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY",
  grok: "XAI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  bedrock: "BEDROCK_REGION",
  vertex: "VERTEX_PROJECT_ID"
};

function isConfigured(name: ProviderName): boolean {
  return name === "bedrock" || name === "vertex"
    ? isCloudConfigured(name)
    : Boolean(process.env[keys[name]]?.trim());
}

const aliases: Record<string, ProviderName> = {
  gpt: "openai",
  openai: "openai",
  claude: "anthropic",
  anthropic: "anthropic",
  google: "gemini",
  gemini: "gemini",
  grok: "grok",
  xai: "grok",
  deepseek: "deepseek",
  bedrock: "bedrock",
  aws: "bedrock",
  vertex: "vertex",
  gcp: "vertex"
};

function resolveProvider(
  value: string
): ProviderName | undefined {
  const name = value.trim().toLowerCase();

  if (/^[1-9]\d*$/.test(name)) {
    return providerNames[Number(name) - 1];
  }

  return aliases[name];
}

function parseId(value: string): number | null {
  if (!/^[1-9]\d*$/.test(value.trim())) {
    return null;
  }

  const id = Number(value.trim());

  return Number.isSafeInteger(id) ? id : null;
}

// Economia do cache em relação ao preço cheio, quando houver.
function compactionSummary(results: number, args: number): string {
  const parts = [
    results > 0 ? `${results} resultado(s) antigo(s) de ferramentas` : "",
    args > 0 ? `${args} chamada(s) antiga(s) com argumentos longos` : ""
  ].filter(Boolean);

  return `${parts.join(" e ")} resumido(s)`;
}

function formatSaving(cost: { totalCost: number; costWithoutCache: number }): string {
  const saved = cost.costWithoutCache - cost.totalCost;

  if (saved <= 0 || cost.costWithoutCache === 0) {
    return "";
  }

  return ` (${Math.round((saved / cost.costWithoutCache) * 100)}% menos com cache)`;
}

function describeMode(mode: "agent" | "chat"): string {
  return mode === "agent"
    ? "Modo: agente (lê o projeto; edições e comandos pedem aprovação). /mode chat para conversa simples."
    : "Modo: chat simples (sem acesso ao projeto). /mode agent para voltar ao agente.";
}

function printRetry(provider: string, info: RetryInfo): void {
  const seconds = (info.delayMs / 1000).toFixed(1);

  console.log(chalk.gray(
    `\n  ↻ ${describeProviderError(info.error, provider).split(".")[0]}; ` +
    `nova tentativa em ${seconds} s (${info.attempt}/${info.maxAttempts})`
  ));
}

// Mostra o que será revertido, pede confirmação e reverte só arquivos intactos.
async function undoLastTask(
  interrupts: InterruptController,
  workspace: ProjectContext,
  journal: ChangeJournal,
  audit: AuditLog
): Promise<void> {
  const plan = journal.planUndo(workspace);

  if (!plan) {
    console.log(chalk.gray("Nenhuma alteração do agente para desfazer neste projeto."));
    return;
  }

  const when = plan.task.createdAt.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });

  console.log(chalk.yellow(`\n↶ Desfazer tarefa: "${escapeInvisible(plan.task.label)}" (${when})\n`));

  for (const step of plan.steps) {
    if (step.conflict) {
      console.log(chalk.red(`  ✗ ${escapeInvisible(step.path)}: ${step.conflict} (será mantido)`));
      continue;
    }

    console.log(diffPanel(
      `${step.action === "delete" ? "Remover" : "Restaurar"} ${escapeInvisible(step.path)}`,
      step.diff
    ));
    console.log();
  }

  if (plan.steps.every(step => step.conflict)) {
    console.log(chalk.yellow("Nada pode ser revertido automaticamente. Use git diff para revisar."));
    return;
  }

  const answer = (await interrupts.ask(chalk.yellow(
    `Confirmar? [s] sim  [n] não ${symbols.prompt} `
  )) ?? "").trim().toLowerCase();

  if (answer !== "s" && answer !== "sim") {
    console.log(chalk.gray("Nada foi revertido."));
    return;
  }

  const report = journal.applyUndo(workspace, plan);
  audit.record("undo", {
    reverted: report.reverted,
    skipped: report.skipped.map(skipped => skipped.path)
  });

  for (const path of report.reverted) {
    console.log(chalk.green(`  ✓ ${escapeInvisible(path)} revertido`));
  }

  for (const skipped of report.skipped) {
    console.log(chalk.red(`  ✗ ${escapeInvisible(skipped.path)}: ${escapeInvisible(skipped.reason)}`));
  }

  if (journal.size() > 0) {
    console.log(chalk.gray(`Ainda há ${journal.size()} tarefa(s) anterior(es); use /undo de novo para continuar.`));
  }

  console.log();
}

// Texto salvo no histórico: resposta final mais o que de fato mudou.
function agentSummary(result: AgentRunResult): string {
  const parts = [
    result.answer.trim() ||
      (result.stopReason === "cancelled" ? "(tarefa cancelada)" : "(sem resposta final)")
  ];

  if (result.changedFiles.length > 0) {
    parts.push(`[Arquivos alterados pelo agente: ${result.changedFiles.join(", ")}]`);
  }

  if (result.commandChanges.length > 0) {
    const list = result.commandChanges.map(change => `${change.path} (${CHANGE_LABELS[change.kind]})`);
    parts.push(`[Arquivos alterados por comandos: ${list.join(", ")}]`);
  }

  return parts.join("\n\n");
}

// Pede aprovação explícita; qualquer resposta diferente de "s" ou "c" nega.
// Todo texto vindo do modelo, de arquivos ou do git passa por escapeInvisible:
// o usuário precisa ver exatamente o que aprova.
// O que foi aprovado ou negado, para a auditoria: caminhos, comandos e hashes, sem conteúdo.
function approvalSummary(request: ApprovalRequest): Record<string, unknown> {
  if (request.kind === "file") {
    return {
      kind: request.change.kind === "create" ? "create_file" : "edit_file",
      path: request.change.path,
      beforeSha256: request.change.beforeHash,
      afterSha256: hashContent(request.change.after)
    };
  }

  if (request.kind === "commit") {
    return { kind: "commit", files: request.plan.files, hooks: request.plan.hooks, messageChars: request.plan.message.length };
  }

  if (request.kind === "mcp") {
    // Sem os argumentos: só o tamanho e o hash, para comparar com o que o servidor registrar.
    const args = JSON.stringify(request.args);
    return { kind: "mcp", server: request.server, tool: request.tool, argsChars: args.length, argsSha256: hashContent(args) };
  }

  return { kind: "command", command: auditText(request.command), isolated: request.isolated };
}

async function askApproval(
  interrupts: InterruptController,
  request: ApprovalRequest,
  signal: AbortSignal
): Promise<ApprovalDecision> {
  const columns = stdout.columns ?? 80;

  if (request.kind === "file") {
    const { change } = request;
    console.log("\n" + diffPanel(
      `${change.kind === "create" ? "Criar" : "Alterar"} ${escapeInvisible(change.path)}`,
      change.diff
    ));
  } else if (request.kind === "commit") {
    const { plan } = request;
    const [subject, ...body] = escapeInvisible(plan.message).split("\n");
    const rows: PanelRow[] = [
      { text: subject, paint: chalk.bold },
      ...body.map(line => ({ text: line, paint: chalk.gray })),
      { text: "" },
      ...plan.status.map(line => ({ text: escapeInvisible(line), paint: chalk.cyan })),
      ...(plan.stat ? escapeInvisible(plan.stat).split("\n").map(line => ({ text: line, paint: chalk.gray })) : []),
      { text: "" },
      { text: "Só esses arquivos entram no commit; o que já estava no stage fica de fora.", paint: chalk.gray },
      plan.hooks.length > 0
        ? {
          text: `Hooks do repositório que vão rodar com o seu usuário: ${escapeInvisible(plan.hooks.join(", "))} ` +
            `(em ${escapeInvisible(plan.hooksDir)}).`,
          paint: chalk.yellow
        }
        : { text: "Nenhum hook do repositório vai rodar.", paint: chalk.gray }
    ];

    console.log("\n" + formatPanel({ title: "Criar commit", rows }, columns));
  } else if (request.kind === "mcp") {
    // Os argumentos completos: é o que sai da máquina para o servidor.
    const args = JSON.stringify(request.args, null, 2) ?? "{}";
    const rows: PanelRow[] = [
      { gutter: "Servidor", gutterPaint: chalk.gray, text: escapeInvisible(request.server), paint: chalk.bold },
      { gutter: "Ferramenta", gutterPaint: chalk.gray, text: escapeInvisible(request.tool), paint: chalk.bold },
      { text: "" },
      ...escapeInvisible(args).split("\n").map(line => ({ text: line, paint: chalk.cyan, span: true })),
      { text: "" },
      { text: "Ferramenta externa: os argumentos acima vão para o servidor MCP, e o efeito fica fora do workspace (o /undo não desfaz).", paint: chalk.yellow, span: true }
    ];

    console.log("\n" + formatPanel({ title: "Chamar ferramenta externa (MCP)", rows }, columns));
  } else {
    const rows: PanelRow[] = [
      { text: `$ ${escapeInvisible(request.command)}`, paint: chalk.bold },
      ...request.details.map(detail => ({ text: `  ${escapeInvisible(detail)}`, paint: chalk.cyan })),
      { text: "" },
      { text: `Diretório: ${escapeInvisible(request.cwd)}`, paint: chalk.gray },
      { text: `Tempo limite: ${Math.round(request.timeoutMs / 1000)} s`, paint: chalk.gray },
      // O isolamento (ou a falta dele) aparece nos detalhes acima; aqui, o que vale nos dois casos.
      { text: request.isolated
        ? "Scripts do projeto rodam com o seu usuário, dentro do isolamento (chaves de API não são repassadas)."
        : "Scripts do projeto rodam com o seu usuário, sem isolamento (chaves de API não são repassadas).", paint: chalk.gray }
    ];

    console.log("\n" + formatPanel({ title: "Executar comando", rows }, columns));
  }

  const action = request.kind === "file"
    ? "Aplicar"
    : request.kind === "commit"
      ? "Commitar"
      : request.kind === "mcp"
        ? "Chamar"
        : "Executar";
  const reply = await interrupts.ask(
    `  ${chalk.yellow.bold(`${action}?`)}  ${chalk.green("[s]")} sim, uma vez  ${chalk.red("[n]")} negar  ${chalk.gray("[c]")} cancelar tarefa ${symbols.prompt} `,
    signal
  );

  // Ctrl+C durante a aprovação cancela a tarefa.
  if (reply === null) {
    return "cancel";
  }

  const answer = reply.trim().toLowerCase();

  if (answer === "s" || answer === "sim") {
    return "approve";
  }

  if (answer === "c" || answer === "cancelar") {
    return "cancel";
  }

  return "deny";
}

// Esforço de raciocínio, só para modelos do Claude que o aceitam.
// O que ficou de fora das ferramentas MCP nesta tarefa. As que entraram não geram linha:
// aparecem quando o agente as usar.
function printMcpStatus(event: Extract<AgentEvent, { type: "mcp_tools" }>): void {
  for (const item of event.unavailable) {
    console.log(chalk.yellow(`  ⚠ MCP ${escapeInvisible(item.server)} indisponível: ${escapeInvisible(item.message)}`));
  }

  for (const item of event.changed) {
    console.log(chalk.red(
      item.kind === "changed"
        ? `  ⚠ MCP ${escapeInvisible(item.server)}: a ferramenta ${escapeInvisible(item.tool)} mudou de definição desde a primeira vez e foi bloqueada até a CLI reabrir.`
        : `  ⚠ MCP ${escapeInvisible(item.server)}: a ferramenta ${escapeInvisible(item.tool)} sumiu do servidor.`
    ));
  }

  for (const item of event.skipped) {
    console.log(chalk.yellow(`  ⚠ MCP ${escapeInvisible(item.server)}: ${escapeInvisible(item.tool)} ficou de fora (${escapeInvisible(item.reason)}).`));
  }
}

// Margem das respostas do modelo, para separá-las do resto da saída.
const RESPONSE_INDENT = "  ";

// "◆ agente  DeepSeek deepseek-flash": início de uma resposta, na cor do modo (como o selo da
// caixa de entrada).
function taskHeader(mode: "agente" | "chat", model: string): string {
  const color = mode === "agente" ? "#a78bfa" : "#22d3ee";
  return `${chalk.hex(color)(asciiMode ? "*" : "◆")} ${chalk.hex(color).bold(mode)}  ${chalk.gray(model)}`;
}

// Diff de uma aprovação ou do /undo numa caixa com números de linha e "+1 −1".
function diffPanel(title: string, diff: string): string {
  const view = diffRows(diff);
  return formatPanel({ title, badge: diffBadge(view), rows: view.rows }, stdout.columns ?? 80);
}

// "3.000 entrada (2.400 do cache) / 60 saída".
function tokenSummary(input: number, output: number, cached: number): string {
  const format = (value: number) => value.toLocaleString("pt-BR");
  return `${format(input)} tokens de entrada${cached > 0 ? ` (${format(cached)} do cache)` : ""} / ${format(output)} de saída`;
}

// "hoje US$ 0.12 de US$ 5.00" (ou do mês, sem limite diário); vazio sem limite de custo.
function spendStatus(limits: CostLimits): string {
  try {
    const periods = periodStarts();

    if (limits.dailyUsd !== undefined) {
      return `hoje ${formatShortUSD(spentSince(periods.day))} de ${formatShortUSD(limits.dailyUsd)}`;
    }

    if (limits.monthlyUsd !== undefined) {
      return `no mês ${formatShortUSD(spentSince(periods.month))} de ${formatShortUSD(limits.monthlyUsd)}`;
    }
  } catch {
    // Sem o registro de gastos, a linha de status fica sem o valor.
  }

  return "";
}

function effortLabel(provider: { name: string; model: string }, separator: string): string {
  return provider.name === "Claude" && supportsEffort(provider.model)
    ? `${separator}esforço ${getClaudeEffort()}`
    : "";
}

// Pergunta se a tarefa continua após o limite de etapas; devolve as etapas extras (0 para parar).
async function askContinue(
  interrupts: InterruptController,
  steps: number,
  signal: AbortSignal
): Promise<number> {
  const extra = loadSettings().maxAgentSteps;
  const reply = await interrupts.ask(chalk.yellow(
    `\n⚠ Limite de ${steps} etapas atingido. Continuar por mais ${extra}? [s] sim  [n] parar ${symbols.prompt} `
  ), signal);

  if (reply === null) {
    return 0;
  }

  const answer = reply.trim().toLowerCase();
  return answer === "s" || answer === "sim" ? extra : 0;
}

function keyPlace(key: HistoryKey): string {
  return key.source === "file" ? `arquivo (${key.detail})` : key.detail;
}

function showHelp(): void {
  console.log("\n" + formatHelp(stdout.columns ?? 80) + "\n");
}

// Troca os caminhos de imagem do prompt por anexos e mostra o que vai junto. Devolve null (e
// explica) quando a mensagem não deve sair: imagem inválida, política ou modelo sem visão.
function attachPromptImages(input: string, readsImages: boolean, cwd: string): PromptWithImages | null {
  let attached: PromptWithImages;

  try {
    attached = extractPromptImages(input, cwd);
  } catch (error) {
    console.log(chalk.red(escapeInvisible(error instanceof Error ? error.message : String(error))));
    console.log(chalk.gray("Nada foi enviado."));
    return null;
  }

  if (attached.images.length > 0 && !readsImages) {
    console.log(chalk.red("Este modelo não lê imagens. Troque de modelo com /model ou envie sem a imagem."));
    return null;
  }

  for (const [index, item] of attached.images.entries()) {
    console.log(chalk.gray(`  ${asciiMode ? "+" : "📎"} imagem ${index + 1}: ${escapeInvisible(item.name)} (${item.label})`));
  }

  return attached;
}

export async function startTerminal(): Promise<void> {
  // Sem uma política válida a CLI não abre: rodar sem as regras da empresa seria pior.
  try {
    setPolicy(loadPolicy());
  } catch (error) {
    console.error(chalk.red(escapeInvisible(error instanceof Error ? error.message : String(error))));
    console.error(chalk.gray("A CLI não abre com a política da empresa inválida. Corrija o arquivo ou fale com a equipe de TI."));
    process.exitCode = 1;
    return;
  }

  const workspace = new ProjectContext();
  const policy = getPolicy();

  // A chave do histórico vem antes de tudo o que lê ou grava conversas.
  let key: HistoryKey;

  try {
    key = historyKey();
  } catch (error) {
    console.error(chalk.red(escapeInvisible(error instanceof Error ? error.message : String(error))));
    process.exitCode = 1;
    return;
  }

  if (policy.historyEncryption === "required" && key.source === "file") {
    console.error(chalk.red(`A política da empresa exige a chave do histórico no cofre do sistema, mas ${key.keychainProblem}.`));
    console.error(chalk.gray("Instale o cofre indicado, defina AI_HUB_DB_KEY com a chave que a empresa entregar ou fale com a equipe de TI."));
    process.exitCode = 1;
    return;
  }

  // Histórico já cifrado, mas a chave atual não o lê (chaveiro fora do ar numa sessão SSH, chave
  // apagada, AI_HUB_DB_KEY trocada). A CLI NÃO abre: seguir gravaria conversas novas com a chave
  // nova e deixaria as antigas ilegíveis, dividindo o histórico em duas chaves sem volta.
  if (historyKeyStatus().keyChanged) {
    // Se a chave veio de um arquivo recém-criado nesta abertura, apaga-o: do contrário, uma
    // reabertura com o chaveiro de volta migraria essa chave aleatória para dentro dele.
    if (key.source === "file" && key.created) {
      rmSync(keyFilePath(), { force: true });
    }

    console.error(chalk.red("O histórico local foi cifrado com outra chave; a chave atual não o lê."));
    console.error(chalk.gray(
      key.source === "file"
        ? `A CLI não encontrou o cofre do sistema (${key.keychainProblem}) e usaria uma chave diferente. ` +
          "Abra numa sessão com o cofre disponível, instale o cofre indicado ou defina AI_HUB_DB_KEY com a chave original. " +
          "Para recomeçar sem o histórico antigo, apague o ai-hub.db."
        : "Defina AI_HUB_DB_KEY com a chave original, ou apague o ai-hub.db para recomeçar sem o histórico antigo."
    ));
    process.exitCode = 1;
    return;
  }

  const auditPath = policy.auditLog ? expandAuditPath(policy.auditLog) : null;
  const audit = new AuditLog(auditPath, { workspace: workspace.root, version: appVersion() }, error => {
    console.log(chalk.red(
      `\nAuditoria: não foi possível gravar em ${auditPath} (${error instanceof Error ? error.message : String(error)}). ` +
      "A política da empresa exige o registro: nenhum pedido vai ao provedor até a CLI ser reaberta.\n"
    ));
  });

  // Exigida pela política e indisponível: a CLI não abre.
  try {
    audit.start({ policy: policy.sources, mcpServers: Object.keys(policy.mcp ?? {}), historyKey: key.source });
  } catch (error) {
    console.error(chalk.red(`Auditoria: não foi possível gravar em ${auditPath} (${error instanceof Error ? error.message : String(error)}).`));
    console.error(chalk.gray("A política da empresa exige o registro de auditoria. Verifique a pasta ou fale com a equipe de TI."));
    process.exitCode = 1;
    return;
  }

  // Bancos de versões anteriores: o conteúdo ainda aberto é cifrado agora.
  try {
    const report = encryptExistingHistory();

    if (report.encrypted > 0) {
      audit.record("history_encrypted", { values: report.encrypted, keySource: key.source });
      // Com a chave num arquivo recém-criado, o aviso logo abaixo diz onde ela está.
      const place = key.source === "file" && key.created ? "" : `, com a chave em ${keyPlace(key)}`;
      console.log(chalk.gray(`Histórico local criptografado: ${report.encrypted} registro(s) que estavam abertos${place}.`));
    }
    // keyChanged já foi tratado acima (a CLI recusa abrir); aqui ele nunca é verdadeiro.
  } catch (error) {
    console.log(chalk.yellow(`Aviso: não foi possível criptografar o histórico antigo (${error instanceof Error ? error.message : String(error)}). Tentaremos na próxima abertura.`));
  }

  if (key.source === "file" && key.created) {
    console.log(chalk.gray(
      `Histórico local criptografado com a chave em ${key.detail}, porque ${key.keychainProblem}. ` +
      "Ela protege o banco copiado sozinho (um backup, por exemplo), não quem tem acesso à sua pasta pessoal."
    ));
  }

  // Prazo do histórico local: o menor entre a política da empresa e o do usuário. Roda antes
  // de carregar o /undo, para que cópias vencidas não voltem à memória.
  const retentionDays = minDefined(policy.retentionDays, loadSettings().historyRetentionDays);

  if (retentionDays !== null) {
    try {
      const report = purgeOlderThan(retentionDays);
      audit.record("retention_purge", { days: retentionDays, ...report });

      if (purgedCount(report) > 0) {
        console.log(chalk.gray(
          `Histórico local mantido por ${retentionDays} dia(s): apagados ${report.messages} mensagem(ns), ` +
          `${report.undoTasks} tarefa(s) do /undo e ${report.toolCalls} registro(s) do /log mais antigos.`
        ));
      }
    } catch (error) {
      console.log(chalk.yellow(
        `Aviso: não foi possível aplicar o prazo de ${retentionDays} dia(s) ao histórico local ` +
        `(${error instanceof Error ? error.message : String(error)}). Tentaremos na próxima abertura.`
      ));
    }
  }

  const journal = new ChangeJournal({
    store: sqliteJournalStore,
    workspaceRoot: workspace.root,
    onError: error => console.log(chalk.yellow(
      `Aviso: não foi possível salvar o registro do /undo (${error instanceof Error ? error.message : String(error)}). Ele vale só nesta sessão.`
    ))
  });

  const inputBox = new InputBox(stdout, symbols, asciiMode);
  const rl = createInterface({
    input: stdin,
    output: inputBox.wrapOutput(stdout)
  });

  // Com a entrada por pipe, linhas que chegam com a CLI ocupada esperam a vez (e aparecem
  // depois da pergunta que responderam); num terminal interativo, não.
  const interrupts = new InterruptController(rl, Date.now, stdin.isTTY ? {} : {
    queueLines: true,
    echo: (prompt, line) => stdout.write(`${prompt}${escapeInvisible(line)}\n`)
  });
  const activity = new Activity(stdout);

  // O que estava digitado quando a pergunta foi interrompida: o readline limpa a linha ao cancelar.
  let interruptedLine = "";

  const onInterrupt = () => {
    interruptedLine = rl.line;
    const outcome = interrupts.handle();
    activity.flush();

    if (outcome === "task_cancelled") {
      stdout.write(chalk.yellow("\n■ Interrompendo… (Ctrl+C de novo força a saída)\n"));
    }

    if (outcome === "force_exit") {
      stdout.write(chalk.red("\nSaída forçada.\n"));
      process.exit(130);
    }
  };

  rl.on("SIGINT", onInterrupt);
  process.on("SIGINT", onInterrupt);

  // Segunda barreira: uma falha assíncrona que escape do tratamento não derruba a CLI no meio
  // de uma tarefa (sem task_end na auditoria e sem fechar os servidores MCP). Fica o aviso e o
  // registro para investigar.
  const onUnhandled = (reason: unknown) => {
    const message = auditText(reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason));
    audit.record("internal_error", { error: message });
    stdout.write(chalk.yellow(`\nErro interno inesperado (a CLI continua): ${escapeInvisible(message)}\n`));
  };

  process.on("unhandledRejection", onUnhandled);

  const headerTitle = `AI Hub ${appVersion()}`;
  const available = providerNames.filter(
    name => isConfigured(name) && isProviderAllowed(name)
  );

  if (available.length === 0) {
    printBanner(headerTitle, [workspaceLine(workspace.root, currentBranch(workspace.root))]);
    console.log(chalk.red(
      `Nenhuma API configurada. Preencha a chave de pelo menos um provedor em ${userEnvPath()}`
    ));
    rl.close();
    return;
  }

  const initialName = available[0];

  const chat = new ChatManager(
    createProvider(initialName),
    initialName
  );

  // Recupera automaticamente a última conversa salva.
  const last = getLastSession();

  if (last && available.includes(last.provider) && isModelAllowed(last.provider, last.model)) {
    const provider = createProvider(last.provider);
    provider.model = last.model;

    chat.setSession(
      last.id,
      provider,
      last.provider
    );
  }

  const resumed = chat.getSessionId();

  const branch = currentBranch(workspace.root);

  exitOnSignals();

  if (wantsTerminalBackground(stdout, asciiMode)) {
    applyTerminalBackground(stdout as unknown as Parameters<typeof applyTerminalBackground>[0], onProcessExit);
  }

  if (migratedFrom) {
    console.log(chalk.gray(
      `Conversas e histórico do /undo copiados de ${migratedFrom} para ${dbPath}. O arquivo antigo foi mantido.\n`
    ));
  }

  // Servidores MCP da política: sobem na primeira tarefa do agente que precisar deles, numa
  // pasta neutra (nunca o projeto aberto, que pode ser de terceiros).
  const mcp = policy.mcp && Object.keys(policy.mcp).length > 0
    ? new McpManager(policy.mcp, { cwd: mcpWorkingDir(), clientVersion: appVersion() })
    : null;

  let mode: "agent" | "chat" = "agent";
  let toolLogWarned = false;
  let spendWarned = false;

  // Abertura: o Hubi, o logo e as informações da sessão, no centro da tela. A política e a
  // auditoria aparecem sempre, para quem usa saber que regras estão valendo.
  const homeScreen = (): string[] => {
    const provider = chat.getProvider();
    const sep = ` ${symbols.separator} `;
    const pending = journal.size();

    return formatSplash({
      version: appVersion(),
      info: [
        `${provider.name} ${provider.model}${effortLabel(provider, sep)}${sep}${mode === "agent" ? "agente" : "chat"}${mentorEnabled() ? `${sep}mentor` : ""}${permissionMode() !== "perguntar" ? `${sep}permissões: ${permissionMode()}` : ""}`,
        permissionMode() === "livre" ? "modo livre: nada pede aprovação, sem isolamento e sem filtro de segredos (/permissions perguntar volta ao normal)" : "",
        { text: shortenHome(escapeInvisible(workspace.root)) + (branch ? `${sep}${branch}` : ""), keepEnd: true },
        [resumed !== null ? `conversa #${resumed} retomada` : "nova conversa", spendStatus(policy.costLimits)].filter(Boolean).join(sep),
        pending > 0 ? `${pending} tarefa(s) podem ser desfeitas com /undo` : "",
        policy.sources.length > 0 ? "política da empresa" : "",
        hasCostLimits(policy) ? `limite de custo: ${formatCostLimits(policy.costLimits)}` : "",
        ...policy.sources.map(source => ({ label: "política: ", text: shortenHome(escapeInvisible(source)), keepEnd: true as const })),
        auditPath ? { label: "auditoria em ", text: shortenHome(escapeInvisible(auditPath)), keepEnd: true } : "",
        policy.mcp && Object.keys(policy.mcp).length > 0 ? `MCP: ${Object.keys(policy.mcp).join(", ")} (veja /mcp)` : ""
      ]
    }, stdout.columns ?? 80, asciiMode);
  };

  // Num terminal interativo, a abertura ocupa uma tela limpa (o que havia antes vai para o
  // histórico de rolagem) e fica no meio da altura; `redraw` a desenha de novo no lugar. A
  // limpeza também pinta a tela com o fundo do tema, quando ele está ligado.
  const drawHome = (redraw = false): void => {
    const lines = homeScreen();

    if (!stdout.isTTY) {
      console.log(`\n${lines.join("\n")}\n`);
      return;
    }

    const rows = stdout.rows ?? 24;
    const top = Math.max(Math.floor((rows - lines.length - 4) / 2), 1);
    stdout.write(`${redraw ? "" : "\n".repeat(rows)}\x1b[H\x1b[2J`);
    stdout.write(`${"\n".repeat(top)}${lines.join("\n")}\n`);
  };

  drawHome();

  const boxInfo = () => ({
    mode,
    model: `${chat.getProvider().name} ${chat.getProvider().model}`,
    version: appVersion(),
    workspace: shortenHome(escapeInvisible(workspace.root)),
    branch,
    spend: spendStatus(policy.costLimits)
  });

  // Janela redimensionada com a abertura na tela e nada digitado: desenha tudo de novo na nova
  // largura. Depois da primeira mensagem, a tela é histórico e fica como o terminal a reorganizar.
  let atHome = true;
  let waitingAtHome = false;
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;

  const onResize = (): void => {
    if (resizeTimer) {
      clearTimeout(resizeTimer);
    }

    resizeTimer = setTimeout(() => {
      resizeTimer = null;

      if (!waitingAtHome || rl.line) {
        return;
      }

      drawHome(true);
      inputBox.open(boxInfo());
      rl.prompt(true);
    }, 120);
  };

  stdout.on("resize", onResize);

  // Gasto de cada chamada ao modelo, para os limites de custo e o relatório da empresa
  // (evento model_call na auditoria). Devolve o custo (0 sem preço).
  const trackSpend = (providerName: string, model: string, usage: TokenUsage): number => {
    let cost: number | null;

    try {
      cost = recordSpend(providerName, model, usage);
    } catch (error) {
      cost = estimateSpend(providerName, model, usage);

      if (!spendWarned) {
        spendWarned = true;
        console.log(chalk.yellow(
          `Aviso: não foi possível gravar o registro de gastos (${error instanceof Error ? error.message : String(error)}).`
        ));
      }
    }

    audit.record("model_call", {
      provider: providerName,
      model,
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      costUsd: cost
    });

    return cost ?? 0;
  };

  // Motivo para não chamar o modelo agora, ou null. Com limite de custo, um modelo sem preço
  // cadastrado também é recusado: não haveria como medir o gasto.
  const costBlock = (providerName: ProviderName, model: string, taskSpent = 0): string | null => {
    if (!hasCostLimits(policy)) {
      return null;
    }

    if (!getModelPricing(providerName, model)) {
      return `O modelo ${model} não tem preço cadastrado, e a política da empresa define limite de custo. Escolha outro modelo com /use.`;
    }

    const hit = checkCostLimits(policy.costLimits, spentSince, taskSpent);

    if (hit) {
      audit.record("cost_limit", { provider: providerName, model, limit: hit.kind, spentUsd: hit.spent, limitUsd: hit.limit });
      return describeCostLimit(hit);
    }

    return null;
  };

  // Linha de status depois de uma resposta do chat (sem métricas, só o modelo).
  const chatStatus = (model: string, usage: TokenUsage | null): string => {
    const cost = usage && calculateCost({
      provider: chat.getProviderName(),
      model,
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      cachedInputTokens: usage.cachedInputTokens ?? 0,
      cacheWriteTokens: usage.cacheWriteTokens ?? 0
    });

    return statusLine([
      `${hubiFace("done")} chat`,
      model,
      usage ? tokenSummary(usage.inputTokens ?? 0, usage.outputTokens ?? 0, usage.cachedInputTokens ?? 0) : "",
      cost ? `custo estimado ${formatUSD(cost.totalCost)}` : "",
      spendStatus(policy.costLimits)
    ], stdout.columns ?? 80);
  };

  // Último erro ao enviar um aviso, mostrado no /notify: o envio é em segundo plano e não pode
  // escrever no terminal no meio da digitação.
  let lastNoticeError: string | null = null;

  // Aviso pelo Telegram, sem esperar: a tarefa e o prompt não ficam presos à rede.
  const sendNotice = (kind: "task_end" | "task_error" | "approval", text: string | null): void => {
    const config = telegramConfig();

    if (!text || !config || notifyState() !== "on") {
      return;
    }

    void sendTelegram(text, config).then(result => {
      lastNoticeError = result.ok ? null : result.error;
      audit.record("notify", { kind, ok: result.ok });
    });
  };

  // Executa uma tarefa do Coding Agent (alterações e comandos exigem aprovação)
  const runAgentTask = async (goal: string, images: ToolImage[] = []): Promise<void> => {
    const provider = chat.getProvider();

    if (!supportsTools(provider)) {
      console.log(chalk.red(
        `${provider.name} ainda não suporta o modo agente.`
      ));
      console.log(chalk.gray(
        "Troque de provedor com /model ou use /mode chat."
      ));
      return;
    }

    if (!audit.healthy) {
      console.log(chalk.red("Auditoria indisponível: a política da empresa exige o registro. Reabra a CLI."));
      return;
    }

    const blocked = costBlock(chat.getProviderName(), provider.model);

    if (blocked) {
      console.log(chalk.red(escapeInvisible(blocked)));
      return;
    }

    const agent = new CodingAgent(provider, workspace, chat.getHistory(), mcp);
    const task = journal.begin(goal);
    const signal = interrupts.startTask();
    const runId = randomUUID();
    const startedAt = Date.now();
    const project = basename(workspace.root);
    const minNoticeMs = notifyMinSeconds() * 1000;
    // A resposta em Markdown, formatada linha a linha enquanto chega.
    const markdown = new MarkdownStream(stdout, symbols, RESPONSE_INDENT);
    let taskSpent = 0;
    let costStop: string | null = null;

    // Só o tamanho do pedido: o texto pode conter código.
    audit.record("task_start", {
      task: runId,
      provider: chat.getProviderName(),
      model: provider.model,
      promptChars: goal.length,
      ...(images.length > 0 ? { images: images.length } : {})
    });

    // O registro de ferramentas é auxiliar: uma falha nele não interrompe a tarefa.
    const logToolCall = (record: Parameters<typeof saveToolCall>[0]): void => {
      try {
        saveToolCall(record);
      } catch (error) {
        if (!toolLogWarned) {
          toolLogWarned = true;
          console.log(chalk.yellow(
            `Aviso: não foi possível gravar o registro de ferramentas (${error instanceof Error ? error.message : String(error)}).`
          ));
        }
      }
    };

    try {
      pruneToolCalls(workspace.root);
    } catch {
      // Sem limpeza nesta execução; o próximo início tenta de novo.
    }

    stdout.write(`\n${taskHeader("agente", `${provider.name} ${provider.model}${effortLabel(provider, ` ${symbols.separator} `)}`)}\n`);

    try {
      const result = await agent.run(
        goal,
        // Texto do modelo pode trazer escapes vindos de arquivos lidos (prompt injection).
        token => {
          activity.flush();
          markdown.write(token);
        },
        event => {
          markdown.endLine();

          // O spinner e a ação em andamento ficam na linha até a próxima saída de verdade.
          if (event.type === "step") {
            activity.think();
          } else if (event.type === "tool_end") {
            activity.toolEnd(event.ok, event.ok ? toolResultDetail(event.name, event.output ?? "", event.durationMs) : "");
          } else if (event.type !== "usage") {
            activity.flush();
          }

          if (event.type === "tool_start") {
            activity.toolStart(formatToolAction(event.name, event.args));
          }

          if (event.type === "tool_end") {
            audit.record("tool", {
              task: runId,
              tool: event.name,
              args: auditCallArgs(event.name, event.args),
              ok: event.ok,
              ...(event.denied ? { denied: event.denied } : {}),
              ...(event.error && !event.denied ? auditCallError(event.name, event.error) : {}),
              durationMs: event.durationMs
            });

            logToolCall({
              workspaceRoot: workspace.root,
              runId,
              provider: chat.getProviderName(),
              model: provider.model,
              step: event.step,
              tool: event.name,
              args: event.args,
              ok: event.ok,
              error: event.error,
              outputChars: event.chars,
              durationMs: event.durationMs
            });
          }

          if (event.type === "tool_end" && !event.ok) {
            // Recusas mostram um aviso curto; a explicação completa vai ao modelo e ao /log.
            const text = event.denied === "file"
              ? "Alteração negada"
              : event.denied === "command"
                ? "Comando negado"
                : event.denied === "commit"
                  ? "Commit negado"
                  : event.denied === "mcp"
                    ? "Chamada negada"
                    : escapeInvisible(event.error ?? "");

            stdout.write(chalk.yellow(
              `    ✗ ${text}\n`
            ));
          }

          if (event.type === "command_end") {
            printCommandResult(event.result);
            audit.record("command", {
              task: runId,
              command: auditText(event.result.command),
              exitCode: event.result.exitCode,
              timedOut: event.result.timedOut,
              cancelled: event.result.cancelled,
              durationMs: event.result.durationMs
            });
          }

          if (event.type === "command_changes") {
            audit.record("command_changes", {
              task: runId,
              command: auditText(event.command),
              files: event.changes.map(change => ({ path: change.path, kind: change.kind, undoable: change.undoable }))
            });

            // Com cópia do conteúdo, entra no registro da tarefa e o /undo reverte.
            for (const change of event.changes) {
              if (change.undoable) {
                journal.recordCommandChange(task, change.path, change.before, change.after);
              }
            }

            const list = event.changes
              .map(change =>
                `${escapeInvisible(change.path)} (${CHANGE_LABELS[change.kind]}` +
                `${change.undoable ? "" : ", sem cópia: o /undo não reverte"})`
              )
              .join(", ");
            stdout.write(chalk.yellow(`    ↳ O comando alterou: ${list}\n`));
          }

          if (event.type === "secrets_redacted") {
            audit.record("secrets_redacted", { task: runId, tool: event.tool, count: event.count, kinds: event.kinds });

            stdout.write(chalk.yellow(
              `    🔒 ${event.count} segredo(s) omitido(s) da saída de ${event.tool} antes de enviar ao modelo (${event.kinds.join(", ")})\n`
            ));
          }

          if (event.type === "compacted") {
            stdout.write(chalk.gray(
              `  ⏺ Contexto compactado: ${compactionSummary(event.results, event.args)} ` +
              `(−${event.savedChars.toLocaleString("pt-BR")} caracteres)\n`
            ));
          }

          if (event.type === "retry") {
            printRetry(provider.name, event);
          }

          if (event.type === "mcp_tools") {
            printMcpStatus(event);

            // Ferramentas trocadas e servidores fora do ar são do interesse da segurança: a troca
            // pode ser um ataque ("rug pull") e a queda, uma tentativa de contornar o registro.
            for (const change of event.changed) {
              audit.record("mcp_tool_changed", { task: runId, server: change.server, tool: change.tool, change: change.kind });
            }

            for (const item of event.unavailable) {
              audit.record("mcp_unavailable", { task: runId, server: item.server, error: auditText(item.message) });
            }

            audit.record("mcp_tools", {
              task: runId,
              tools: event.registered,
              skipped: event.skipped.map(item => ({ server: item.server, tool: item.tool, reason: item.reason }))
            });
          }

          if (event.type === "usage") {
            taskSpent += trackSpend(chat.getProviderName(), provider.model, event.usage);
          }
        },
        async request => {
          markdown.endLine();
          activity.flush();

          // Modo de permissão que aprova sozinho: mostra o que foi feito e registra como "auto".
          if (autoApproves(request)) {
            stdout.write(chalk.gray(`    ⏵ aprovado sozinho (${permissionMode()}): ${escapeInvisible(describeApproval(request))}\n`));
            audit.record("approval", { task: runId, ...approvalSummary(request), decision: "approve", auto: permissionMode() });
            return "approve";
          }

          // Aprovação parada há um tempo: talvez você tenha saído de perto do terminal.
          const askedAt = Date.now();
          const timer = setTimeout(
            () => sendNotice("approval", approvalNotice(project, request, Date.now() - askedAt)),
            minNoticeMs
          );
          let decision: ApprovalDecision;

          try {
            decision = await askApproval(interrupts, request, signal);
          } finally {
            clearTimeout(timer);
          }

          audit.record("approval", { task: runId, ...approvalSummary(request), decision });
          return decision;
        },
        change => journal.record(task, change),
        signal,
        async steps => {
          markdown.endLine();
          activity.flush();
          const extra = await askContinue(interrupts, steps, signal);
          return extra;
        },
        () => {
          costStop = costBlock(chat.getProviderName(), provider.model, taskSpent);
          return costStop === null;
        },
        images
      );

      markdown.end();
      activity.flush();

      if (!result.answer.trim() && result.stopReason === "done") {
        stdout.write("(Resposta vazia)\n");
      }

      stdout.write("\n");

      if (result.stopReason === "cancelled") {
        console.log(chalk.yellow("Tarefa cancelada."));
      }

      if (result.changedFiles.length > 0) {
        console.log(chalk.green("Arquivos alterados:"));

        for (const file of result.changedFiles) {
          console.log(chalk.green(`  • ${escapeInvisible(file)}`));
        }
      }

      if (result.commandChanges.length > 0) {
        console.log(chalk.yellow("Alterados por comandos:"));

        for (const change of result.commandChanges) {
          console.log(chalk.yellow(
            `  • ${escapeInvisible(change.path)} (${CHANGE_LABELS[change.kind]})`
          ) + chalk.gray(` — ${escapeInvisible(change.command)}`) +
            (change.undoable ? "" : chalk.red(" — sem cópia, o /undo não reverte")));
        }
      }

      if (result.changedFiles.length > 0 || result.commandChanges.length > 0) {
        const hasUndo = task.files.length > 0;
        const allUndoable = result.commandChanges.every(change => change.undoable);

        console.log(chalk.gray(
          !hasUndo
            ? "Revise com git diff."
            : allUndoable
              ? "Revise com git diff. Para desfazer esta tarefa: /undo"
              : "Revise com git diff. O /undo desfaz esta tarefa, exceto os arquivos marcados sem cópia."
        ));
      } else if (result.stopReason === "cancelled") {
        console.log(chalk.gray("Nenhum arquivo foi alterado."));
      }

      if (result.stopReason === "cost_limit" && costStop) {
        console.log(chalk.yellow(`Tarefa parada: ${escapeInvisible(costStop)}`));
      }

      if (result.stopReason === "limit_reached") {
        console.log(chalk.yellow(
          `Tarefa parada em ${result.steps} etapas, antes da resposta final. Peça para continuar ou ajuste MAX_AGENT_STEPS.`
        ));
      }

      const inputTokens = result.usage.inputTokens ?? 0;
      const outputTokens = result.usage.outputTokens ?? 0;
      const cachedTokens = result.usage.cachedInputTokens ?? 0;
      const cost = calculateCost({
        provider: chat.getProviderName(),
        model: provider.model,
        inputTokens,
        outputTokens,
        cachedInputTokens: cachedTokens,
        cacheWriteTokens: result.usage.cacheWriteTokens ?? 0
      });

      const mood: HubiMood = result.stopReason === "done"
        ? "done"
        : result.stopReason === "cancelled" ? "cancelled" : "limit";

      console.log(statusLine([
        `${hubiFace(mood)} agente`,
        provider.model,
        plural(result.steps, "etapa"),
        plural(result.toolCalls, "ferramenta"),
        // Cancelada antes da primeira resposta: sem consumo para mostrar.
        inputTokens + outputTokens > 0 ? tokenSummary(inputTokens, outputTokens, cachedTokens) : "",
        cost && inputTokens + outputTokens > 0 ? `custo estimado ${formatUSD(cost.totalCost)}${formatSaving(cost)}` : "",
        spendStatus(policy.costLimits)
      ], stdout.columns ?? 80));

      audit.record("task_end", {
        task: runId,
        provider: chat.getProviderName(),
        model: provider.model,
        stopReason: result.stopReason,
        steps: result.steps,
        toolCalls: result.toolCalls,
        inputTokens,
        outputTokens,
        estimatedCostUsd: cost?.totalCost ?? null,
        changedFiles: result.changedFiles,
        commandChangedFiles: result.commandChanges.map(change => change.path)
      });

      const durationMs = Date.now() - startedAt;

      if (durationMs >= minNoticeMs) {
        sendNotice("task_end", taskEndNotice({ project, result, durationMs, costUsd: cost?.totalCost ?? null }));
      }

      // Registra pedido, resposta e consumo na conversa (cria a sessão se preciso).
      chat.recordAgentRun(
        goal,
        agentSummary(result),
        result.usage
      );

      console.log();
    } catch (error) {
      markdown.end();
      activity.flush();
      audit.record("task_error", { task: runId, error: auditText(describeProviderError(error, provider.name)) });

      if (Date.now() - startedAt >= minNoticeMs) {
        sendNotice("task_error", taskErrorNotice(project, describeProviderError(error, provider.name), Date.now() - startedAt));
      }

      console.error(chalk.red(
        `\nErro no agente: ${describeProviderError(error, provider.name)}\n`
      ));

      // Alterações aprovadas antes do erro continuam no disco.
      if (task.files.length > 0) {
        console.log(chalk.yellow(
          `Arquivos já alterados: ${task.files.map(file => file.path).join(", ")}. Use /undo para reverter.\n`
        ));
      }
    } finally {
      interrupts.endTask();
      journal.discardIfEmpty(task);
    }
  };

  // Envia uma mensagem de chat simples, sem ferramentas, com streaming
  const runChat = async (input: string, images: ToolImage[] = []): Promise<void> => {
    const provider = chat.getProvider();

    if (!audit.healthy) {
      console.log(chalk.red("Auditoria indisponível: a política da empresa exige o registro. Reabra a CLI."));
      return;
    }

    const blocked = costBlock(chat.getProviderName(), provider.model);

    if (blocked) {
      console.log(chalk.red(escapeInvisible(blocked)));
      return;
    }

    audit.record("chat", {
      provider: chat.getProviderName(),
      model: provider.model,
      promptChars: input.length,
      ...(images.length > 0 ? { images: images.length } : {})
    });

    // O nome do provedor aparece numa linha própria com a primeira parte da resposta (até lá,
    // o spinner); a resposta vem em Markdown, formatada linha a linha.
    const header = `${taskHeader("chat", `${provider.name} ${provider.model}`)}\n`;
    const markdown = new MarkdownStream(stdout, symbols, RESPONSE_INDENT);
    stdout.write("\n");
    activity.think();

    let received = false;
    let lastUsage: TokenUsage | null = null;
    const signal = interrupts.startTask();

    try {
      const answer = await chat.send(
        input,
        token => {
          if (!received) {
            activity.flush();
            stdout.write(header);
          }

          received = true;
          markdown.write(token);
        },
        info => {
          markdown.endLine();
          activity.flush();
          printRetry(provider.name, info);
        },
        signal,
        usage => {
          lastUsage = usage;
          trackSpend(chat.getProviderName(), provider.model, usage);
        },
        images
      );

      if (!received) {
        activity.flush();
        stdout.write(header);
        markdown.write(answer || "(Resposta vazia)");
      }

      markdown.end();
      stdout.write("\n" + chatStatus(provider.model, lastUsage) + "\n\n");
    } catch (error) {
      markdown.end();
      activity.flush();

      if (signal.aborted) {
        console.log(chalk.yellow(
          "\n■ Resposta interrompida (não foi salva no histórico).\n"
        ));
      } else {
        console.error(chalk.red(
          `\nErro na API: ${describeProviderError(error, provider.name)}\n`
        ));
      }
    } finally {
      interrupts.endTask();
    }
  };

  try {
    while (true) {
      if (interrupts.exitRequested) {
        console.log(chalk.cyan(`\nAté mais!${asciiMode ? "" : " 👋"}`));
        break;
      }

      // Com cores num terminal interativo, a caixa de entrada; senão, o prompt simples.
      const boxed = inputBox.enabled;
      const prompt = boxed
        ? inputBox.open(boxInfo())
        : mode === "chat"
          ? `${chalk.gray("chat")} ${chalk.green.bold(symbols.prompt)} `
          : `${chalk.green.bold(symbols.prompt)} `;

      waitingAtHome = atHome && boxed;
      const line = await interrupts.ask(prompt);
      waitingAtHome = false;

      if (line !== null && line.trim()) {
        atHome = false;
      }

      if (line === null) {
        if (boxed) {
          inputBox.dismiss(prompt, interruptedLine);
          interruptedLine = "";
        }

        if (!interrupts.exitRequested) {
          console.log(chalk.gray("\n(Ctrl+C de novo para sair, ou /exit)"));
        }
        continue;
      }

      if (boxed) {
        inputBox.submit(prompt, line, mode);
      } else {
        reflowSubmittedLine(stdout, prompt, line);
      }

      const input = line.trim();

      if (!input) {
        continue;
      }

      const [command, ...args] = input.split(/\s+/);
      const argument = args.join(" ");

      // Sair do programa
      if (command === "/exit" || command === "/quit") {
        console.log(chalk.cyan(`\nAté mais!${asciiMode ? "" : " 👋"}`));
        break;
      }

      // Ajuda
      if (command === "/help") {
        showHelp();
        continue;
      }

      // Listar provedores ou modelos de um provedor
      if (command === "/models") {
        if (!argument) {
          console.log(chalk.yellow("\nProvedores:\n"));

          providerNames.forEach((name, index) => {
            console.log(
              `${index + 1}. ${name} ` +
              (!isProviderAllowed(name)
                ? chalk.gray("(bloqueado pela política)")
                : available.includes(name)
                  ? chalk.green("✓")
                  : chalk.gray(`(sem ${keys[name]})`))
            );
          });

          console.log(chalk.gray(
            "\nUse /models openai para ver os modelos.\n"
          ));

          continue;
        }

        const selected = resolveProvider(argument);

        if (!selected) {
          console.log(chalk.red(
            "Provedor desconhecido."
          ));
          continue;
        }

        const models = modelsFor(selected);

        console.log(chalk.yellow(
          `\nModelos configurados para ${selected}:\n`
        ));

        if (models.length === 0) {
          console.log(chalk.gray(
            "Nenhum modelo configurado."
          ));
        }

        models.forEach((model, index) => {
          const isCurrent =
            selected === chat.getProviderName() &&
            model === chat.getProvider().model;
        
          const marker = isCurrent
            ? chalk.green(" ← atual")
            : "";
        
          console.log(`${index + 1}. ${model}${marker}`);
        });

        console.log();
        continue;
      }

      // Selecionar um modelo do provedor atual
      if (command === "/use") {
        const currentName = chat.getProviderName();
        const models = modelsFor(currentName);

        const selectedIndex = Number(argument) - 1;

        const selectedModel =
          argument.trim() !== "" &&
          Number.isInteger(selectedIndex) &&
          selectedIndex >= 0
            ? models[selectedIndex]
            : models.find(model => model === argument);

        if (!selectedModel) {
          console.log(chalk.red(
            "Modelo inválido."
          ));

          console.log(chalk.gray(
            `Use /models ${currentName} para consultar.`
          ));

          continue;
        }

        const provider = createProvider(currentName);
        provider.model = selectedModel;

        chat.newConversation(provider, currentName);

        console.log(chalk.green(
          `✓ Modelo selecionado: ${selectedModel}`
        ));

        console.log(chalk.gray(
          "Nova conversa iniciada. A anterior foi preservada."
        ));

        continue;
      }

      if (command === "/workspace") {
        console.log(chalk.cyan(
          `Workspace atual: ${workspace.root}`
        ));
        continue;
      }

      if (command === "/files") {
        try {
          printFileList(listProjectFiles(workspace));
        } catch (error) {
          printError(
            error instanceof Error ? error.message : String(error)
          );
        }

        continue;
      }

      if (command === "/read") {
        const filePath = input.slice("/read".length).trim();

        if (!filePath) {
          console.log(chalk.yellow(
            "Uso: /read src/arquivo.ts"
          ));
          continue;
        }

        try {
          const content = await readProjectFile(
            workspace,
            filePath
          );

          // O arquivo pode ser de terceiros: sequências de terminal nele aparecem como texto.
          console.log(chalk.cyan(
            `\n── ${escapeInvisible(filePath)} ──\n`
          ));

          console.log(escapeInvisible(content));
          console.log();
        } catch (error) {
          console.log(chalk.red(
            error instanceof Error ? error.message : String(error)
          ));
        }

        continue;
      }


      // Mostrar modelo atual
      if (command === "/current") {
        const provider = chat.getProvider();

        console.log(chalk.cyan(
          `${provider.name} • ${provider.model}${effortLabel(provider, " • ")}`
        ));

        const id = chat.getSessionId();

        console.log(chalk.gray(
          id === null
            ? "Conversa ainda não salva."
            : `Sessão: #${id}`
        ));

        continue;
      }

      // Iniciar nova conversa
      if (command === "/new") {
        const name = chat.getProviderName();
        const currentModel = chat.getProvider().model;

        const provider = createProvider(name);
        provider.model = currentModel;

        chat.newConversation(provider, name);

        console.log(chalk.green(
          "✓ Nova conversa iniciada."
        ));

        continue;
      }

      // Trocar provedor
      if (command === "/model") {
        const selected = resolveProvider(argument);

        if (!selected) {
          console.log(chalk.yellow(
            "Exemplo: /model claude ou /model 2"
          ));
          continue;
        }

        if (!isProviderAllowed(selected)) {
          console.log(chalk.red(`O provedor ${selected} não é permitido pela política da empresa.`));
          continue;
        }

        if (!available.includes(selected)) {
          console.log(chalk.red(
            `Configure ${keys[selected]} no .env`
          ));
          continue;
        }

        chat.newConversation(
          createProvider(selected),
          selected
        );

        console.log(chalk.green(
          `✓ Provedor: ${chat.getProvider().name}`
        ));

        console.log(chalk.gray(
          `Modelo: ${chat.getProvider().model}`
        ));

        continue;
      }

      // Listar sessões salvas
      if (command === "/sessions") {
        const sessions = listSessionsWithCount();

        console.log(chalk.yellow("\nConversas:\n"));

        if (sessions.length === 0) {
          console.log(chalk.gray(
            "Nenhuma conversa salva."
          ));
        }

        for (const session of sessions) {
          const marker =
            session.id === chat.getSessionId()
              ? chalk.green("●")
              : " ";

          console.log(
            `${marker} #${session.id} | ` +
            `${escapeInvisible(session.title)} | ` +
            `${session.provider} | ` +
            `${session.message_count} mensagens`
          );
        }

        console.log();
        continue;
      }

      // Mostrar sessão atual
      if (command === "/session") {
        const id = chat.getSessionId();

        if (id === null) {
          console.log(chalk.gray(
            "Conversa ainda não salva."
          ));
        } else {
          const session = getSession(id);

          console.log(
            session
              ? `#${session.id} • ${escapeInvisible(session.title)}`
              : "Sessão não encontrada."
          );
        }

        continue;
      }

      // Recuperar conversa existente
      if (command === "/resume") {
        const id = parseId(argument);

        if (id === null) {
          console.log(chalk.red(
            "Use /resume 2"
          ));
          continue;
        }

        const session = getSession(id);

        if (!session) {
          console.log(chalk.red(
            "Sessão não encontrada."
          ));
          continue;
        }

        if (!isModelAllowed(session.provider, session.model)) {
          console.log(chalk.red(
            `Esta conversa usa ${session.provider} · ${escapeInvisible(session.model)}, que a política da empresa não permite.`
          ));
          continue;
        }

        if (!available.includes(session.provider)) {
          console.log(chalk.red(
            `Configure ${keys[session.provider]} no .env`
          ));
          continue;
        }

        const provider = createProvider(session.provider);
        provider.model = session.model;

        chat.setSession(
          session.id,
          provider,
          session.provider
        );

        console.log(chalk.green(
          `✓ Conversa #${id} recuperada`
        ));

        console.log(chalk.gray(
          `${provider.name} • ${provider.model}`
        ));

        continue;
      }
      
      if (command === "/stats") {
        console.log("\n" + formatStats(getGlobalStats(), getProviderStats(), getModelStats(), stdout.columns ?? 80) + "\n");
        continue;
      }

      if (command === "/usage") {
        const sessionId = chat.getSessionId();

        if (sessionId === null) {
          console.log(chalk.yellow(
            "Esta conversa ainda não possui consumo registrado."
          ));
          continue;
        }

        const provider = chat.getProvider();
        console.log("\n" + formatUsage(
          sessionId,
          `${provider.name} ${provider.model}`,
          getSessionUsage(sessionId),
          stdout.columns ?? 80
        ) + "\n");
        continue;
      }

      if (command === "/costs") {
        const sessionId = chat.getSessionId();

        if (sessionId === null) {
          console.log(chalk.yellow(
            "Esta conversa ainda não possui consumo registrado."
          ));
          continue;
        }

        const usage = getSessionUsage(sessionId);

        if (usage.measured_requests === 0) {
          console.log(chalk.yellow(
            "Nenhuma requisição com métricas encontrada."
          ));
          continue;
        }

        // Cada modelo com o seu preço: a sessão pode ter trocado de modelo no meio.
        const inputs = getSessionUsageByModel(sessionId).map(group => ({
          provider: group.provider,
          model: group.model,
          inputTokens: group.input_tokens,
          outputTokens: group.output_tokens,
          cachedInputTokens: group.cached_input_tokens,
          cacheWriteTokens: group.cache_write_tokens
        }));
        const panel = formatCosts(sessionId, inputs, usage.measured_requests < usage.requests, stdout.columns ?? 80);

        console.log(panel === null
          ? chalk.yellow(`Preços não configurados para ${combineCosts(inputs).unpriced.join(", ")}.`)
          : "\n" + panel + "\n");
        continue;
      }

      // Servidores MCP da política: conecta (se ainda não conectou) e mostra o estado.
      if (command === "/mcp") {
        if (!mcp || !policy.mcp) {
          console.log(chalk.gray("Nenhum servidor MCP na política da empresa. Quem administra cadastra servidores na chave \"mcp\" da política."));
          continue;
        }

        const signal = interrupts.startTask();
        activity.think("conectando aos servidores MCP");

        try {
          const found = await mcp.tools(signal);
          activity.flush();

          for (const change of found.changes) {
            audit.record("mcp_tool_changed", { server: change.server, tool: change.tool, change: change.kind });
          }

          for (const item of found.errors) {
            audit.record("mcp_unavailable", { server: item.server, error: auditText(item.message) });
          }

          console.log("\n" + formatMcp({ servers: policy.mcp, status: mcp.status(), ...found }, stdout.columns ?? 80) + "\n");
        } catch (error) {
          activity.flush();
          console.log(chalk.yellow(signal.aborted ? "Consulta interrompida." : `MCP: ${escapeInvisible(error instanceof Error ? error.message : String(error))}`));
        } finally {
          interrupts.endTask();
        }

        continue;
      }

      // Gasto de todas as conversas (registro de gastos), com o uso dos limites da política.
      if (command === "/spend") {
        console.log(spendReport(policy.costLimits));
        continue;
      }



      // Mostrar histórico
      if (command === "/history") {
        const history = chat.getHistory();

        if (history.length === 0) {
          console.log(chalk.gray(
            "Histórico vazio."
          ));
        }

        for (const message of history) {
          const label =
            message.role === "user" ? "Você" : "IA";

          console.log(
            chalk.cyan(`\n${label}: `) +
            escapeInvisible(message.content)
          );
        }

        console.log();
        continue;
      }

      // Limpar mensagens da conversa
      if (command === "/clear") {
        const confirmation = (
          await interrupts.ask(
            chalk.yellow(
              "Apagar mensagens desta conversa? (s/N) "
            )
          ) ?? ""
        ).trim().toLowerCase();

        if (confirmation === "s") {
          chat.clear();

          console.log(chalk.green(
            "✓ Histórico apagado."
          ));
        } else {
          console.log(chalk.gray(
            "Operação cancelada."
          ));
        }

        continue;
      }

      // Excluir uma conversa
      if (command === "/delete") {
        const id = parseId(argument);

        if (id === null) {
          console.log(chalk.red(
            "Use /delete 2"
          ));
          continue;
        }

        const session = getSession(id);

        if (!session) {
          console.log(chalk.red(
            "Sessão não encontrada."
          ));
          continue;
        }

        const confirmation = (
          await interrupts.ask(
            chalk.yellow(
              `Excluir permanentemente #${id} ` +
              `"${escapeInvisible(session.title)}"? (s/N) `
            )
          ) ?? ""
        ).trim().toLowerCase();

        if (confirmation !== "s") {
          console.log(chalk.gray(
            "Operação cancelada."
          ));
          continue;
        }

        const deleted = deleteSession(id);

        if (deleted && chat.getSessionId() === id) {
          const name = chat.getProviderName();
          const currentModel = chat.getProvider().model;

          const provider = createProvider(name);
          provider.model = currentModel;

          chat.newConversation(provider, name);
        }

        console.log(
          deleted
            ? chalk.green("✓ Conversa excluída.")
            : chalk.red("Não foi possível excluir.")
        );

        continue;
      }

      // Executar o Coding Agent (alterações exigem aprovação)
      if (command === "/agent") {
        const goal = input.slice("/agent".length).trim();

        if (!goal) {
          console.log(chalk.yellow(
            "Uso: /agent explique como funciona o sistema de sessões"
          ));
          continue;
        }

        const attached = attachPromptImages(goal, chat.getProvider().readsImages === true, workspace.root);

        if (attached) {
          await runAgentTask(attached.text, attached.images.map(item => item.image));
        }

        continue;
      }

      // Mensagem avulsa no chat simples, sem ferramentas
      if (command === "/chat") {
        const message = input.slice("/chat".length).trim();

        if (!message) {
          console.log(chalk.yellow("Uso: /chat explique o que é uma closure"));
          continue;
        }

        const attached = attachPromptImages(message, chat.getProvider().readsImages === true, workspace.root);

        if (attached) {
          await runChat(attached.text, attached.images.map(item => item.image));
        }

        continue;
      }

      // Esforço de raciocínio do Claude
      if (command === "/effort") {
        if (argument) {
          const level = parseEffort(argument);

          if (!level) {
            console.log(chalk.red(`Use /effort ${EFFORT_LEVELS.join(", ")}.`));
            continue;
          }

          setClaudeEffort(level);
          console.log(chalk.green(`Esforço do Claude: ${level}.`));
          console.log(chalk.gray("O próximo pedido não aproveita o cache de prompt, porque o esforço faz parte dele."));
        } else {
          console.log(chalk.cyan(`Esforço do Claude: ${getClaudeEffort()}`));
          console.log(chalk.gray(
            "low responde mais rápido e gasta menos; high, xhigh e max pensam mais, demoram e custam mais.\n" +
            `Níveis: ${EFFORT_LEVELS.join(", ")}. Padrão: ANTHROPIC_EFFORT no .env, ou medium.`
          ));
        }

        const provider = chat.getProvider();

        if (provider.name !== "Claude" || !supportsEffort(provider.model)) {
          console.log(chalk.gray(`Vale para o Claude; ${provider.name} • ${provider.model} não usa esta opção.`));
        }

        continue;
      }

      // Ligar/desligar o modo mentor (o agente explica e ensina enquanto trabalha)
      if (command === "/mentor") {
        const arg = argument.trim().toLowerCase();
        const wantOn = arg === "on" || arg === "ligar" || arg === "sim";
        const wantOff = arg === "off" || arg === "desligar" || arg === "nao" || arg === "não";

        if (arg && !wantOn && !wantOff) {
          console.log(chalk.red("Use /mentor, /mentor on ou /mentor off."));
          continue;
        }

        if (!personalizationAllowed()) {
          console.log(chalk.yellow("Modo mentor desligado pela política da empresa (personalInstructions: false)."));
          continue;
        }

        if (wantOn || wantOff) {
          setMentor(wantOn);
          console.log(chalk.green(`Modo mentor ${wantOn ? "ligado" : "desligado"}.`));
          console.log(chalk.gray("O próximo pedido não aproveita o cache de prompt, porque o modo faz parte dele."));
        } else {
          console.log(chalk.cyan(`Modo mentor: ${mentorEnabled() ? "ligado" : "desligado"}.`));
          console.log(chalk.gray(
            "Ligado, o agente explica o porquê de cada escolha e aponta o que estudar. Use /mentor on ou /mentor off.\n" +
            `Instruções pessoais extras: edite ${instructionsPath()}.`
          ));
        }

        continue;
      }

      // Modo de permissão do agente: perguntar (padrão), edicoes ou livre
      if (command === "/permissions") {
        const arg = argument.trim();

        if (!arg) {
          console.log(chalk.cyan(`Permissões: ${describePermissionMode(permissionMode())}.`));
          console.log(chalk.gray("Use /permissions perguntar, /permissions edicoes ou /permissions livre. A escolha fica guardada."));
          continue;
        }

        const next = parsePermissionMode(arg);

        if (!next) {
          console.log(chalk.red("Use /permissions perguntar, /permissions edicoes ou /permissions livre."));
          continue;
        }

        setPermissionMode(next);
        audit.record("permissions", { mode: next });
        console.log((next === "livre" ? chalk.yellow : chalk.green)(`Permissões: ${describePermissionMode(next)}.`));

        if (next === "livre") {
          console.log(chalk.yellow(
            "Cuidado: um arquivo ou página com instruções escondidas pode fazer o agente agir sozinho. " +
            "Use em projetos em que você confia."
          ));
        }

        continue;
      }

      // Avisos pelo Telegram quando uma tarefa longa termina ou espera aprovação
      if (command === "/notify") {
        const arg = argument.trim().toLowerCase();
        const wantOn = arg === "on" || arg === "ligar" || arg === "sim";
        const wantOff = arg === "off" || arg === "desligar" || arg === "nao" || arg === "não";
        const wantTest = arg === "test" || arg === "teste";

        if (arg && !wantOn && !wantOff && !wantTest) {
          console.log(chalk.red("Use /notify, /notify on, /notify off ou /notify test."));
          continue;
        }

        const state = notifyState();

        if (state === "policy") {
          console.log(chalk.yellow("Avisos desligados pela política da empresa (notifications: false)."));
          continue;
        }

        if (state === "unconfigured") {
          console.log(chalk.yellow("Avisos pelo Telegram não configurados."));
          console.log(chalk.gray(
            "1. No Telegram, fale com @BotFather, mande /newbot e copie o token.\n" +
            "2. Mande qualquer mensagem ao seu bot e abra https://api.telegram.org/bot<TOKEN>/getUpdates para ver o \"chat\":{\"id\":...}.\n" +
            "3. Coloque TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID no .env da pasta de configuração e reabra a CLI."
          ));
          continue;
        }

        if (wantOn || wantOff) {
          setNotify(wantOn);
          console.log(chalk.green(`Avisos pelo Telegram ${wantOn ? "ligados" : "desligados"}.`));
          continue;
        }

        if (wantTest) {
          const config = telegramConfig();

          if (!config) {
            continue;
          }

          console.log(chalk.gray("Enviando aviso de teste..."));
          const result = await sendTelegram(`🔔 ai-hub · ${basename(workspace.root)}\nAviso de teste: os avisos estão funcionando.`, config);
          audit.record("notify", { kind: "test", ok: result.ok });
          lastNoticeError = result.ok ? null : result.error;
          console.log(result.ok
            ? chalk.green("Aviso enviado. Confira o Telegram.")
            : chalk.red(`Falha ao enviar: ${escapeInvisible(result.error)}`));
          continue;
        }

        console.log(chalk.cyan(`Avisos pelo Telegram: ${state === "on" ? "ligados" : "desligados"}.`));
        console.log(chalk.gray(
          `Avisa quando uma tarefa de ${notifyMinSeconds()} s ou mais termina e quando uma aprovação espera esse tempo ` +
          "(AI_HUB_NOTIFY_MIN_SECONDS). Só um resumo, nunca código. Use /notify on, /notify off ou /notify test."
        ));

        if (lastNoticeError) {
          console.log(chalk.red(`Último envio falhou: ${escapeInvisible(lastNoticeError)}`));
        }

        continue;
      }

      // Alternar entre agente (padrão) e chat simples
      if (command === "/mode") {
        if (argument === "agent" || argument === "agente") {
          mode = "agent";
        } else if (argument === "chat") {
          mode = "chat";
        } else if (argument) {
          console.log(chalk.red("Use /mode agent ou /mode chat."));
          continue;
        }

        console.log(chalk.cyan(describeMode(mode)));
        continue;
      }

      // Histórico das chamadas de ferramentas do agente neste workspace
      if (command === "/log") {
        if (argument) {
          const id = parseId(argument);
          const call = id === null ? null : getToolCall(workspace.root, id);

          if (!call) {
            console.log(chalk.red("Registro não encontrado. Use /log para ver os IDs."));
          } else {
            printToolCallDetail(call);
          }
        } else {
          printToolCallList(listToolCalls(workspace.root));
        }

        continue;
      }

      // Desfazer as alterações da última tarefa do agente
      if (command === "/undo") {
        await undoLastTask(interrupts, workspace, journal, audit);
        continue;
      }

      // Comando desconhecido
      if (input.startsWith("/")) {
        console.log(chalk.red(
          "Comando desconhecido. Use /help."
        ));
        continue;
      }

      // Mensagem livre: vai para o modo atual, com as imagens cujo caminho veio no texto
      const attached = attachPromptImages(input, chat.getProvider().readsImages === true, workspace.root);

      if (!attached) {
        continue;
      }

      if (mode === "agent") {
        await runAgentTask(attached.text, attached.images.map(item => item.image));
      } else {
        await runChat(attached.text, attached.images.map(item => item.image));
      }
    }
  } finally {
    process.off("SIGINT", onInterrupt);
    process.off("unhandledRejection", onUnhandled);
    await mcp?.closeAll();
    stdout.off("resize", onResize);
    rl.close();
  }
}
