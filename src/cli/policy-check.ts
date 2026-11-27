import { readFileSync } from "node:fs";
import { loadPolicy, parsePolicy, systemPolicyPath, type Policy } from "../config/policy.js";
import { escapeInvisible } from "../core/safe-text.js";
import { sandboxState } from "../tools/sandbox.js";

// `ai-hub policy-check [arquivo]`: para quem administra. Valida uma política e mostra o que
// ela libera, sem abrir a CLI, sem banco local e sem criar configuração. Sem arquivo, mostra a
// política que vale nesta máquina (a do sistema mais a de AI_HUB_POLICY).

export const POLICY_CHECK_USAGE = [
  "Uso: ai-hub policy-check [arquivo.json]",
  "",
  "Valida a política e mostra o que ela libera. Sem arquivo, usa a que vale nesta máquina:",
  `${systemPolicyPath()} e, se definida, a de AI_HUB_POLICY.`,
  "Código de saída 0 com a política válida, 1 com erro (a CLI não abriria)."
].join("\n");

const list = (items: string[]) => (items.length > 0 ? items.join(", ") : "nenhum");

export function describePolicy(policy: Policy): string {
  if (policy.sources.length === 0) {
    return "Nenhuma política nesta máquina: tudo liberado, conforme o .env de cada usuário.";
  }

  const lines = [
    `Política válida: ${policy.sources.join(", ")}`,
    "",
    `Provedores:       ${policy.providers ? list(policy.providers) : "todos"}`
  ];

  for (const [provider, models] of Object.entries(policy.models)) {
    lines.push(`  modelos ${provider}: ${list(models ?? [])}`);
  }

  for (const [provider, url] of Object.entries(policy.baseUrls)) {
    lines.push(`  endereço ${provider}: ${url}`);
  }

  const fromUser = "a do .env do usuário";
  const { bedrock, vertex } = policy.cloud;

  if (bedrock) {
    lines.push(`  bedrock: região ${bedrock.region ?? fromUser}`);
  }

  if (vertex) {
    lines.push(`  vertex: projeto ${vertex.projectId ?? fromUser}, região ${vertex.region ?? "a do .env do usuário (padrão global)"}`);
  }

  lines.push(
    `Comandos:         ${policy.runCommand ? "permitidos, com aprovação" : "desligados (runCommand: false)"}`,
    `Personalização:   ${policy.personalInstructions ? "modo mentor e instrucoes.md permitidos" : "desligados (personalInstructions: false)"}`,
    `Imagens:          ${policy.images ? "o agente pode ler imagens e enviá-las ao provedor" : "desligadas (images: false)"}`,
    `Navegador:        ${policy.browser ? "o agente pode abrir sites num navegador próprio" : "desligado (browser: false)"}`,
    `Avisos:           ${policy.notifications ? "avisos pelo Telegram permitidos" : "desligados (notifications: false)"}`,
    `Isolamento:       ${describeSandboxPolicy(policy)}`,
    `  nesta máquina:  ${machineSandbox(policy)}`,
    `Histórico:        criptografado, ${policy.historyEncryption === "required"
      ? "com a chave obrigatoriamente no cofre do sistema ou em AI_HUB_DB_KEY (historyEncryption: \"required\")"
      : "com a chave no cofre do sistema, ou num arquivo quando não houver cofre"}`,
    `Auditoria:        ${policy.auditLog ?? "desligada"}`,
    `Retenção:         ${policy.retentionDays === null ? "sem prazo" : `${policy.retentionDays} dia(s)`}`
  );

  const limits = Object.entries(policy.costLimits).map(([key, value]) => `${key} US$ ${value}`);
  lines.push(`Limites de custo: ${limits.length > 0 ? limits.join(", ") : "nenhum"}`);

  if (policy.mcp === null) {
    lines.push("MCP:              desligado");
  } else {
    const servers = Object.entries(policy.mcp);
    lines.push(`MCP:              ${servers.length === 0 ? "nenhum servidor" : `${servers.length} servidor(es)`}`);

    for (const [name, server] of servers) {
      lines.push(`  ${name}: ${server.command ? `local, ${[server.command, ...server.args].join(" ")}` : `remoto, ${server.url}`}`);

      if (server.command) {
        lines.push(`    isolado: ${server.network ? "com internet" : "sem internet (network: false)"}`);
      }
      lines.push(`    ferramentas: ${server.tools ? list(server.tools) : "todas as do servidor"}`);
      lines.push(`    sem pergunta: ${list(server.autoApprove)}`);

      const variables = [...server.env, ...Object.entries(server.headersFromEnv).map(([header, variable]) => `${variable} (cabeçalho ${header})`)];
      lines.push(`    variáveis: ${list(variables)}`);
    }
  }

  return lines.map(escapeInvisible).join("\n");
}

export function runPolicyCheck(args: string[]): number {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(POLICY_CHECK_USAGE);
    return 0;
  }

  if (args.length > 1) {
    console.error(POLICY_CHECK_USAGE);
    return 1;
  }

  try {
    const policy = args[0]
      ? parsePolicy(readFileSync(args[0], "utf8"), args[0])
      : loadPolicy();

    console.log(describePolicy(policy));
    return 0;
  } catch (error) {
    console.error(`Política inválida: ${escapeInvisible(error instanceof Error ? error.message : String(error))}`);
    console.error("Com essa política, a CLI não abre. Corrija o arquivo e rode o policy-check de novo.");
    return 1;
  }
}

function machineSandbox(policy: Policy): string {
  const state = sandboxState(policy);

  if (state.mode === "off") {
    return "não se aplica";
  }

  return state.isolated ? "disponível (bubblewrap)" : `indisponível: ${state.reason}`;
}

function describeSandboxPolicy(policy: Policy): string {
  const network = policy.sandboxNetwork === true ? "com internet" : "sem internet";
  const mac = policy.sandboxMacExperimental === true ? "; macOS experimental ligado (não verificado em Mac real)" : "";

  switch (policy.sandbox ?? "auto") {
    case "off":
      return "desligado (sandbox: \"off\")";
    case "required":
      return `obrigatório, ${network} (sem bubblewrap, os comandos não rodam)${mac}`;
    default:
      return `quando disponível, ${network} (sandbox: "auto")${mac}`;
  }
}
