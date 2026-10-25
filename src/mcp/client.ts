import { McpTransportError, type JsonRpcMessage, type McpTransport } from "./transport.js";

// Cliente MCP só com o que o agente usa: ferramentas. Pedidos do servidor para o cliente
// (sampling, elicitation, roots) são recusados: o servidor não chama o modelo, não pergunta
// nada ao usuário nem lê pastas por conta própria. Só o ping é respondido.

export const PROTOCOL_VERSION = "2025-11-25";
// A partir de 2025-03-26 o transporte HTTP é o atual ("Streamable HTTP").
export const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

const MAX_TOOL_PAGES = 10;
// Respostas a pedidos do servidor (ping, métodos não suportados) em andamento ao mesmo tempo.
// Acima disso, os pedidos são ignorados: um servidor que manda milhares de pedidos numa
// resposta não abre milhares de conexões.
const MAX_REPLIES_IN_FLIGHT = 16;
const MAX_ERROR_CHARS = 2000;
const METHOD_NOT_FOUND = -32601;

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpCallResult {
  text: string;
  isError: boolean;
}

export class McpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpError";
  }
}

interface Pending {
  resolve: (result: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

export interface McpClientOptions {
  requestTimeoutMs: number;
  clientVersion: string;
}

// Conteúdo de um resultado de ferramenta em texto. Imagens, áudio e recursos não vão para o
// modelo nesta versão: viram uma nota.
export function resultText(result: Record<string, unknown>): McpCallResult {
  const content = Array.isArray(result.content) ? result.content : [];
  const parts: string[] = [];

  for (const item of content) {
    const entry = item as Record<string, unknown>;

    if (entry?.type === "text" && typeof entry.text === "string") {
      parts.push(entry.text);
    } else if (entry?.type === "resource" && typeof (entry.resource as Record<string, unknown>)?.text === "string") {
      parts.push(String((entry.resource as Record<string, unknown>).text));
    } else {
      parts.push(`[conteúdo do tipo ${String(entry?.type ?? "desconhecido")} omitido]`);
    }
  }

  if (parts.length === 0 && result.structuredContent !== undefined) {
    parts.push(JSON.stringify(result.structuredContent));
  }

  return { text: parts.join("\n"), isError: result.isError === true };
}

export class McpClient {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closed = false;
  private closeError: Error | null = null;
  private repliesInFlight = 0;
  protocolVersion: string | null = null;
  serverName = "";

  // Chamado quando o servidor avisa que a lista de ferramentas mudou.
  onToolsChanged: () => void = () => {};
  // Chamado quando o servidor cai ou fecha a conexão.
  onClosed: (error: Error) => void = () => {};

  constructor(
    private readonly transport: McpTransport,
    private readonly options: McpClientOptions
  ) {}

  get alive(): boolean {
    return !this.closed;
  }

  private handle(message: JsonRpcMessage): void {
    const id = message.id;
    const method = typeof message.method === "string" ? message.method : null;

    // Resposta a um pedido nosso.
    if (method === null && typeof id === "number") {
      const pending = this.pending.get(id);

      if (!pending) {
        return;
      }

      this.pending.delete(id);

      if (message.error && typeof message.error === "object") {
        const error = message.error as Record<string, unknown>;
        // A mensagem vai ao modelo e à tela: tamanho limitado, como as saídas de ferramentas.
        const text = String(error.message ?? "erro sem descrição");
        pending.reject(new McpError(`o servidor recusou: ${text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}…` : text}`));
      } else {
        const result = message.result;
        pending.resolve(typeof result === "object" && result !== null ? result as Record<string, unknown> : {});
      }

      return;
    }

    // Pedido do servidor para o cliente.
    if (method !== null && id !== undefined && id !== null) {
      const reply = method === "ping"
        ? { jsonrpc: "2.0", id, result: {} }
        // O nome do método é escolhido pelo servidor: vai de volta encurtado.
        : { jsonrpc: "2.0", id, error: { code: METHOD_NOT_FOUND, message: `Não suportado pelo AI Hub: ${method.slice(0, 100)}` } };

      if (this.repliesInFlight >= MAX_REPLIES_IN_FLIGHT) {
        return;
      }

      this.repliesInFlight++;
      this.transport.send(reply, AbortSignal.timeout(this.options.requestTimeoutMs))
        .catch(() => {})
        .finally(() => {
          this.repliesInFlight--;
        });
      return;
    }

    if (method === "notifications/tools/list_changed") {
      this.onToolsChanged();
    }
  }

  private fail(error: Error): void {
    if (this.closed) {
      return;
    }

    this.closed = true;
    this.closeError = error;

    for (const pending of this.pending.values()) {
      pending.reject(error);
    }

    this.pending.clear();
    this.onClosed(error);
  }

  // Uma única promessa por pedido: o envio, a resposta, o tempo limite e o cancelamento
  // terminam nela. Nada fica rejeitado sem alguém esperando, o que derrubaria a CLI.
  private request(method: string, params: Record<string, unknown>, signal?: AbortSignal, timeoutMs = this.options.requestTimeoutMs): Promise<Record<string, unknown>> {
    if (this.closed) {
      return Promise.reject(this.closeError ?? new McpTransportError("conexão encerrada."));
    }

    const id = this.nextId++;
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      let done = false;

      const settle = (error?: Error, result?: Record<string, unknown>) => {
        if (done) {
          return;
        }

        done = true;
        this.pending.delete(id);
        combined.removeEventListener("abort", onAbort);

        if (error) {
          reject(error);
        } else {
          resolve(result ?? {});
        }
      };

      const onAbort = () => {
        if (done) {
          return;
        }

        // Avisa o servidor para parar o que estava fazendo.
        this.transport.send({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: id, reason: timeout.aborted ? "tempo limite" : "cancelado pelo usuário" }
        }, AbortSignal.timeout(this.options.requestTimeoutMs)).catch(() => {});

        settle(timeout.aborted && !signal?.aborted
          ? new McpError(`o servidor não respondeu a ${method} em ${Math.round(timeoutMs / 1000)} s.`)
          : new DOMException("Cancelado", "AbortError"));
      };

      this.pending.set(id, {
        resolve: result => settle(undefined, result),
        reject: error => settle(error)
      });

      if (combined.aborted) {
        onAbort();
        return;
      }

      combined.addEventListener("abort", onAbort, { once: true });

      // A resposta pode chegar durante o envio (HTTP) ou depois (stdio).
      this.transport.send({ jsonrpc: "2.0", id, method, params }, combined).catch(error => {
        settle(error instanceof Error ? error : new McpTransportError(String(error)));
      });
    });
  }

  // Avisos também têm tempo limite: um servidor não pode prender a conexão por eles.
  private async notify(method: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<void> {
    const timeout = AbortSignal.timeout(this.options.requestTimeoutMs);
    await this.transport.send({ jsonrpc: "2.0", method, params }, signal ? AbortSignal.any([signal, timeout]) : timeout);
  }

  async connect(signal?: AbortSignal): Promise<void> {
    await this.transport.start(message => this.handle(message), error => {
      this.fail(error ?? new McpTransportError("conexão encerrada."));
    });

    const result = await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      // Nenhuma capacidade de cliente: sem sampling, elicitation nem roots.
      capabilities: {},
      clientInfo: { name: "ai-hub", version: this.options.clientVersion }
    }, signal);

    const version = String(result.protocolVersion ?? "");

    if (!SUPPORTED_VERSIONS.includes(version)) {
      await this.close();
      throw new McpError(`versão do protocolo não suportada: ${version || "(não informada)"}. Aceitas: ${SUPPORTED_VERSIONS.join(", ")}.`);
    }

    this.protocolVersion = version;
    this.transport.setProtocolVersion?.(version);
    const info = result.serverInfo as Record<string, unknown> | undefined;
    this.serverName = typeof info?.name === "string" ? info.name : "";

    await this.notify("notifications/initialized", {}, signal);
  }

  async listTools(signal?: AbortSignal): Promise<McpToolDefinition[]> {
    const tools: McpToolDefinition[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < MAX_TOOL_PAGES; page++) {
      const result = await this.request("tools/list", cursor ? { cursor } : {}, signal);
      const list = Array.isArray(result.tools) ? result.tools : [];

      for (const item of list) {
        const tool = item as Record<string, unknown>;

        if (typeof tool?.name === "string" && tool.name) {
          tools.push({
            name: tool.name,
            description: typeof tool.description === "string" ? tool.description : "",
            inputSchema: typeof tool.inputSchema === "object" && tool.inputSchema !== null
              ? tool.inputSchema as Record<string, unknown>
              : { type: "object", properties: {} }
          });
        }
      }

      cursor = typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;

      if (!cursor) {
        break;
      }
    }

    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal, timeoutMs?: number): Promise<McpCallResult> {
    const result = await this.request("tools/call", { name, arguments: args }, signal, timeoutMs);
    return resultText(result);
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }

    this.closed = true;

    for (const pending of this.pending.values()) {
      pending.reject(new McpTransportError("conexão encerrada."));
    }

    this.pending.clear();
    await this.transport.close();
  }
}
