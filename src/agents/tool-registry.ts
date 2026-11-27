import { listProjectFiles } from "../tools/list-files.js";
import { readProjectFile, readProjectImage } from "../tools/read-file.js";
import { searchProjectCode } from "../tools/search-code.js";
import {
  commitFiles,
  describeSensitiveExclusions,
  gitDiff,
  gitLog,
  gitStatus,
  prepareCommit,
  type CommitPlan
} from "../tools/git-tools.js";
import {
  applyChange,
  prepareCreate,
  prepareEdit,
  type PendingChange
} from "../tools/edit-file.js";
import { evaluateCommand, formatCommand } from "../tools/command-policy.js";
import { describeExecution } from "../tools/command-preview.js";
import { describeSandbox, sandboxState, type SandboxState } from "../tools/sandbox.js";
import {
  runShellCommand,
  runWorkspaceCommand,
  type CommandResult
} from "../tools/run-command.js";
import { isFreeMode } from "../config/permissions.js";
import { parsePlan, planSummary } from "./plan.js";
import { browserManager, formatSnapshot, looksIrreversible, parseBrowserUrl, type PageSnapshot } from "../tools/browser.js";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadSettings } from "../config/settings.js";
import { getPolicy } from "../config/policy.js";
import { redactSecrets } from "../core/secret-scan.js";
import { isImage, SENSITIVE_PATHSPECS } from "../workspace/file-permissions.js";
import {
  captureContents,
  CHANGE_LABELS,
  diffSnapshots,
  resolveCommandChanges,
  takeSnapshot,
  type CommandChange,
  type WorkspaceSnapshot
} from "../workspace/workspace-snapshot.js";
import type { ProjectContext } from "../workspace/project-context.js";
import type {
  ToolDefinition,
  ToolImage,
  ToolInputSchema
} from "../providers/types.js";

export type ToolArgs = Record<string, unknown>;

export type ApprovalDecision = "approve" | "deny" | "cancel";

export type ApprovalRequest =
  | { kind: "file"; change: PendingChange }
  // details: o que o comando vai de fato executar (scripts do package.json, binário usado).
  | { kind: "command"; command: string; cwd: string; timeoutMs: number; details: string[]; isolated: boolean }
  | { kind: "commit"; plan: CommitPlan }
  // Ferramenta de um servidor MCP da política: o efeito fica fora do workspace.
  | { kind: "mcp"; server: string; tool: string; args: Record<string, unknown> }
  // Navegador do agente: abrir um site novo ou uma ação que parece irreversível.
  | { kind: "browser"; action: string; url: string; reason: string };

export type ApprovalHandler = (request: ApprovalRequest) => Promise<ApprovalDecision>;

export interface ToolExecutionContext {
  // Sem handler, toda alteração ou comando é negado.
  approve?: ApprovalHandler;
  onChangeApplied?: (change: PendingChange) => void;
  onCommandResult?: (result: CommandResult) => void;
  signal?: AbortSignal;
  // Arquivos alterados pelo agente na tarefa atual (padrão do git_commit).
  changedFiles?: () => string[];
  // Arquivos que um comando aprovado criou, alterou ou removeu (fora do /undo).
  onCommandChanges?: (command: string, changes: CommandChange[]) => void;
  // Segredos trocados por marcador antes de a saída ir para o modelo.
  onSecretsRedacted?: (tool: string, count: number, kinds: string[]) => void;
  // O modelo atual enxerga imagens nos resultados (sem isso, read_file recusa imagens).
  readsImages?: boolean;
}

// Lançado quando o usuário cancela a tarefa inteira em uma aprovação.
export class AgentCancelledError extends Error {
  constructor() {
    super("Tarefa cancelada pelo usuário.");
    this.name = "AgentCancelledError";
  }
}

// Recusa do usuário numa aprovação: a mensagem completa orienta o modelo,
// e `kind` permite à interface mostrar só um aviso curto.
export class ToolDeniedError extends Error {
  constructor(
    message: string,
    readonly kind: "file" | "command" | "commit" | "mcp" | "browser"
  ) {
    super(message);
    this.name = "ToolDeniedError";
  }
}

// Saída com imagens anexadas (read_file de uma imagem). O texto passa pelos filtros de sempre;
// as imagens vão como estão.
export interface ToolOutput {
  text: string;
  images: ToolImage[];
}

export interface Tool extends ToolDefinition {
  execute(args: ToolArgs, context: ToolExecutionContext): Promise<string | ToolOutput> | string | ToolOutput;
}

// Limite de caracteres devolvidos ao modelo por chamada.
export const MAX_TOOL_OUTPUT = 20_000;

// Caminhos locais nas saídas (stack traces, mensagens de erro) trocados por marcadores:
// o modelo não precisa deles e eles expõem o nome do usuário.
export const WORKSPACE_TOKEN = "<workspace>";

export function maskLocalPaths(text: string, root: string, home = homedir()): string {
  const replacements: [string, string][] = [];

  for (const [path, token] of [[root, WORKSPACE_TOKEN], [home, "~"]] as const) {
    // A pasta raiz do sistema ("/") ou vazia não é mascarada.
    if (path.length > 3) {
      replacements.push([path, token]);

      // No Windows, as saídas trazem o mesmo caminho com "\\" ou com "/".
      if (path.includes("\\")) {
        replacements.push([path.replaceAll("\\", "/"), token]);
      }
    }
  }

  // O caminho mais longo primeiro: o workspace costuma estar dentro da pasta pessoal.
  replacements.sort((a, b) => b[0].length - a[0].length);

  // Só o caminho inteiro: /home/ana não pode virar marcador dentro de /home/anabela.
  return replacements.reduce((result, [path, token]) => {
    const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return result.replace(new RegExp(`${escaped}(?![\\w.-])`, "g"), token);
  }, text);
}

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  // Com root, caminhos locais são mascarados nas saídas e nos erros.
  constructor(private readonly root?: string) {}

  private mask(text: string): string {
    return this.root ? maskLocalPaths(text, this.root) : text;
  }

  register(tool: Tool): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }

  definitions(): ToolDefinition[] {
    return this.list().map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema
    }));
  }

  async execute(
    name: string,
    args: ToolArgs = {},
    context: ToolExecutionContext = {}
  ): Promise<string> {
    return (await this.executeWithImages(name, args, context)).text;
  }

  async executeWithImages(
    name: string,
    args: ToolArgs = {},
    context: ToolExecutionContext = {}
  ): Promise<ToolOutput> {
    const tool = this.tools.get(name);

    if (!tool) {
      throw new Error(`Tool desconhecida: ${name}`);
    }

    validateArgs(tool.inputSchema, args);

    let output: string;
    let images: ToolImage[] = [];

    try {
      const result = await tool.execute(args, context);

      if (typeof result === "object" && result !== null) {
        output = result.text;
        images = result.images;
      } else {
        output = String(result);
      }
    } catch (error) {
      // Mensagens de erro também vão ao modelo (ex.: stderr do git commit).
      if (isFreeMode() && error instanceof Error && !(error instanceof AgentCancelledError) && !(error instanceof ToolDeniedError)) {
        const limited = truncate(error.message);

        if (limited !== error.message) {
          throw new Error(limited);
        }
      } else if (error instanceof Error && !(error instanceof AgentCancelledError) && !(error instanceof ToolDeniedError)) {
        const redacted = redactSecrets(error.message);
        const masked = this.mask(redacted.text);

        if (redacted.count > 0) {
          context.onSecretsRedacted?.(name, redacted.count, redacted.kinds);
        }

        // Erros também respeitam o limite das saídas (um servidor MCP decide o tamanho deles).
        const limited = truncate(masked);

        if (limited !== error.message) {
          throw new Error(limited);
        }
      }

      throw error;
    }

    // Modo livre (/permissions livre): a saída vai ao modelo como está, sem filtro de segredos.
    if (isFreeMode()) {
      return { text: truncate(output), images };
    }

    // Antes de truncar: um bloco de chave cortado ao meio ainda seria detectado,
    // mas assim a contagem informada ao usuário é a do conteúdo inteiro.
    const redacted = redactSecrets(this.mask(output));

    if (redacted.count === 0) {
      return { text: truncate(redacted.text), images };
    }

    context.onSecretsRedacted?.(name, redacted.count, redacted.kinds);

    return {
      text: truncate(redacted.text) +
        `\n[${redacted.count} segredo(s) (${redacted.kinds.join(", ")}) substituído(s) por marcador antes de chegar a você. ` +
        "Não tente recuperá-los. Em edit_file, não inclua linhas com o marcador em old_text nem em new_text.]",
      images
    };
  }
}

export function validateArgs(schema: ToolInputSchema, args: ToolArgs): void {
  for (const key of schema.required ?? []) {
    if (args[key] === undefined || args[key] === null) {
      throw new Error(`Argumento obrigatório ausente: ${key}`);
    }
  }

  for (const [key, value] of Object.entries(args)) {
    // Só as chaves do próprio schema: "constructor" ou "__proto__" achariam Object.prototype.
    const property = Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;

    if (!property) {
      throw new Error(`Argumento desconhecido: ${key}`);
    }

    if (value === undefined || value === null) {
      continue;
    }

    // Um tipo, uma lista de tipos (ferramentas MCP) ou nenhum (anyOf, schema livre).
    const declared = (property as { type?: unknown }).type;
    const types = Array.isArray(declared) ? declared.map(String) : typeof declared === "string" ? [declared] : [];

    if (types.length > 0 && !types.some(type => matchesType(type, value))) {
      throw new Error(`Argumento ${key} deve ser do tipo ${types.join(" ou ")}.`);
    }
  }
}

function matchesType(type: string, value: unknown): boolean {
  switch (type) {
    case "string": return typeof value === "string";
    case "boolean": return typeof value === "boolean";
    case "integer": return Number.isInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "array": return Array.isArray(value);
    case "object": return typeof value === "object" && value !== null && !Array.isArray(value);
    case "null": return value === null;
    default: return true;
  }
}

function truncate(output: string): string {
  if (output.length <= MAX_TOOL_OUTPUT) {
    return output;
  }

  return `${output.slice(0, MAX_TOOL_OUTPUT)}\n[saída truncada em ${MAX_TOOL_OUTPUT} caracteres]`;
}

// Sem end_line, lê no máximo READ_DEFAULT_LINES: arquivos inteiros encarecem
// todas as etapas seguintes, já que a saída fica no histórico da tarefa.
export const READ_DEFAULT_LINES = 400;

export function readWithLimit(
  content: string,
  startLine?: number,
  endLine?: number
): string {
  const start = Math.max(1, startLine ?? 1);

  if (endLine !== undefined) {
    return numberLines(content, start, endLine);
  }

  const total = content.split(/\r?\n/).length;
  const end = start + READ_DEFAULT_LINES - 1;
  const text = numberLines(content, start, end);

  return end < total
    ? `${text}\n[mostrando linhas ${start}-${end} de ${total}; use start_line/end_line para ler o restante]`
    : text;
}

export function numberLines(
  content: string,
  startLine = 1,
  endLine?: number
): string {
  const lines = content.split(/\r?\n/);
  const start = Math.max(1, startLine);
  const end = Math.min(lines.length, endLine ?? lines.length);

  if (start > lines.length) {
    return `(arquivo tem ${lines.length} linhas)`;
  }

  return lines
    .slice(start - 1, end)
    .map((line, index) => `${String(start + index).padStart(5)}  ${line}`)
    .join("\n");
}

function readImageForModel(
  workspace: ProjectContext,
  path: string,
  context: ToolExecutionContext
): ToolOutput {
  if (!context.readsImages) {
    throw new Error("Este modelo não lê imagens. Peça ao usuário para trocar de modelo com /use (Claude, GPT, Gemini e Grok leem).");
  }

  const { image, label } = readProjectImage(workspace, path);

  return { text: `[Imagem ${path} (${label}) anexada a este resultado.]`, images: [image] };
}

export function createDefaultTools(workspace: ProjectContext): ToolRegistry {
  const registry = new ToolRegistry(workspace.root);
  const maxListed = 500;

  registry.register({
    name: "list_files",
    description:
      "Lista caminhos de arquivos do workspace (ignora dependências, builds e segredos).",
    inputSchema: { type: "object", properties: {} },
    execute: () => {
      const files = listProjectFiles(workspace, maxListed);
      const note = files.length >= maxListed
        ? `\n[lista limitada a ${maxListed} arquivos]`
        : "";
      return (files.join("\n") || "(nenhum arquivo)") + note;
    }
  });

  registry.register({
    name: "read_file",
    description:
      `Lê um arquivo de texto do workspace com linhas numeradas (até ${READ_DEFAULT_LINES} linhas por vez). ` +
      "Também lê PDF, extraindo o texto, e imagens PNG, JPEG e WebP, que você vê (só leitura). " +
      "Use start_line/end_line para trechos; prefira ler só o necessário.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Caminho relativo à raiz do workspace." },
        start_line: { type: "integer", description: "Primeira linha (1 = início)." },
        end_line: { type: "integer", description: "Última linha, inclusiva." }
      },
      required: ["path"]
    },
    execute: async (args, context) => {
      const path = String(args.path);

      if (isImage(path)) {
        return readImageForModel(workspace, path, context);
      }

      return readWithLimit(
        await readProjectFile(workspace, path),
        args.start_line as number | undefined,
        args.end_line as number | undefined
      );
    }
  });

  registry.register({
    name: "search_code",
    description:
      "Busca um texto (sem distinguir maiúsculas) nos arquivos do workspace. Retorna arquivo:linha: trecho.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Texto literal a procurar." }
      },
      required: ["query"]
    },
    execute: args => {
      const hits = searchProjectCode(workspace, String(args.query));
      return hits.length === 0
        ? "(nenhum resultado)"
        : hits.map(hit => `${hit.file}:${hit.line}: ${hit.text}`).join("\n");
    }
  });

  // Só organiza a tarefa: não lê nem altera nada. A interface mostra o plano como checklist.
  registry.register({
    name: "update_plan",
    description:
      "Mostra ao usuário o plano da tarefa como checklist e o atualiza. Use em tarefas com 3 ou mais passos: " +
      "chame no início com todos os passos e de novo sempre que um passo terminar ou o plano mudar. " +
      "Um passo por linha, começando com [x] feito, [>] em andamento ou [ ] pendente; só um passo em andamento por vez.",
    inputSchema: {
      type: "object",
      properties: {
        plan: { type: "string", description: "Ex.: \"[x] Ler o componente\\n[>] Corrigir o evento\\n[ ] Rodar os testes\"" }
      },
      required: ["plan"]
    },
    execute: args => `Plano atualizado: ${planSummary(parsePlan(String(args.plan)))}.`
  });

  registry.register({
    name: "git_status",
    description: "Mostra git status do workspace.",
    inputSchema: { type: "object", properties: {} },
    execute: () => gitStatus(workspace)
  });

  registry.register({
    name: "git_diff",
    description: "Mostra as alterações não commitadas (git diff).",
    inputSchema: { type: "object", properties: {} },
    execute: () => gitDiff(workspace)
  });

  registry.register({
    name: "git_log",
    description: "Mostra commits recentes.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "Quantidade de commits (1 a 50)." }
      }
    },
    execute: args => {
      const limit = Math.min(50, Math.max(1, Number(args.limit) || 8));
      return gitLog(workspace, limit);
    }
  });

  registry.register({
    name: "edit_file",
    description:
      "Propõe substituir um trecho exato e único de um arquivo existente. " +
      "O usuário vê o diff e precisa aprovar; só considere aplicado se o resultado disser isso. " +
      "Leia o arquivo antes e copie old_text exatamente, com contexto suficiente para ser único.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Caminho relativo à raiz do workspace." },
        old_text: { type: "string", description: "Trecho atual, exato, sem números de linha." },
        new_text: { type: "string", description: "Texto que substituirá old_text." }
      },
      required: ["path", "old_text", "new_text"]
    },
    execute: (args, context) =>
      requestChange(
        workspace,
        prepareEdit(workspace, String(args.path), String(args.old_text), String(args.new_text)),
        context
      )
  });

  registry.register({
    name: "create_file",
    description:
      "Propõe criar um arquivo novo (falha se já existir). O usuário vê o conteúdo e precisa aprovar.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Caminho relativo à raiz do workspace." },
        content: { type: "string", description: "Conteúdo completo do arquivo." }
      },
      required: ["path", "content"]
    },
    execute: (args, context) =>
      requestChange(
        workspace,
        prepareCreate(workspace, String(args.path), String(args.content)),
        context
      )
  });

  // A política da empresa pode desligar a execução de comandos: a ferramenta nem é oferecida.
  if (getPolicy().runCommand && isFreeMode()) {
    registry.register({
      name: "run_command",
      description:
        "Executa um comando no shell do sistema, na pasta do workspace (modo livre: pipes, &&, redirecionamentos, " +
        "instalações, git, docker e qualquer programa são permitidos, sem isolamento e com internet). " +
        "Use para testar, instalar dependências, rodar scripts e investigar. Evite comandos interativos ou que nunca terminam " +
        "(servidores, watch): eles param no tempo limite.",
      inputSchema: {
        type: "object",
        properties: {
          command: { type: "string", description: "Comando completo, ex.: npm install && npm test" }
        },
        required: ["command"]
      },
      execute: async (args, context) => {
        const command = String(args.command).trim();

        if (!command) {
          throw new Error("Comando vazio.");
        }

        const sandbox = sandboxState();
        const timeoutMs = loadSettings().commandTimeoutMs;
        const decision = context.approve
          ? await context.approve({
            kind: "command",
            command,
            cwd: workspace.root,
            timeoutMs,
            details: ["Roda no shell do sistema (modo livre)."],
            isolated: false
          })
          : "deny";

        if (decision === "cancel") {
          throw new AgentCancelledError();
        }

        if (decision === "deny") {
          throw new ToolDeniedError(
            `O usuário NEGOU a execução de "${command}". Nada foi executado. ` +
            "Não repita o mesmo comando; pergunte ou siga sem ele.",
            "command"
          );
        }

        const before = safeSnapshot(workspace);
        const contents = before ? captureContents(workspace, before) : new Map<string, string>();
        const result = await runShellCommand(workspace, command, timeoutMs, context.signal);
        context.onCommandResult?.(result);

        const after = before && safeSnapshot(workspace);
        const changes = before && after
          ? resolveCommandChanges(workspace, diffSnapshots(before, after), contents)
          : [];

        if (changes.length > 0) {
          context.onCommandChanges?.(command, changes);
        }

        if (result.cancelled) {
          throw new AgentCancelledError();
        }

        return formatCommandResult(result) + describeCommandChanges(changes, before, after) + describeOffline(sandbox, result);
      }
    });
  } else if (getPolicy().runCommand) {
    registry.register({
      name: "run_command",
      description:
        "Propõe executar UM comando no workspace (sem shell: nada de pipes, &&, redirecionamentos). " +
        "Permitidos: npm test, npm run <script>, npx <ferramenta local>, tsc, node <arquivo>, git status/diff/log/show/blame/ls-files. " +
        "Em git diff/log/show/ls-files, .env, chaves e credenciais ficam fora da saída; separe caminhos com \"--\" (git log -p -- src). " +
        "Argumentos para o script do npm vão depois de \"--\" (npm test -- --grep x); caminhos sempre relativos ao workspace. " +
        "Instalações, publicação, alterações de git e opções que rodam código inline (node -e, --require, --import) são bloqueadas. " +
        "O usuário precisa aprovar cada execução.",
      inputSchema: {
        type: "object",
        properties: {
          command: { type: "string", description: "Comando completo, ex.: npm test" }
        },
        required: ["command"]
      },
      execute: async (args, context) => {
        const verdict = evaluateCommand(String(args.command), arg => existsSync(join(workspace.root, arg)));

        if (!verdict.allowed) {
          throw new Error(`Comando bloqueado pela política: ${verdict.reason}`);
        }

        const sandbox = sandboxState();

        if (sandbox.blocked) {
          throw new Error(`Comando bloqueado: a política exige isolamento (sandbox: "required"), mas ${sandbox.reason}. Siga sem executar comandos.`);
        }

        const command = formatCommand(verdict.argv);
        const timeoutMs = loadSettings().commandTimeoutMs;
        const decision = context.approve
          ? await context.approve({
            kind: "command",
            command,
            cwd: workspace.root,
            timeoutMs,
            details: [...describeExecution(workspace.root, verdict.argv), describeSandbox(sandbox)],
            isolated: sandbox.isolated
          })
          : "deny";

        if (decision === "cancel") {
          throw new AgentCancelledError();
        }

        if (decision === "deny") {
          throw new ToolDeniedError(
            `O usuário NEGOU a execução de "${command}". Nada foi executado. ` +
            "Não repita o mesmo comando; pergunte ou siga sem ele.",
            "command"
          );
        }

        const [binary, ...rest] = verdict.argv;
        const before = safeSnapshot(workspace);
        // Cópia do conteúdo para o /undo poder reverter o que o comando alterar.
        const contents = before ? captureContents(workspace, before) : new Map<string, string>();
        const result = await runWorkspaceCommand(workspace, binary, rest, timeoutMs, context.signal);
        context.onCommandResult?.(result);

        // Mesmo cancelado, o comando pode ter alterado arquivos antes de ser encerrado.
        const after = before && safeSnapshot(workspace);
        const changes = before && after
          ? resolveCommandChanges(workspace, diffSnapshots(before, after), contents)
          : [];

        if (changes.length > 0) {
          context.onCommandChanges?.(command, changes);
        }

        if (result.cancelled) {
          throw new AgentCancelledError();
        }

        const excluded = verdict.argv.at(-1) === SENSITIVE_PATHSPECS.at(-1)
          ? await describeSensitiveExclusions(workspace, context.signal)
          : "";

        return formatCommandResult(result) + excluded + describeCommandChanges(changes, before, after) + describeOffline(sandbox, result);
      }
    });
  }

  if (getPolicy().browser) {
    registerBrowserTools(registry);
  }

  registry.register({
    name: "git_commit",
    description:
      "Propõe um commit Git com os arquivos indicados (ou, sem paths, os alterados nesta tarefa). " +
      "Use SOMENTE quando o usuário pedir para commitar. O usuário vê mensagem, arquivos e resumo e precisa aprovar. " +
      "Escreva a mensagem no estilo do projeto (veja git_log).",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "Mensagem do commit." },
        paths: { type: "string", description: "Arquivos separados por espaço ou quebra de linha (opcional)." }
      },
      required: ["message"]
    },
    execute: async (args, context) => {
      const paths = typeof args.paths === "string" && args.paths.trim()
        ? args.paths.split(/[\s,]+/).filter(Boolean)
        : context.changedFiles?.() ?? [];

      const plan = await prepareCommit(workspace, String(args.message), paths, context.signal);
      const decision = context.approve
        ? await context.approve({ kind: "commit", plan })
        : "deny";

      if (decision === "cancel") {
        throw new AgentCancelledError();
      }

      if (decision === "deny") {
        throw new ToolDeniedError(
          "O usuário NEGOU o commit. Nada foi commitado. Não repita o commit sem um novo pedido do usuário.",
          "commit"
        );
      }

      const hash = await commitFiles(workspace, plan, context.signal);

      return `Commit ${hash} criado com aprovação do usuário (${plan.files.length} arquivo(s)): ${plan.message.split("\n")[0]}`;
    }
  });

  return registry;
}

// Falha de rede num comando isolado: o motivo provável é o isolamento, não o projeto.
const OFFLINE_ERROR = /\b(ENOTFOUND|EAI_AGAIN|ENETUNREACH|getaddrinfo)\b|Could not resolve host/;

function describeOffline(sandbox: SandboxState, result: CommandResult): string {
  if (!sandbox.isolated || sandbox.network || result.exitCode === 0 || !OFFLINE_ERROR.test(result.stdout + result.stderr)) {
    return "";
  }

  return "\n\nObservação: o comando roda isolado e sem internet. Se ele precisa de rede, a empresa pode liberar com \"sandboxNetwork\": true na política. Não tente contornar o isolamento.";
}

// Mantém o final da saída, onde normalmente estão o resumo e os erros dos testes.
const MAX_COMMAND_FOR_MODEL = 12_000;

export function formatCommandResult(result: CommandResult): string {
  const status = result.timedOut
    ? `tempo esgotado após ${result.durationMs} ms (processo encerrado)`
    : `exit code ${result.exitCode}`;

  const output = [
    result.stdout && `--- stdout ---\n${result.stdout}`,
    result.stderr && `--- stderr ---\n${result.stderr}`
  ].filter(Boolean).join("\n") || "(sem saída)";

  const tail = output.length > MAX_COMMAND_FOR_MODEL
    ? `[início da saída omitido]\n${output.slice(output.length - MAX_COMMAND_FOR_MODEL)}`
    : output;

  return `$ ${result.command}\n${status} • ${result.durationMs} ms\n${tail}`;
}

function safeSnapshot(workspace: ProjectContext): WorkspaceSnapshot | null {
  try {
    return takeSnapshot(workspace);
  } catch {
    return null;
  }
}

// Informa o modelo do que o comando alterou, para que ele não precise deduzir.
function describeCommandChanges(
  changes: CommandChange[],
  before: WorkspaceSnapshot | null,
  after: WorkspaceSnapshot | null
): string {
  if (!before || !after) {
    return "\n[Não foi possível verificar se o comando alterou arquivos.]";
  }

  const partial = before.complete && after.complete
    ? ""
    : " (verificação parcial: o projeto tem mais arquivos que o limite)";

  if (changes.length === 0) {
    return partial ? `\n[Nenhum arquivo alterado pelo comando${partial}.]` : "";
  }

  const list = changes
    .map(change => `${change.path} (${CHANGE_LABELS[change.kind]}${change.undoable ? "" : ", sem cópia para o /undo"})`)
    .join(", ");
  const undo = changes.some(change => change.undoable)
    ? " O AI Terminal Hub guardou o conteúdo anterior: o usuário pode reverter com /undo depois da tarefa."
    : "";
  return `\n[Arquivos alterados pelo comando${partial}: ${list}.${undo}]`;
}

async function requestChange(
  workspace: ProjectContext,
  change: PendingChange,
  context: ToolExecutionContext
): Promise<string> {
  const decision = context.approve
    ? await context.approve({ kind: "file", change })
    : "deny";

  if (decision === "cancel") {
    throw new AgentCancelledError();
  }

  if (decision === "deny") {
    throw new ToolDeniedError(
      `O usuário NEGOU a alteração em ${change.path}. Nada foi gravado. ` +
      "Não repita a mesma proposta; pergunte ou ajuste a abordagem.",
      "file"
    );
  }

  const path = applyChange(workspace, change);
  context.onChangeApplied?.(change);

  return change.kind === "create"
    ? `Arquivo ${path} criado com aprovação do usuário.`
    : `Alteração aplicada em ${path} com aprovação do usuário.`;
}

// Pede aprovação para uma ação do navegador; recusa e cancelamento viram os erros de sempre.
async function approveBrowser(
  context: ToolExecutionContext,
  request: Extract<ApprovalRequest, { kind: "browser" }>
): Promise<void> {
  const decision = context.approve ? await context.approve(request) : "deny";

  if (decision === "cancel") {
    throw new AgentCancelledError();
  }

  if (decision === "deny") {
    throw new ToolDeniedError(
      `O usuário NEGOU no navegador: ${request.action}. Nada foi feito. Não repita a mesma ação; pergunte ou siga de outro jeito.`,
      "browser"
    );
  }
}

// Texto da página e, para modelos com visão (e com imagens liberadas pela política), o print.
function browserOutput(snapshot: PageSnapshot, context: ToolExecutionContext): ToolOutput {
  const text = formatSnapshot(snapshot);

  if (!context.readsImages || !getPolicy().images) {
    return { text, images: [] };
  }

  return { text: `${text}\n\n[Print da página anexado.]`, images: [{ mimeType: "image/jpeg", data: snapshot.screenshot }] };
}

const SITE_APPROVAL_REASON =
  "Primeiro acesso a este site nesta tarefa. O navegador do agente é separado do seu (sem seus logins), " +
  "e o que ele ler aqui vai para o provedor de IA.";

function registerBrowserTools(registry: ToolRegistry): void {
  // Sites já liberados nesta tarefa (um registro de ferramentas por tarefa).
  const approvedHosts = new Set<string>();

  registry.register({
    name: "browser_open",
    description:
      "Abre um endereço (http/https) no navegador do agente, separado do navegador do usuário, e devolve a página: " +
      "elementos clicáveis com ref (e1, e2...), texto visível e, se você enxerga imagens, um print. " +
      "Use para testar sites (inclusive o do projeto em localhost), conferir layout e fluxos. O primeiro acesso a cada site pede aprovação.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Endereço, ex.: http://localhost:3000 ou https://exemplo.com/contato" }
      },
      required: ["url"]
    },
    execute: async (args, context) => {
      const url = parseBrowserUrl(String(args.url));

      if (!approvedHosts.has(url.host)) {
        await approveBrowser(context, { kind: "browser", action: `Abrir ${url.host}`, url: url.href, reason: SITE_APPROVAL_REASON });
        approvedHosts.add(url.host);
      }

      return browserOutput(await browserManager.open(url), context);
    }
  });

  registry.register({
    name: "browser_click",
    description:
      "Clica num elemento da página atual pelo ref da última leitura. Cliques que enviam formulário ou parecem " +
      "irreversíveis (enviar, comprar, pagar, apagar, confirmar) pedem aprovação; marque irreversible=true sempre que a " +
      "ação não puder ser desfeita, mesmo que o texto do botão não deixe claro.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Ref do elemento, ex.: e12" },
        irreversible: { type: "boolean", description: "true se o clique envia, compra, apaga ou não dá para desfazer." }
      },
      required: ["ref"]
    },
    execute: async (args, context) => {
      const ref = String(args.ref).trim();
      const element = await browserManager.describe(ref);

      if (looksIrreversible(element) || args.irreversible === true) {
        await approveBrowser(context, {
          kind: "browser",
          action: `Clicar em ${element.role} ${JSON.stringify(element.name || ref)}`,
          url: browserManager.currentUrl ?? "",
          reason: element.submit
            ? "Envia um formulário: o que foi preenchido sai para o site."
            : "Parece uma ação que não dá para desfazer (enviar, comprar, pagar, apagar, confirmar)."
        });
      }

      return browserOutput(await browserManager.click(ref), context);
    }
  });

  registry.register({
    name: "browser_type",
    description:
      "Preenche um campo (ou escolhe a opção de um select) da página atual pelo ref. Com submit=true, aperta Enter " +
      "depois, o que costuma enviar o formulário e pede aprovação. Use dados de teste, nunca senhas ou dados reais " +
      "que o usuário não tenha dado para isso.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Ref do campo, ex.: e5" },
        text: { type: "string", description: "Texto a escrever (substitui o que houver) ou o nome da opção do select." },
        submit: { type: "boolean", description: "true para apertar Enter depois (envia o formulário)." }
      },
      required: ["ref", "text"]
    },
    execute: async (args, context) => {
      const ref = String(args.ref).trim();
      const element = await browserManager.describe(ref);

      if (args.submit === true) {
        await approveBrowser(context, {
          kind: "browser",
          action: `Preencher ${JSON.stringify(element.name || ref)} e enviar (Enter)`,
          url: browserManager.currentUrl ?? "",
          reason: "Apertar Enter costuma enviar o formulário: o que foi preenchido sai para o site."
        });
      }

      return browserOutput(await browserManager.type(ref, String(args.text), args.submit === true), context);
    }
  });

  registry.register({
    name: "browser_press",
    description: "Aperta uma tecla na página atual (ex.: Escape, Tab, ArrowDown, PageDown). Enter pede aprovação, porque costuma enviar.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: "Nome da tecla no padrão do Playwright, ex.: Escape, Tab, PageDown, Enter." }
      },
      required: ["key"]
    },
    execute: async (args, context) => {
      const key = String(args.key).trim();

      if (!/^[A-Za-z0-9+]{1,30}$/.test(key)) {
        throw new Error(`Tecla inválida: ${key}`);
      }

      if (/(^|\+)Enter$/i.test(key)) {
        await approveBrowser(context, {
          kind: "browser",
          action: `Apertar ${key}`,
          url: browserManager.currentUrl ?? "",
          reason: "Enter costuma enviar o formulário em foco."
        });
      }

      return browserOutput(await browserManager.press(key), context);
    }
  });

  registry.register({
    name: "browser_screenshot",
    description: "Lê de novo a página atual do navegador do agente (elementos com ref, texto e print), por exemplo depois de esperar algo carregar.",
    inputSchema: { type: "object", properties: {} },
    execute: async (_args, context) => {
      if (!browserManager.currentUrl) {
        throw new Error("O navegador ainda não abriu nenhuma página. Use browser_open primeiro.");
      }

      return browserOutput(await browserManager.snapshot(), context);
    }
  });
}
