import { createHash } from "node:crypto";
import type { McpServerPolicy } from "../config/policy.js";
import { McpClient, type McpCallResult, type McpToolDefinition } from "./client.js";
import { HttpTransport, StdioTransport, type McpTransport } from "./transport.js";
import { mcpServerDir } from "./working-dir.js";

// Os servidores MCP da política: sobem quando o agente precisa (não na abertura da CLI), em
// paralelo e com tempo limite. Um servidor com problema fica indisponível com o motivo, sem
// derrubar a tarefa. Cada ferramenta guarda o hash da definição (nome, descrição e schema)
// vista na primeira vez: se o servidor a trocar depois, ela fica bloqueada até a CLI reabrir.

export interface McpTool {
  server: string;
  // Nome no servidor.
  name: string;
  // Nome para o modelo: mcp__servidor__ferramenta, só com caracteres que os provedores aceitam.
  qualifiedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  hash: string;
  autoApprove: boolean;
}

export interface McpServerStatus {
  name: string;
  state: "parado" | "conectado" | "erro";
  detail: string;
  tools: number;
}

export interface McpChange {
  server: string;
  tool: string;
  kind: "changed" | "removed";
}

export interface McpManagerOptions {
  // Pasta de trabalho dos servidores locais (veja mcpWorkingDir): nunca o projeto aberto.
  cwd: string;
  clientVersion: string;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  callTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  // Para os testes: outro transporte.
  createTransport?: (name: string, server: McpServerPolicy) => McpTransport;
}

interface ServerState {
  client: McpClient | null;
  connecting: Promise<McpClient> | null;
  error: string | null;
  // Hash da definição vista na primeira listagem, por ferramenta.
  hashes: Map<string, string>;
  blocked: Set<string>;
  tools: McpTool[];
  stale: boolean;
}

const NAME_LIMIT = 64;

// Serialização com as chaves em ordem: a mesma definição dá o mesmo hash.
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }

  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }

  return JSON.stringify(value) ?? "null";
}

export function toolHash(tool: McpToolDefinition): string {
  return createHash("sha256").update(canonical({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })).digest("hex");
}

// mcp__servidor__ferramenta, com caracteres fora de [A-Za-z0-9_-] trocados por "_" e um sufixo
// curto do nome original quando a troca ou o limite de tamanho poderiam causar colisão.
export function qualifiedToolName(server: string, tool: string): string {
  const base = `mcp__${server}__${tool.replace(/[^A-Za-z0-9_-]/g, "_")}`;

  if (base.length <= NAME_LIMIT && /^[A-Za-z0-9_-]+$/.test(tool)) {
    return base;
  }

  const suffix = createHash("sha256").update(tool).digest("hex").slice(0, 6);
  return `${base.slice(0, NAME_LIMIT - 7)}_${suffix}`;
}

export class McpManager {
  private readonly states = new Map<string, ServerState>();
  private readonly connectTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly callTimeoutMs: number;

  constructor(
    private readonly servers: Record<string, McpServerPolicy>,
    private readonly options: McpManagerOptions
  ) {
    this.connectTimeoutMs = options.connectTimeoutMs ?? 20_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 20_000;
    this.callTimeoutMs = options.callTimeoutMs ?? 120_000;

    for (const name of Object.keys(servers)) {
      this.states.set(name, { client: null, connecting: null, error: null, hashes: new Map(), blocked: new Set(), tools: [], stale: true });
    }
  }

  get configured(): boolean {
    return this.states.size > 0;
  }

  private transportFor(name: string, server: McpServerPolicy): McpTransport {
    if (this.options.createTransport) {
      return this.options.createTransport(name, server);
    }

    const env = this.options.env ?? process.env;

    if (server.command) {
      // Cada servidor local na própria subpasta: no isolamento, um não vê os arquivos do outro.
      return new StdioTransport({
        command: server.command, args: server.args, env: server.env,
        cwd: mcpServerDir(this.options.cwd, name), source: env, network: server.network
      });
    }

    const headers: Record<string, string> = {};

    for (const [header, variable] of Object.entries(server.headersFromEnv)) {
      const value = env[variable];

      if (value === undefined || value === "") {
        throw new Error(`a variável ${variable} (cabeçalho ${header}) não está definida.`);
      }

      headers[header] = value;
    }

    return new HttpTransport({ url: server.url as string, headers });
  }

  private connect(name: string, signal?: AbortSignal): Promise<McpClient> {
    const state = this.states.get(name) as ServerState;

    if (state.client?.alive) {
      return Promise.resolve(state.client);
    }

    state.connecting ??= (async () => {
      const client = new McpClient(this.transportFor(name, this.servers[name]), {
        requestTimeoutMs: this.requestTimeoutMs,
        clientVersion: this.options.clientVersion
      });

      client.onToolsChanged = () => {
        state.stale = true;
      };

      client.onClosed = error => {
        state.error = error.message;
        state.client = null;
      };

      const timeout = AbortSignal.timeout(this.connectTimeoutMs);

      try {
        await client.connect(signal ? AbortSignal.any([signal, timeout]) : timeout);
      } catch (error) {
        await client.close();
        throw timeout.aborted ? new Error(`não respondeu em ${Math.round(this.connectTimeoutMs / 1000)} s.`) : error;
      }

      state.client = client;
      state.error = null;
      state.stale = true;
      return client;
    })().finally(() => {
      state.connecting = null;
    });

    return state.connecting;
  }

  // Ferramentas de um servidor, conferindo o hash de cada definição com o da primeira vez.
  private async refresh(name: string, signal?: AbortSignal): Promise<McpChange[]> {
    const state = this.states.get(name) as ServerState;
    const policy = this.servers[name];
    const client = await this.connect(name, signal);

    if (!state.stale) {
      return [];
    }

    const listed = await client.listTools(signal);
    const changes: McpChange[] = [];
    const tools: McpTool[] = [];
    const seen = new Set<string>();

    for (const definition of listed) {
      if (policy.tools && !policy.tools.includes(definition.name)) {
        continue;
      }

      seen.add(definition.name);
      const hash = toolHash(definition);
      const first = state.hashes.get(definition.name);

      if (first === undefined) {
        state.hashes.set(definition.name, hash);
      } else if (first !== hash && !state.blocked.has(definition.name)) {
        state.blocked.add(definition.name);
        changes.push({ server: name, tool: definition.name, kind: "changed" });
      }

      if (state.blocked.has(definition.name)) {
        continue;
      }

      tools.push({
        server: name,
        name: definition.name,
        qualifiedName: qualifiedToolName(name, definition.name),
        description: definition.description,
        inputSchema: definition.inputSchema,
        hash,
        autoApprove: policy.autoApprove.includes(definition.name)
      });
    }

    for (const tool of state.hashes.keys()) {
      if (!seen.has(tool) && !state.blocked.has(tool)) {
        changes.push({ server: name, tool, kind: "removed" });
      }
    }

    state.tools = tools;
    state.stale = false;
    return changes;
  }

  // Todas as ferramentas disponíveis agora. Servidores com problema ficam de fora, com o motivo
  // em `errors`; definições trocadas desde a primeira vez aparecem em `changes`.
  async tools(signal?: AbortSignal): Promise<{ tools: McpTool[]; errors: { server: string; message: string }[]; changes: McpChange[] }> {
    const names = [...this.states.keys()];
    const results = await Promise.allSettled(names.map(name => this.refresh(name, signal)));
    const errors: { server: string; message: string }[] = [];
    const changes: McpChange[] = [];

    results.forEach((result, index) => {
      const name = names[index];
      const state = this.states.get(name) as ServerState;

      if (result.status === "fulfilled") {
        changes.push(...result.value);
      } else {
        const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
        state.error = message;
        state.tools = [];
        errors.push({ server: name, message });
      }
    });

    return { tools: names.flatMap(name => this.states.get(name)?.tools ?? []), errors, changes };
  }

  find(qualifiedName: string): McpTool | undefined {
    for (const state of this.states.values()) {
      const tool = state.tools.find(item => item.qualifiedName === qualifiedName);

      if (tool) {
        return tool;
      }
    }

    return undefined;
  }

  async call(tool: McpTool, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult> {
    const state = this.states.get(tool.server);

    if (!state || state.blocked.has(tool.name)) {
      throw new Error(`a ferramenta ${tool.name} de ${tool.server} está bloqueada: a definição mudou desde a primeira vez.`);
    }

    const client = await this.connect(tool.server, signal);
    return client.callTool(tool.name, args, signal, this.callTimeoutMs);
  }

  status(): McpServerStatus[] {
    return [...this.states.entries()].map(([name, state]) => ({
      name,
      state: state.client?.alive ? "conectado" : state.error ? "erro" : "parado",
      detail: state.error ?? (this.servers[name].command ? `local: ${this.servers[name].command}` : `remoto: ${this.servers[name].url}`),
      tools: state.tools.length
    }));
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled([...this.states.values()].map(state => state.client?.close()));
  }
}
