import type { AgentRunResult } from "../agents/agent-loop.js";
import type { ApprovalRequest } from "../agents/tool-registry.js";
import { isCloudConfigured } from "../config/cloud.js";
import type { ProviderName } from "../config/models.js";
import { hashContent } from "../tools/edit-file.js";
import { CHANGE_LABELS } from "../workspace/workspace-snapshot.js";
import { auditText } from "./audit.js";

// Partes de uma tarefa do agente iguais no terminal e no `ai-hub serve`.

// O que configurar no .env para usar cada provedor: a chave de API ou, nas nuvens da empresa,
// a região (Bedrock) e o projeto (Vertex); as credenciais vêm do login da AWS ou do Google.
export const providerKeys: Record<ProviderName, string> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY",
  grok: "XAI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  bedrock: "BEDROCK_REGION",
  vertex: "VERTEX_PROJECT_ID"
};

export function isConfigured(name: ProviderName): boolean {
  return name === "bedrock" || name === "vertex"
    ? isCloudConfigured(name)
    : Boolean(process.env[providerKeys[name]]?.trim());
}

// Texto salvo no histórico: resposta final mais o que de fato mudou.
export function agentSummary(result: AgentRunResult): string {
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

// O que foi aprovado ou negado, para a auditoria: caminhos, comandos e hashes, sem conteúdo.
export function approvalSummary(request: ApprovalRequest): Record<string, unknown> {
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

  if (request.kind === "browser") {
    return { kind: "browser", action: auditText(request.action), url: auditText(request.url) };
  }

  if (request.kind === "mcp") {
    // Sem os argumentos: só o tamanho e o hash, para comparar com o que o servidor registrar.
    const args = JSON.stringify(request.args);
    return { kind: "mcp", server: request.server, tool: request.tool, argsChars: args.length, argsSha256: hashContent(args) };
  }

  return { kind: "command", command: auditText(request.command), isolated: request.isolated };
}
