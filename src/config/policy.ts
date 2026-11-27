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
  // Personalização pessoal (modo mentor e o arquivo instrucoes.md). true: permitida (padrão);
  // false: a empresa padroniza o comportamento e ignora as instruções pessoais do usuário.
  personalInstructions: boolean;
  // Leitura de imagens pelo agente (read_file de PNG/JPEG/WebP), que vão inteiras ao provedor.
  // true: permitida (padrão); false: desligada.
  images: boolean;
  // Avisos de fim de tarefa e de aprovação pendente pelo Telegram (só um resumo: nunca código
  // nem saída de comandos). true: permitidos (padrão); false: desligados.
  notifications: boolean;
  // Navegador do agente (Playwright): abre sites, clica e preenche formulários.
  // true: permitido (padrão); false: as ferramentas browser_* nem são oferecidas.
  browser: boolean;
  // Isolamento dos comandos (bubblewrap no Linux); null: a política não opina ("auto").
  sandbox: SandboxMode | null;
  // Rede dentro do isolamento; null: a política não opina (sem rede).
  sandboxNetwork: boolean | null;
  // Liga o isolamento EXPERIMENTAL no macOS (sandbox-exec). Nunca foi verificado num Mac real,
  // então só vale com esta opção explícita; sem ela, o macOS fica sem isolamento. null: desligado.
  sandboxMacExperimental: boolean | null;
  // "required": a chave do histórico tem de vir de AI_HUB_DB_KEY ou do cofre do sistema,
  // nunca do arquivo ao lado do banco; sem ela, a CLI não abre.
  historyEncryption: "auto" | "required";
  // Arquivo JSONL de auditoria ("~" e "{user}" são expandidos); null: desligada.
  auditLog: string | null;
  // Dias que o histórico local (conversas, /undo, /log) é mantido; null: sem prazo.
  retentionDays: number | null;
  // Limites de gasto em US$ (estimado pelos preços cadastrados); vazio: sem limite.
  costLimits: CostLimits;
  // Servidores MCP que o agente pode usar, por nome; null: MCP desligado. Só a política
  // cadastra servidores: o usuário não adiciona nenhum.
  mcp: Record<string, McpServerPolicy> | null;
  // Região do Bedrock e projeto/região do Vertex fixados pela empresa (residência de dados).
  cloud: CloudPolicy;
}

// "auto": isola quando o sistema permite; "required": sem isolamento, nenhum comando roda.
export type SandboxMode = "auto" | "required" | "off";

const sandboxModes: SandboxMode[] = ["off", "auto", "required"];

export interface CloudPolicy {
  bedrock?: { region?: string };
  vertex?: { projectId?: string; region?: string };
}

// Um servidor MCP: local (command, processo filho) ou remoto (url, HTTPS).
export interface McpServerPolicy {
  command: string | null;
  args: string[];
  // Nomes das variáveis de ambiente repassadas ao processo (nunca os valores, nunca chaves de IA).
  env: string[];
  url: string | null;
  // Cabeçalho HTTP → variável de ambiente com o valor (ex.: Authorization → DOCS_MCP_TOKEN).
  headersFromEnv: Record<string, string>;
  // Ferramentas permitidas; null: todas as que o servidor oferecer.
  tools: string[] | null;
  // Ferramentas que rodam sem perguntar. Fora daqui, toda chamada pede aprovação.
  autoApprove: string[];
  // Servidor local isolado com acesso à internet (o padrão: a maioria fala com algum serviço).
  network: boolean;
}

export interface CostLimits {
  dailyUsd?: number;
  monthlyUsd?: number;
  taskUsd?: number;
}

const costLimitKeys = ["dailyUsd", "monthlyUsd", "taskUsd"] as const;

export const NO_POLICY: Policy = {
  sources: [], providers: null, models: {}, baseUrls: {}, runCommand: true, personalInstructions: true, images: true, notifications: true, browser: true, sandbox: null, sandboxNetwork: null, sandboxMacExperimental: null, historyEncryption: "auto", auditLog: null, retentionDays: null, costLimits: {}, mcp: null, cloud: {}
};

// Nome do servidor: entra no nome das ferramentas (mcp__servidor__ferramenta), que os
// provedores limitam a letras, números, "_" e "-".
const MCP_SERVER_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;
const MCP_TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

// Chaves de IA e configuração da própria CLI nunca vão para um servidor MCP.
export function isProtectedEnv(name: string): boolean {
  const upper = name.toUpperCase();
  return upper.startsWith("AI_HUB_") || [
    "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "XAI_API_KEY", "GROK_API_KEY", "DEEPSEEK_API_KEY",
    "AWS_BEARER_TOKEN_BEDROCK"
  ].includes(upper);
}

// Região da AWS ou do Google Cloud ("us-east-1", "europe-west4", "global", "us", "eu").
export const CLOUD_REGION = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;
// ID de projeto do Google Cloud: 6 a 30 caracteres, minúsculas, números e "-".
export const GCP_PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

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

const knownKeys = new Set(["version", "providers", "models", "baseUrls", "runCommand", "personalInstructions", "images", "notifications", "browser", "sandbox", "sandboxNetwork", "sandboxMacExperimental", "historyEncryption", "auditLog", "retentionDays", "costLimits", "mcp", "cloud"]);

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

  const policy: Policy = { ...NO_POLICY, sources: [source], models: {}, baseUrls: {}, costLimits: {}, mcp: null, cloud: {} };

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

  if (data.personalInstructions !== undefined) {
    if (typeof data.personalInstructions !== "boolean") {
      fail("\"personalInstructions\" deve ser true ou false.");
    }

    policy.personalInstructions = data.personalInstructions as boolean;
  }

  if (data.images !== undefined) {
    if (typeof data.images !== "boolean") {
      fail("\"images\" deve ser true ou false.");
    }

    policy.images = data.images as boolean;
  }

  if (data.notifications !== undefined) {
    if (typeof data.notifications !== "boolean") {
      fail("\"notifications\" deve ser true ou false.");
    }

    policy.notifications = data.notifications as boolean;
  }

  if (data.browser !== undefined) {
    if (typeof data.browser !== "boolean") {
      fail("\"browser\" deve ser true ou false.");
    }

    policy.browser = data.browser as boolean;
  }

  if (data.sandbox !== undefined) {
    if (!sandboxModes.includes(data.sandbox as SandboxMode)) {
      fail(`"sandbox" deve ser ${sandboxModes.map(mode => `"${mode}"`).join(", ")}.`);
    }

    policy.sandbox = data.sandbox as SandboxMode;
  }

  if (data.sandboxNetwork !== undefined) {
    if (typeof data.sandboxNetwork !== "boolean") {
      fail("\"sandboxNetwork\" deve ser true ou false.");
    }

    policy.sandboxNetwork = data.sandboxNetwork as boolean;
  }

  if (data.sandboxMacExperimental !== undefined) {
    if (typeof data.sandboxMacExperimental !== "boolean") {
      fail("\"sandboxMacExperimental\" deve ser true ou false.");
    }

    policy.sandboxMacExperimental = data.sandboxMacExperimental as boolean;
  }

  if (data.historyEncryption !== undefined) {
    if (data.historyEncryption !== "auto" && data.historyEncryption !== "required") {
      fail("\"historyEncryption\" deve ser \"auto\" ou \"required\".");
    }

    policy.historyEncryption = data.historyEncryption as Policy["historyEncryption"];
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

  if (data.mcp !== undefined) {
    policy.mcp = parseMcp(data.mcp, fail);
  }

  if (data.cloud !== undefined) {
    policy.cloud = parseCloud(data.cloud, fail);
  }

  return policy;
}

const cloudKeys: Record<keyof CloudPolicy, string[]> = { bedrock: ["region"], vertex: ["projectId", "region"] };

function parseCloud(value: unknown, fail: (message: string) => never): CloudPolicy {
  const cloud: CloudPolicy = {};

  for (const [platform, raw] of Object.entries(objectField(value, "cloud", fail))) {
    const accepted = cloudKeys[platform as keyof CloudPolicy];

    if (!accepted) {
      fail(`chave desconhecida "cloud.${platform}". Aceitas: ${Object.keys(cloudKeys).join(", ")}.`);
    }

    const settings: Record<string, string> = {};

    for (const [key, setting] of Object.entries(objectField(raw, `cloud.${platform}`, fail))) {
      if (!accepted.includes(key)) {
        fail(`chave desconhecida "cloud.${platform}.${key}". Aceitas: ${accepted.join(", ")}.`);
      }

      const pattern = key === "projectId" ? GCP_PROJECT_ID : CLOUD_REGION;

      if (typeof setting !== "string" || !pattern.test(setting)) {
        fail(`"cloud.${platform}.${key}" inválido: ${key === "projectId" ? "use o ID do projeto (ex.: minha-empresa-ia)" : "use o nome da região (ex.: us-east-1, europe-west4, global)"}.`);
      }

      settings[key] = setting as string;
    }

    cloud[platform as keyof CloudPolicy] = settings;
  }

  return cloud;
}

const mcpServerKeys = new Set(["command", "args", "env", "url", "headersFromEnv", "tools", "autoApprove", "network"]);

function stringList(value: unknown, name: string, pattern: RegExp, fail: (message: string) => never): string[] {
  if (!Array.isArray(value) || !value.every(item => typeof item === "string" && pattern.test(item))) {
    fail(`"${name}" deve ser uma lista de nomes válidos.`);
  }

  return [...new Set(value as string[])];
}

function parseMcp(value: unknown, fail: (message: string) => never): Record<string, McpServerPolicy> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("\"mcp\" deve ser um objeto com \"servers\".");
  }

  const data = value as Record<string, unknown>;

  for (const key of Object.keys(data)) {
    if (key !== "servers") {
      fail(`chave desconhecida "mcp.${key}". Aceita: servers.`);
    }
  }

  if (typeof data.servers !== "object" || data.servers === null || Array.isArray(data.servers)) {
    fail("\"mcp.servers\" deve ser um objeto com um servidor por nome.");
  }

  const servers: Record<string, McpServerPolicy> = {};

  for (const [name, raw] of Object.entries(data.servers as Record<string, unknown>)) {
    const at = `mcp.servers.${name}`;

    if (!MCP_SERVER_NAME.test(name)) {
      fail(`nome de servidor MCP inválido "${name}": use letras minúsculas, números e "-" (até 24).`);
    }

    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      fail(`"${at}" deve ser um objeto.`);
    }

    const server = raw as Record<string, unknown>;

    for (const key of Object.keys(server)) {
      if (!mcpServerKeys.has(key)) {
        fail(`chave desconhecida "${at}.${key}". Aceitas: ${[...mcpServerKeys].join(", ")}.`);
      }
    }

    if ((server.command === undefined) === (server.url === undefined)) {
      fail(`"${at}" deve ter "command" (servidor local) ou "url" (servidor remoto), não os dois.`);
    }

    const parsed: McpServerPolicy = {
      command: null, args: [], env: [], url: null, headersFromEnv: {}, tools: null, autoApprove: [], network: true
    };

    if (server.command !== undefined) {
      if (typeof server.command !== "string" || !server.command.trim()) {
        fail(`"${at}.command" deve ser o programa do servidor.`);
      }

      parsed.command = (server.command as string).trim();

      if (server.args !== undefined) {
        if (!Array.isArray(server.args) || !server.args.every(arg => typeof arg === "string")) {
          fail(`"${at}.args" deve ser uma lista de argumentos.`);
        }

        parsed.args = server.args as string[];
      }

      if (server.env !== undefined) {
        parsed.env = stringList(server.env, `${at}.env`, ENV_NAME, fail);
      }

      if (server.headersFromEnv !== undefined) {
        fail(`"${at}.headersFromEnv" só vale para servidores remotos (url).`);
      }

      if (server.network !== undefined) {
        if (typeof server.network !== "boolean") {
          fail(`"${at}.network" deve ser true ou false.`);
        }

        parsed.network = server.network as boolean;
      }
    } else {
      parsed.url = validBaseUrl(server.url, `${at}.url`, fail);

      if (server.args !== undefined || server.env !== undefined || server.network !== undefined) {
        fail(`"${at}": "args", "env" e "network" só valem para servidores locais (command).`);
      }

      if (server.headersFromEnv !== undefined) {
        const headers = objectField(server.headersFromEnv, `${at}.headersFromEnv`, fail);

        for (const [header, variable] of Object.entries(headers)) {
          if (!HEADER_NAME.test(header) || typeof variable !== "string" || !ENV_NAME.test(variable)) {
            fail(`"${at}.headersFromEnv" deve mapear nomes de cabeçalho para nomes de variáveis de ambiente.`);
          }

          parsed.headersFromEnv[header] = variable as string;
        }
      }
    }

    for (const variable of [...parsed.env, ...Object.values(parsed.headersFromEnv)]) {
      if (isProtectedEnv(variable)) {
        fail(`"${at}" não pode receber ${variable}: chaves de IA e configuração da CLI não vão para servidores MCP.`);
      }
    }

    if (server.tools !== undefined) {
      parsed.tools = stringList(server.tools, `${at}.tools`, MCP_TOOL_NAME, fail);

      if (parsed.tools.length === 0) {
        fail(`"${at}.tools" deve ter pelo menos uma ferramenta (sem a chave, todas são permitidas).`);
      }
    }

    if (server.autoApprove !== undefined) {
      parsed.autoApprove = stringList(server.autoApprove, `${at}.autoApprove`, MCP_TOOL_NAME, fail);

      const outside = parsed.tools ? parsed.autoApprove.filter(tool => !parsed.tools?.includes(tool)) : [];

      if (outside.length > 0) {
        fail(`"${at}.autoApprove" tem ferramentas fora de "tools": ${outside.join(", ")}.`);
      }
    }

    servers[name] = parsed;
  }

  return servers;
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
      personalInstructions: merged.personalInstructions && next.personalInstructions,
      images: merged.images && next.images,
      notifications: merged.notifications && next.notifications,
      browser: merged.browser && next.browser,
      ...mergeSandbox(merged, next),
      sandboxMacExperimental: merged.sandboxMacExperimental === true || next.sandboxMacExperimental === true ? true : merged.sandboxMacExperimental ?? next.sandboxMacExperimental,
      historyEncryption: merged.historyEncryption === "required" || next.historyEncryption === "required" ? "required" : "auto",
      auditLog: merged.auditLog ?? next.auditLog,
      retentionDays: minDefined(merged.retentionDays, next.retentionDays),
      costLimits: mergeCostLimits(merged.costLimits, next.costLimits),
      mcp: merged.sources.length === 0 ? next.mcp : mergeMcp(merged, next),
      cloud: mergeCloud(merged, next)
    };
  }, NO_POLICY);
}

// A primeira política define os servidores; as seguintes só restringem. Uma política sem
// "mcp" não opina; mas se a primeira não liga o MCP, nenhuma outra liga.
function mergeMcp(merged: Policy, next: Policy): Record<string, McpServerPolicy> | null {
  if (merged.mcp === null || next.mcp === null) {
    return merged.mcp;
  }

  const servers: Record<string, McpServerPolicy> = {};

  for (const [name, server] of Object.entries(merged.mcp)) {
    const other = next.mcp[name];

    if (!other) {
      continue;
    }

    const sameTarget = server.command === other.command && server.url === other.url &&
      JSON.stringify(server.args) === JSON.stringify(other.args);

    if (!sameTarget) {
      throw new Error(`Políticas em conflito: o servidor MCP "${name}" tem comando ou endereço diferente (${merged.sources.join(", ")} e ${next.sources.join(", ")}).`);
    }

    const tools = server.tools === null ? other.tools : other.tools === null ? server.tools : server.tools.filter(tool => other.tools?.includes(tool));

    servers[name] = {
      ...server,
      // Variáveis e cabeçalhos: só os que as duas repassam.
      env: server.env.filter(variable => other.env.includes(variable)),
      headersFromEnv: Object.fromEntries(
        Object.entries(server.headersFromEnv).filter(([header, variable]) => other.headersFromEnv[header] === variable)
      ),
      tools,
      network: server.network && other.network,
      autoApprove: server.autoApprove.filter(tool => other.autoApprove.includes(tool) && (tools === null || tools.includes(tool)))
    };
  }

  return servers;
}

// Região e projeto não têm "lado mais restrito": valores diferentes são conflito.
function mergeCloud(merged: Policy, next: Policy): CloudPolicy {
  const cloud: CloudPolicy = { bedrock: { ...merged.cloud.bedrock }, vertex: { ...merged.cloud.vertex } };

  for (const platform of ["bedrock", "vertex"] as const) {
    const target: Record<string, string> = cloud[platform] ?? {};

    for (const [key, value] of Object.entries(next.cloud[platform] ?? {})) {
      if (target[key] !== undefined && target[key] !== value) {
        throw new Error(`Políticas em conflito: "cloud.${platform}.${key}" diferente (${merged.sources.join(", ")} e ${next.sources.join(", ")}).`);
      }

      target[key] = value;
    }

    if (Object.keys(target).length === 0) {
      delete cloud[platform];
    }
  }

  return cloud;
}

// Como no MCP, só a primeira política pode afrouxar o padrão (desligar o isolamento, liberar
// a rede); as seguintes só apertam, mesmo quando a primeira não opina.
function mergeSandbox(merged: Policy, next: Policy): Pick<Policy, "sandbox" | "sandboxNetwork"> {
  if (merged.sources.length === 0) {
    return { sandbox: next.sandbox, sandboxNetwork: next.sandboxNetwork };
  }

  const current = merged.sandbox ?? "auto";
  const sandbox = next.sandbox === null
    ? merged.sandbox
    : sandboxModes.indexOf(next.sandbox) > sandboxModes.indexOf(current) ? next.sandbox : merged.sandbox;

  return { sandbox, sandboxNetwork: next.sandboxNetwork === false ? false : merged.sandboxNetwork };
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
