import { existsSync, readFileSync } from "node:fs";
import { posix, win32 } from "node:path";
import { getConfiguredModels, providerNames, type ProviderName } from "./models.js";

// Política da empresa: quais provedores e modelos podem ser usados, por qual endereço (API
// direta ou gateway próprio) e se comandos podem ser executados. A TI instala o arquivo numa
// pasta do sistema, que o usuário comum não altera. AI_HUB_POLICY aponta para uma política
// adicional, que só consegue apertar as regras, nunca afrouxar.
//
// É uma proteção local: quem controla a máquina pode rodar uma cópia alterada da CLI. Para
// garantir o bloqueio, a empresa também restringe a rede ou só emite chaves válidas no gateway.

export interface Policy {
  // Arquivos aplicados (vazio: sem política).
  sources: string[];
  // null: todos os provedores.
  providers: ProviderName[] | null;
  models: Partial<Record<ProviderName, string[]>>;
  baseUrls: Partial<Record<ProviderName, string>>;
  runCommand: boolean;
  // Arquivo JSONL de auditoria ("~" e "{user}" são expandidos); null: desligada.
  auditLog: string | null;
  // Dias que o histórico local (conversas, /undo, /log) é mantido; null: sem prazo.
  retentionDays: number | null;
  // Limites de gasto em US$ (estimado pelos preços cadastrados); vazio: sem limite.
  costLimits: CostLimits;
}

export interface CostLimits {
  dailyUsd?: number;
  monthlyUsd?: number;
  taskUsd?: number;
}

const costLimitKeys = ["dailyUsd", "monthlyUsd", "taskUsd"] as const;

export const NO_POLICY: Policy = {
  sources: [], providers: null, models: {}, baseUrls: {}, runCommand: true, auditLog: null, retentionDays: null, costLimits: {}
};

export function systemPolicyPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string {
  if (platform === "win32") {
    return win32.join(env.ProgramData || "C:\\ProgramData", "ai-hub", "policy.json");
  }

  if (platform === "darwin") {
    return "/Library/Application Support/ai-hub/policy.json";
  }

  return "/etc/ai-hub/policy.json";
}

const knownKeys = new Set(["version", "providers", "models", "baseUrls", "runCommand", "auditLog", "retentionDays", "costLimits"]);

// Valida com rigor: uma política com erro de digitação não pode virar "sem restrições".
export function parsePolicy(text: string, source: string): Policy {
  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Política ${source}: JSON inválido.`);
  }

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`Política ${source}: o conteúdo deve ser um objeto JSON.`);
  }

  const data = raw as Record<string, unknown>;
  const fail = (message: string): never => {
    throw new Error(`Política ${source}: ${message}`);
  };

  for (const key of Object.keys(data)) {
    if (!knownKeys.has(key)) {
      fail(`chave desconhecida "${key}". Aceitas: ${[...knownKeys].join(", ")}.`);
    }
  }

  if (data.version !== undefined && data.version !== 1) {
    fail("versão não suportada (use \"version\": 1).");
  }

  const policy: Policy = { ...NO_POLICY, sources: [source], models: {}, baseUrls: {}, costLimits: {} };

  if (data.providers !== undefined) {
    if (!Array.isArray(data.providers) || data.providers.length === 0) {
      fail("\"providers\" deve ser uma lista com pelo menos um provedor.");
    }

    policy.providers = (data.providers as unknown[]).map(name => providerName(name, fail));
  }

  if (data.models !== undefined) {
    for (const [name, list] of Object.entries(objectField(data.models, "models", fail))) {
      if (!Array.isArray(list) || list.length === 0 || !list.every(model => typeof model === "string" && model.trim())) {
        fail(`"models.${name}" deve ser uma lista de nomes de modelos.`);
      }

      policy.models[providerName(name, fail)] = (list as string[]).map(model => model.trim());
    }
  }

  if (data.baseUrls !== undefined) {
    for (const [name, url] of Object.entries(objectField(data.baseUrls, "baseUrls", fail))) {
      policy.baseUrls[providerName(name, fail)] = validBaseUrl(url, `baseUrls.${name}`, fail);
    }
  }

  if (data.runCommand !== undefined) {
    if (typeof data.runCommand !== "boolean") {
      fail("\"runCommand\" deve ser true ou false.");
    }

    policy.runCommand = data.runCommand as boolean;
  }

  if (data.auditLog !== undefined) {
    if (typeof data.auditLog !== "string" || !data.auditLog.trim()) {
      fail("\"auditLog\" deve ser o caminho do arquivo de auditoria.");
    }

    policy.auditLog = (data.auditLog as string).trim();
  }

  if (data.retentionDays !== undefined) {
    if (!Number.isInteger(data.retentionDays) || (data.retentionDays as number) < 1) {
      fail("\"retentionDays\" deve ser um número inteiro de dias (1 ou mais).");
    }

    policy.retentionDays = data.retentionDays as number;
  }

  if (data.costLimits !== undefined) {
    const limits = objectField(data.costLimits, "costLimits", fail);

    if (Object.keys(limits).length === 0) {
      fail(`"costLimits" deve ter pelo menos um limite: ${costLimitKeys.join(", ")}.`);
    }

    for (const [key, value] of Object.entries(limits)) {
      if (!(costLimitKeys as readonly string[]).includes(key)) {
        fail(`limite desconhecido "costLimits.${key}". Aceitos: ${costLimitKeys.join(", ")}.`);
      }

      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        fail(`"costLimits.${key}" deve ser um valor em US$ maior que zero.`);
      }

      policy.costLimits[key as keyof CostLimits] = value as number;
    }
  }

  return policy;
}

function objectField(value: unknown, name: string, fail: (message: string) => never): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`"${name}" deve ser um objeto por provedor.`);
  }

  return value as Record<string, unknown>;
}

function providerName(value: unknown, fail: (message: string) => never): ProviderName {
  if (typeof value !== "string" || !providerNames.includes(value as ProviderName)) {
    fail(`provedor desconhecido ${JSON.stringify(value)}. Aceitos: ${providerNames.join(", ")}.`);
  }

  return value as ProviderName;
}

// HTTPS obrigatório; HTTP só na própria máquina (proxy local).
function validBaseUrl(value: unknown, name: string, fail: (message: string) => never): string {
  let url: URL;

  try {
    url = new URL(String(value));
  } catch {
    return fail(`"${name}" não é uma URL válida.`);
  }

  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    fail(`"${name}" deve usar https (http só para localhost).`);
  }

  if (url.username || url.password) {
    fail(`"${name}" não pode conter usuário ou senha; use a chave de API.`);
  }

  return String(value).replace(/\/+$/, "");
}

// Combina políticas sempre pelo lado mais restrito.
export function mergePolicies(policies: Policy[]): Policy {
  return policies.reduce((merged, next) => {
    const providers = merged.providers === null
      ? next.providers
      : next.providers === null
        ? merged.providers
        : merged.providers.filter(name => next.providers?.includes(name));

    const models = { ...merged.models };

    for (const [name, list] of Object.entries(next.models) as [ProviderName, string[]][]) {
      models[name] = models[name] ? models[name].filter(model => list.includes(model)) : list;
    }

    const baseUrls = { ...merged.baseUrls };

    for (const [name, url] of Object.entries(next.baseUrls) as [ProviderName, string][]) {
      if (baseUrls[name] && baseUrls[name] !== url) {
        throw new Error(`Políticas em conflito: endereços diferentes para ${name} (${merged.sources.join(", ")} e ${next.sources.join(", ")}).`);
      }

      baseUrls[name] = url;
    }

    if (merged.auditLog && next.auditLog && merged.auditLog !== next.auditLog) {
      throw new Error(`Políticas em conflito: arquivos de auditoria diferentes (${merged.sources.join(", ")} e ${next.sources.join(", ")}).`);
    }

    return {
      sources: [...merged.sources, ...next.sources],
      providers,
      models,
      baseUrls,
      runCommand: merged.runCommand && next.runCommand,
      auditLog: merged.auditLog ?? next.auditLog,
      retentionDays: minDefined(merged.retentionDays, next.retentionDays),
      costLimits: mergeCostLimits(merged.costLimits, next.costLimits)
    };
  }, NO_POLICY);
}

function mergeCostLimits(a: CostLimits, b: CostLimits): CostLimits {
  const merged: CostLimits = {};

  for (const key of costLimitKeys) {
    const value = minDefined(a[key] ?? null, b[key] ?? null);

    if (value !== null) {
      merged[key] = value;
    }
  }

  return merged;
}

export function hasCostLimits(policy = getPolicy()): boolean {
  return Object.keys(policy.costLimits).length > 0;
}

export function minDefined(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : Math.min(a, b);
}

// A política do sistema e, se houver, a de AI_HUB_POLICY. Arquivo indicado e ausente é erro:
// a CLI não abre sem as regras que deveriam valer.
export function loadPolicy(
  systemPath = systemPolicyPath(),
  extraPath = process.env.AI_HUB_POLICY
): Policy {
  const policies: Policy[] = [];

  if (existsSync(systemPath)) {
    policies.push(parsePolicy(readFileSync(systemPath, "utf8"), systemPath));
  }

  if (extraPath) {
    if (!existsSync(extraPath)) {
      throw new Error(`AI_HUB_POLICY aponta para um arquivo que não existe: ${extraPath}`);
    }

    policies.push(parsePolicy(readFileSync(extraPath, "utf8"), extraPath));
  }

  return mergePolicies(policies);
}

let current: Policy | null = null;

export function getPolicy(): Policy {
  current ??= loadPolicy();
  return current;
}

// Usado na abertura da CLI (já validada) e pelos testes.
export function setPolicy(policy: Policy): void {
  current = policy;
}

export function isProviderAllowed(name: ProviderName, policy = getPolicy()): boolean {
  return policy.providers === null || policy.providers.includes(name);
}

// Lista da empresa, quando houver; senão, a do .env do usuário.
export function allowedModels(name: ProviderName, configured: string[], policy = getPolicy()): string[] {
  return policy.models[name] ?? configured;
}

export function modelsFor(name: ProviderName, policy = getPolicy()): string[] {
  return allowedModels(name, getConfiguredModels(name), policy);
}

export function isModelAllowed(name: ProviderName, model: string, policy = getPolicy()): boolean {
  return isProviderAllowed(name, policy) && (policy.models[name]?.includes(model) ?? true);
}

export function policyBaseUrl(name: ProviderName, policy = getPolicy()): string | undefined {
  return policy.baseUrls[name];
}
