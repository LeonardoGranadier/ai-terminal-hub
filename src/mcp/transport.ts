import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { buildCommandEnv, resolveExecutable, type Executable } from "../tools/run-command.js";
import { redactSecrets } from "../core/secret-scan.js";
import { bubblewrapArgs, bubblewrapPath, findInPath, packageRoot, sandboxEnv, sandboxState } from "../tools/sandbox.js";

// Transportes MCP: um servidor local (processo filho, mensagens JSON por linha no stdin e no
// stdout) ou remoto (HTTP, "Streamable HTTP"). O que chega do servidor é dado não confiável:
// cada mensagem tem tamanho limitado, e nada do servidor vira comando.

export type JsonRpcMessage = Record<string, unknown>;

export interface McpTransport {
  // Começa a receber mensagens. onClose: o servidor terminou ou a conexão caiu.
  start(onMessage: (message: JsonRpcMessage) => void, onClose: (error?: Error) => void): Promise<void>;
  send(message: JsonRpcMessage, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
  // Versão do protocolo combinada, para os cabeçalhos HTTP.
  setProtocolVersion?(version: string): void;
}

export const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
// Fila de escrita para um servidor local: um servidor que não lê o que recebe (e inunda o
// cliente de pedidos) faria as respostas acumularem na memória sem limite.
export const MAX_PENDING_WRITE_BYTES = 1024 * 1024;
const STDERR_TAIL = 4000;

export class McpTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpTransportError";
  }
}

function parseMessages(text: string): JsonRpcMessage[] {
  const data: unknown = JSON.parse(text);
  const list = Array.isArray(data) ? data : [data];

  return list.filter((item): item is JsonRpcMessage => typeof item === "object" && item !== null && !Array.isArray(item));
}

export interface StdioOptions {
  command: string;
  args: string[];
  // Variáveis repassadas por nome (a política já recusou chaves de IA).
  env: string[];
  cwd: string;
  source?: NodeJS.ProcessEnv;
  // Internet dentro do isolamento (padrão: sim).
  network?: boolean;
}

// Ambiente do servidor local: o mínimo para o programa rodar mais as variáveis da política.
export function serverEnv(names: string[], source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = buildCommandEnv(source);
  delete env.CI;
  delete env.GIT_TERMINAL_PROMPT;

  for (const name of names) {
    if (source[name] !== undefined) {
      env[name] = source[name];
    }
  }

  return env;
}

// Encerra o servidor e tudo o que ele criou (um `npx` deixa o servidor real como neto): no
// Linux e no macOS, o grupo de processos inteiro; no Windows, a árvore, pelo taskkill.
function killTree(pid: number, signal: NodeJS.Signals, sync = false): void {
  if (process.platform === "win32") {
    const args = ["/pid", String(pid), "/T", "/F"];

    if (sync) {
      spawnSync("taskkill", args, { stdio: "ignore", windowsHide: true });
    } else {
      spawn("taskkill", args, { stdio: "ignore", windowsHide: true }).on("error", () => {});
    }

    return;
  }

  try {
    process.kill(-pid, signal);
  } catch {
    // O grupo já terminou.
  }
}

// Servidores vivos, para encerrar na saída da CLI, inclusive a forçada (segundo Ctrl+C), em
// que o fechamento normal não chega a rodar.
const running = new Set<number>();

process.once("exit", () => {
  for (const pid of running) {
    killTree(pid, "SIGKILL", true);
  }
});

// O que rodar para o servidor. No Windows, o Node não executa scripts .cmd/.bat sem shell (e
// com shell os argumentos passariam pelo cmd.exe): npx e npm rodam pelo próprio Node, como no
// run_command; outros scripts são recusados com a orientação.
export function serverExecutable(
  command: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  execPath = process.execPath
): Executable {
  if (platform !== "win32") {
    return { file: command, args };
  }

  const name = command.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  const npm = /^(npm|npx)(\.cmd)?$/.exec(name);

  if (npm) {
    return resolveExecutable(npm[1], args, "", platform, execPath);
  }

  if (/\.(cmd|bat)$/.test(name)) {
    throw new McpTransportError(
      `${command}: scripts .cmd e .bat não rodam sem shell no Windows. Na política, aponte para o executável do servidor (por exemplo, node com o caminho do script).`
    );
  }

  return { file: command, args };
}

// No Linux com bubblewrap, o servidor local roda isolado como os comandos (veja sandbox.ts):
// grava só na própria pasta de trabalho, onde também ficam os caches do npm e de outros
// programas, e não vê a pasta pessoal nem o projeto aberto. Os arquivos que a política cita nos
// argumentos (o script do servidor) ficam visíveis só para leitura, com a pasta do pacote deles.
// A internet fica liberada, a menos que a política diga "network": false para o servidor.
export function isolateServer(
  executable: Executable,
  env: NodeJS.ProcessEnv,
  options: Pick<StdioOptions, "cwd" | "network">
): { executable: Executable; env: NodeJS.ProcessEnv } {
  const sandbox = sandboxState();

  if (sandbox.blocked) {
    throw new McpTransportError(`a política exige isolamento (sandbox: "required"), mas ${sandbox.reason}`);
  }

  if (!sandbox.isolated) {
    return { executable, env };
  }

  const isolatedEnv = {
    ...sandboxEnv(options.cwd, env),
    npm_config_cache: join(options.cwd, ".npm-cache"),
    XDG_CACHE_HOME: join(options.cwd, ".cache")
  };
  // Procurado aqui fora: dentro do bwrap, um programa ausente seria só um erro no stderr.
  const file = findInPath(executable.file, env.PATH);

  if (!file || !existsSync(file)) {
    throw new McpTransportError(`programa não encontrado: ${executable.file}`);
  }

  const readOnly = executable.args.filter(arg => isAbsolute(arg) && existsSync(arg)).map(arg => packageRoot(arg));
  const args = bubblewrapArgs({
    root: options.cwd,
    network: options.network ?? true,
    file,
    env: isolatedEnv,
    readOnly: [...readOnly, file]
  });

  return {
    executable: { file: bubblewrapPath() as string, args: [...args, file, ...executable.args] },
    env: isolatedEnv
  };
}

export class StdioTransport implements McpTransport {
  private child: ChildProcessWithoutNullStreams | null = null;
  private stderr = "";
  // Encerra a conexão com o motivo (definido em start).
  private fail: (error: Error) => void = () => {};

  constructor(private readonly options: StdioOptions) {}

  // Últimas linhas do stderr do servidor, sem segredos, para mensagens de erro.
  get diagnostics(): string {
    return redactSecrets(this.stderr.trim()).text.split("\n").slice(-3).join(" | ");
  }

  start(onMessage: (message: JsonRpcMessage) => void, onClose: (error?: Error) => void): Promise<void> {
    let executable: Executable;
    let env = serverEnv(this.options.env, this.options.source);

    try {
      executable = serverExecutable(this.options.command, this.options.args);
      ({ executable, env } = isolateServer(executable, env, this.options));
    } catch (error) {
      return Promise.reject(error);
    }

    return new Promise((resolve, reject) => {
      // Sem shell: o comando e os argumentos vão como estão na política.
      const child = spawn(executable.file, executable.args, {
        cwd: this.options.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
        // Grupo de processos próprio (Linux e macOS), para encerrar também os netos. Também
        // tira o servidor do Ctrl+C do terminal, que é tratado pela CLI.
        detached: process.platform !== "win32"
      });

      this.child = child;
      let buffer = "";
      let started = false;
      let closed = false;

      const finish = (error?: Error) => {
        if (!closed) {
          closed = true;
          onClose(error);
        }
      };

      this.fail = error => {
        finish(error);
        this.kill();
      };

      child.once("spawn", () => {
        started = true;

        if (child.pid !== undefined) {
          running.add(child.pid);
        }

        resolve();
      });

      child.once("error", error => {
        const message = (error as NodeJS.ErrnoException).code === "ENOENT"
          ? `programa não encontrado: ${this.options.command}`
          : error.message;

        if (!started) {
          reject(new McpTransportError(message));
        }

        finish(new McpTransportError(message));
      });

      // Escrever para um servidor que já terminou dá EPIPE no stdin; sem este tratamento, o erro
      // derrubaria a CLI. Vira o fim da conexão, como o próprio término do servidor.
      child.stdin.on("error", error => {
        finish(new McpTransportError(`não foi possível escrever para o servidor: ${error.message}`));
      });

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;

        if (Buffer.byteLength(buffer) > MAX_MESSAGE_BYTES) {
          buffer = "";
          finish(new McpTransportError("o servidor mandou uma mensagem maior que o limite."));
          this.kill();
          return;
        }

        let newline: number;

        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);

          if (!line) {
            continue;
          }

          try {
            parseMessages(line).forEach(onMessage);
          } catch {
            // Linha que não é JSON (log no stdout): ignorada.
          }
        }
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        this.stderr = (this.stderr + chunk).slice(-STDERR_TAIL);
      });

      child.once("close", code => {
        if (child.pid !== undefined) {
          running.delete(child.pid);
        }

        const detail = this.diagnostics;
        finish(new McpTransportError(`o servidor terminou (código ${code ?? "?"})${detail ? `: ${detail}` : ""}.`));
      });
    });
  }

  async send(message: JsonRpcMessage): Promise<void> {
    const child = this.child;

    if (!child || child.exitCode !== null || !child.stdin.writable) {
      throw new McpTransportError("o servidor não está rodando.");
    }

    // Só as respostas a pedidos do servidor contam: um pedido nosso grande é legítimo, mas um
    // servidor que pede sem parar e não lê o que recebe faz as respostas se acumularem.
    const isReply = message.method === undefined;

    if (isReply && child.stdin.writableLength > MAX_PENDING_WRITE_BYTES) {
      const error = new McpTransportError("o servidor não está lendo o que recebe (fila de escrita cheia); a conexão foi encerrada.");
      this.fail(error);
      throw error;
    }

    await new Promise<void>((resolve, reject) => {
      child.stdin.write(`${JSON.stringify(message)}\n`, error => (error ? reject(error) : resolve()));
    });
  }

  private kill(): void {
    const pid = this.child?.pid;

    if (pid === undefined) {
      return;
    }

    // Mesmo que o servidor já tenha saído, os netos podem continuar no grupo.
    killTree(pid, "SIGTERM");

    // O reforço só com o servidor ainda rodando: depois que o grupo acaba, o número dele pode
    // ser reaproveitado pelo sistema, e o sinal atingiria outro programa.
    setTimeout(() => {
      if (running.has(pid)) {
        killTree(pid, "SIGKILL");
      }
    }, 2000).unref();
  }

  async close(): Promise<void> {
    this.child?.stdin.end();
    this.kill();
  }
}

export interface HttpOptions {
  url: string;
  // Cabeçalho → valor (já lido das variáveis da política).
  headers: Record<string, string>;
  fetch?: typeof fetch;
}

const SESSION_HEADER = "mcp-session-id";

// Um evento SSE incompleto não pode crescer sem limite (o total da resposta já é limitado).
export const MAX_EVENT_CHARS = 1024 * 1024;

// Leitura incremental de SSE: cada pedaço novo é processado uma vez só (sem reler o que já
// chegou), e os eventos completos saem assim que terminam.
export class SseParser {
  // O evento em andamento, em pedaços (juntar a cada chegada recopiaria tudo).
  private parts: string[] = [];
  private length = 0;
  // Último caractere já recebido: um "\n" nele e outro no começo do pedaço fecham um evento.
  private tail = "";
  private pendingCr = false;

  push(chunk: string): JsonRpcMessage[] {
    let text = chunk;

    // Um "\r" no fim do pedaço pode ser a primeira metade de um "\r\n".
    if (this.pendingCr) {
      text = `\r${text}`;
      this.pendingCr = false;
    }

    if (text.endsWith("\r")) {
      this.pendingCr = true;
      text = text.slice(0, -1);
    }

    text = text.replace(/\r\n?/g, "\n");

    // O último fim de evento, procurando só no pedaço novo (com o caractere anterior).
    const joined = this.tail + text;
    let last = -1;

    for (let at = joined.indexOf("\n\n"); at >= 0; at = joined.indexOf("\n\n", at + 2)) {
      last = at;
    }

    let messages: JsonRpcMessage[] = [];

    if (last >= 0) {
      const cut = last + 2 - this.tail.length;
      messages = parseSse(this.parts.join("") + text.slice(0, cut));
      text = text.slice(cut);
      this.parts = [];
      this.length = 0;
    }

    if (text) {
      this.parts.push(text);
      this.length += text.length;
      this.tail = text.slice(-1);
    } else if (last >= 0) {
      this.tail = "";
    }

    if (this.length > MAX_EVENT_CHARS) {
      throw new McpTransportError("o servidor mandou um evento maior que o limite.");
    }

    return messages;
  }

  end(): JsonRpcMessage[] {
    const rest = this.parts.join("");
    this.parts = [];
    this.length = 0;
    this.tail = "";
    return rest.trim() ? parseSse(rest) : [];
  }
}

// Lê o corpo com limite de tamanho e entrega cada mensagem assim que chega (SSE ou JSON). Para
// de ler quando `done` diz que a mensagem esperada já veio: um servidor que mantém o stream
// aberto depois da resposta não prende o cliente.
async function readMessages(
  response: Response,
  onMessage: (message: JsonRpcMessage) => void,
  done: (message: JsonRpcMessage) => boolean
): Promise<void> {
  const reader = response.body?.getReader();

  if (!reader) {
    return;
  }

  const sse = (response.headers.get("content-type") ?? "").includes("text/event-stream");
  const parser = new SseParser();
  const decoder = new TextDecoder();
  let json = "";
  let bytes = 0;

  const deliver = (messages: JsonRpcMessage[]): boolean => {
    for (const message of messages) {
      onMessage(message);

      if (done(message)) {
        return true;
      }
    }

    return false;
  };

  while (true) {
    const { done: ended, value } = await reader.read();

    if (ended) {
      const rest = decoder.decode();

      if (sse) {
        deliver([...parser.push(rest), ...parser.end()]);
      } else if ((json + rest).trim()) {
        deliver(parseMessages(json + rest));
      }

      return;
    }

    bytes += value.byteLength;

    if (bytes > MAX_MESSAGE_BYTES) {
      await reader.cancel();
      throw new McpTransportError("o servidor mandou uma resposta maior que o limite.");
    }

    const text = decoder.decode(value, { stream: true });

    if (!sse) {
      json += text;
      continue;
    }

    try {
      if (deliver(parser.push(text))) {
        await reader.cancel();
        return;
      }
    } catch (error) {
      await reader.cancel();
      throw error;
    }
  }
}

// Eventos SSE ("data: ..." até uma linha em branco), cada um uma mensagem JSON-RPC.
export function parseSse(text: string): JsonRpcMessage[] {
  const messages: JsonRpcMessage[] = [];

  for (const block of text.replace(/\r\n?/g, "\n").split("\n\n")) {
    const data = block
      .split("\n")
      .filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).replace(/^ /, ""))
      .join("\n");

    if (data.trim()) {
      try {
        messages.push(...parseMessages(data));
      } catch {
        // Evento que não é JSON: ignorado.
      }
    }
  }

  return messages;
}

export class HttpTransport implements McpTransport {
  private onMessage: ((message: JsonRpcMessage) => void) | null = null;
  private session: string | null = null;
  private protocolVersion: string | null = null;

  constructor(private readonly options: HttpOptions) {}

  async start(onMessage: (message: JsonRpcMessage) => void): Promise<void> {
    this.onMessage = onMessage;
  }

  setProtocolVersion(version: string): void {
    this.protocolVersion = version;
  }

  private headers(): Record<string, string> {
    return {
      ...this.options.headers,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(this.session ? { [SESSION_HEADER]: this.session } : {}),
      ...(this.protocolVersion ? { "mcp-protocol-version": this.protocolVersion } : {})
    };
  }

  async send(message: JsonRpcMessage, signal?: AbortSignal): Promise<void> {
    const fetcher = this.options.fetch ?? fetch;
    let response: Response;

    try {
      response = await fetcher(this.options.url, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(message),
        // Um redirecionamento levaria os cabeçalhos (com o token) para outro endereço.
        redirect: "error",
        signal
      });
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }

      throw new McpTransportError(`falha ao conectar: ${error instanceof Error ? error.message : String(error)}`);
    }

    const session = response.headers.get(SESSION_HEADER);

    if (session) {
      this.session = session;
    }

    if (response.status === 202 || response.status === 204) {
      await response.body?.cancel();
      return;
    }

    if (!response.ok) {
      await response.body?.cancel();
      throw new McpTransportError(`o servidor respondeu HTTP ${response.status}.`);
    }

    // Avisos e respostas nossas não esperam nada de volta: o corpo, se houver, é descartado
    // (um servidor poderia mantê-lo aberto para sempre).
    const isRequest = typeof message.method === "string" && message.id !== undefined;

    if (!isRequest) {
      await response.body?.cancel();
      return;
    }

    await readMessages(
      response,
      item => this.onMessage?.(item),
      item => item.id === message.id && item.method === undefined
    );
  }

  async close(): Promise<void> {
    if (!this.session) {
      return;
    }

    // Encerra a sessão no servidor, sem esperar muito.
    try {
      await (this.options.fetch ?? fetch)(this.options.url, {
        method: "DELETE",
        headers: this.headers(),
        redirect: "error",
        signal: AbortSignal.timeout(2000)
      });
    } catch {
      // O servidor expira a sessão sozinho.
    }

    this.session = null;
  }
}
