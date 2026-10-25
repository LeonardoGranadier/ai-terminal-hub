import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { hostname, homedir, userInfo } from "node:os";
import { dirname, resolve } from "node:path";
import { redactSecrets } from "./secret-scan.js";
import { redact } from "../providers/errors.js";

// Registro de auditoria em JSONL, ativado pela política da empresa ("auditLog"), para o
// coletor da empresa (Splunk, Elastic, Datadog...) ler. Diz quem fez o quê, onde e com qual
// provedor, nunca o conteúdo: nada de código, pedidos ou respostas, só nomes de arquivos,
// comandos aprovados, tamanhos e hashes.

const MAX_FIELD_CHARS = 500;

// "~" e "{user}" no caminho: um arquivo por usuário evita permissões compartilhadas.
export function expandAuditPath(path: string, user = safeUser(), home = homedir()): string {
  const expanded = path.replaceAll("{user}", user);
  // "~\" também, para quem escreve o caminho no estilo do Windows.
  return resolve(expanded === "~" || /^~[\\/]/.test(expanded) ? home + expanded.slice(1) : expanded);
}

function safeUser(): string {
  try {
    return userInfo().username;
  } catch {
    return process.env.USER || process.env.USERNAME || "desconhecido";
  }
}

// Texto livre (erros, comandos): sem segredos, sem quebras de linha, tamanho limitado.
export function auditText(text: string): string {
  const clean = redact(redactSecrets(text).text).replace(/\s+/g, " ").trim();
  return clean.length > MAX_FIELD_CHARS ? `${clean.slice(0, MAX_FIELD_CHARS)}…` : clean;
}

export interface AuditContext {
  workspace: string;
  version: string;
}

export class AuditLog {
  readonly session = randomUUID();
  private failed = false;

  // path null: auditoria desligada (sem política que a exija).
  constructor(
    readonly path: string | null,
    private readonly context: AuditContext,
    private readonly onFailure: (error: unknown) => void = () => {}
  ) {}

  get enabled(): boolean {
    return this.path !== null;
  }

  // Ligada e gravando. Com falha, a CLI deixa de enviar pedidos ao provedor.
  get healthy(): boolean {
    return !this.failed;
  }

  // Na abertura: cria a pasta e grava o primeiro evento. Uma falha aqui impede a CLI de abrir.
  start(fields: Record<string, unknown>): void {
    if (!this.path) {
      return;
    }

    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    this.append("session_start", fields);
  }

  record(event: string, fields: Record<string, unknown> = {}): void {
    if (!this.path || this.failed) {
      return;
    }

    try {
      this.append(event, fields);
    } catch (error) {
      this.failed = true;
      this.onFailure(error);
    }
  }

  private append(event: string, fields: Record<string, unknown>): void {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      event,
      session: this.session,
      user: safeUser(),
      host: hostname(),
      workspace: this.context.workspace,
      version: this.context.version,
      ...fields
    });

    appendFileSync(this.path as string, `${line}\n`, { encoding: "utf8", mode: 0o600 });
  }
}

// Argumentos de uma chamada de ferramenta para a auditoria. Ferramentas MCP têm parâmetros
// de qualquer nome (um "command" pode ser um SQL com dados pessoais): delas, só o tamanho e o
// hash, como no evento de aprovação.
export function auditCallArgs(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if (tool.startsWith("mcp__")) {
    const text = JSON.stringify(args) ?? "{}";
    return { argsChars: text.length, argsSha256: createHash("sha256").update(text).digest("hex") };
  }

  return auditToolArgs(args);
}

// Erro de uma chamada para a auditoria. O de uma ferramenta MCP vem do servidor e pode repetir
// os argumentos: dele, só o tamanho.
export function auditCallError(tool: string, error: string): Record<string, unknown> {
  return tool.startsWith("mcp__") ? { errorChars: error.length } : { error: auditText(error) };
}

// Argumentos das ferramentas sem conteúdo: caminhos ficam, textos viram tamanho.
export function auditToolArgs(args: Record<string, unknown>): Record<string, unknown> {
  const summary: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(args)) {
    if (typeof value === "object" && value !== null) {
      // Objetos e listas podem carregar qualquer conteúdo: só o tamanho.
      summary[`${key}Chars`] = JSON.stringify(value).length;
    } else if (typeof value !== "string") {
      summary[key] = value;
    } else if (key === "path" || key === "paths" || key === "command") {
      summary[key] = auditText(value);
    } else {
      summary[`${key}Chars`] = value.length;
    }
  }

  return summary;
}
