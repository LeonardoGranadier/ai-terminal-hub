import type { ApprovalRequest } from "../agents/tool-registry.js";
import { readStringPref, writeStringPref } from "./preferences.js";

// Modos de permissão do agente, escolhidos pelo usuário com /permissions:
//
// - "perguntar" (padrão): toda edição, comando, commit e ferramenta MCP pede aprovação; comandos
//   só da lista fechada, isolados no Linux; leitura e escrita só dentro do projeto, sem arquivos
//   sensíveis; segredos omitidos das saídas.
// - "edicoes": como "perguntar", mas edições e criações de arquivos são aprovadas sozinhas.
// - "livre": sem nenhuma dessas travas. Nada pede aprovação; run_command roda qualquer comando
//   num shell, sem isolamento e com o ambiente completo (inclusive as chaves); o agente lê e
//   grava em qualquer pasta, inclusive .env e chaves; as saídas vão ao modelo sem o filtro de
//   segredos. Um arquivo do projeto com instruções escondidas pode fazer o agente agir sozinho.
//
// Ordem de decisão: a escolha da sessão (/permissions), depois AI_HUB_PERMISSIONS, depois a
// escolha guardada em preferencias.json, senão "perguntar".

export type PermissionMode = "perguntar" | "edicoes" | "livre";

export const PERMISSION_MODES: PermissionMode[] = ["perguntar", "edicoes", "livre"];

const ALIASES: Record<string, PermissionMode> = {
  perguntar: "perguntar",
  ask: "perguntar",
  padrao: "perguntar",
  "padrão": "perguntar",
  edicoes: "edicoes",
  "edições": "edicoes",
  edits: "edicoes",
  "accept-edits": "edicoes",
  livre: "livre",
  free: "livre",
  bypass: "livre",
  yolo: "livre"
};

export function parsePermissionMode(text: string | null | undefined): PermissionMode | null {
  return ALIASES[text?.trim().toLowerCase() ?? ""] ?? null;
}

let session: PermissionMode | null = null;

export function permissionMode(env: NodeJS.ProcessEnv = process.env): PermissionMode {
  return session ?? parsePermissionMode(env.AI_HUB_PERMISSIONS) ?? parsePermissionMode(readStringPref("permissions")) ?? "perguntar";
}

// Troca o modo e guarda entre sessões.
export function setPermissionMode(mode: PermissionMode): void {
  session = mode;
  writeStringPref("permissions", mode);
}

// Fixa o modo só nesta execução, sem gravar a preferência (o `ai-hub serve` começa em
// "perguntar", não importa o que o terminal guardou).
export function overridePermissionMode(mode: PermissionMode): void {
  session = mode;
}

// Só para os testes: volta a ler o ambiente e o arquivo.
export function resetPermissionSession(): void {
  session = null;
}

export function isFreeMode(): boolean {
  return permissionMode() === "livre";
}

// O pedido é aprovado sem perguntar no modo atual?
export function autoApproves(request: ApprovalRequest, mode: PermissionMode = permissionMode()): boolean {
  return mode === "livre" || (mode === "edicoes" && request.kind === "file");
}

export function describePermissionMode(mode: PermissionMode): string {
  if (mode === "livre") {
    return "livre: nada pede aprovação, qualquer comando roda num shell sem isolamento, o agente lê e grava em qualquer pasta (inclusive .env e chaves) e as saídas vão ao modelo sem o filtro de segredos";
  }

  if (mode === "edicoes") {
    return "edições: edições e arquivos novos são aprovados sozinhos; comandos, commits e ferramentas MCP ainda perguntam";
  }

  return "perguntar: toda edição, comando, commit e ferramenta MCP pede aprovação";
}
