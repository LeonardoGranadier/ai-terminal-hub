import { db } from "./connection.js";
import { open, openNullable, seal, UNREADABLE } from "./history-crypto.js";
import { redact } from "../providers/errors.js";

export interface ToolCallRecord {
  workspaceRoot: string;
  runId: string;
  provider: string;
  model: string;
  step: number;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  error?: string;
  outputChars: number;
  durationMs: number;
}

export interface StoredToolCall extends Omit<ToolCallRecord, "args"> {
  id: number;
  args: Record<string, unknown>;
  createdAt: Date;
}

interface ToolCallRow {
  id: number;
  workspace_root: string;
  run_id: string;
  provider: string;
  model: string;
  step: number;
  tool: string;
  args_json: string;
  ok: number;
  error: string | null;
  output_chars: number;
  duration_ms: number;
  created_at: string;
}

const MAX_ARG_CHARS = 2_000;
const KEEP_PER_WORKSPACE = 500;

// Argumentos longos (ex.: conteúdo de create_file) são cortados; chaves são mascaradas.
export function sanitizeArgs(args: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(args)) {
    if (typeof value === "string") {
      const clean = redact(value);
      sanitized[key] = clean.length > MAX_ARG_CHARS
        ? `${clean.slice(0, MAX_ARG_CHARS)}… [+${clean.length - MAX_ARG_CHARS} caracteres]`
        : clean;
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

export function saveToolCall(record: ToolCallRecord): void {
  db.prepare(`
    INSERT INTO tool_calls (
      workspace_root, run_id, provider, model, step, tool,
      args_json, ok, error, output_chars, duration_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    record.workspaceRoot,
    record.runId,
    record.provider,
    record.model,
    record.step,
    record.tool,
    seal("tool_calls.args_json", JSON.stringify(sanitizeArgs(record.args))),
    record.ok ? 1 : 0,
    record.error ? seal("tool_calls.error", redact(record.error)) : null,
    record.outputChars,
    record.durationMs
  );
}

export function pruneToolCalls(workspaceRoot: string, keep = KEEP_PER_WORKSPACE): void {
  db.prepare(`
    DELETE FROM tool_calls
    WHERE workspace_root = ?
      AND id NOT IN (
        SELECT id FROM tool_calls
        WHERE workspace_root = ?
        ORDER BY id DESC
        LIMIT ?
      )
  `).run(workspaceRoot, workspaceRoot, keep);
}

// Mais recentes por último, para leitura natural no terminal.
export function listToolCalls(workspaceRoot: string, limit = 15): StoredToolCall[] {
  const rows = db.prepare(`
    SELECT * FROM (
      SELECT * FROM tool_calls
      WHERE workspace_root = ?
      ORDER BY id DESC
      LIMIT ?
    ) ORDER BY id
  `).all(workspaceRoot, limit) as unknown as ToolCallRow[];

  return rows.map(fromRow);
}

export function getToolCall(workspaceRoot: string, id: number): StoredToolCall | null {
  const row = db.prepare(`
    SELECT * FROM tool_calls WHERE workspace_root = ? AND id = ?
  `).get(workspaceRoot, id) as unknown as ToolCallRow | undefined;

  return row ? fromRow(row) : null;
}

function fromRow(row: ToolCallRow): StoredToolCall {
  const argsJson = open("tool_calls.args_json", row.args_json);

  return {
    id: row.id,
    workspaceRoot: row.workspace_root,
    runId: row.run_id,
    provider: row.provider,
    model: row.model,
    step: row.step,
    tool: row.tool,
    args: argsJson === UNREADABLE ? { aviso: UNREADABLE } : JSON.parse(argsJson) as Record<string, unknown>,
    ok: row.ok === 1,
    error: openNullable("tool_calls.error", row.error) ?? undefined,
    outputChars: row.output_chars,
    durationMs: row.duration_ms,
    // SQLite grava CURRENT_TIMESTAMP em UTC sem fuso.
    createdAt: new Date(`${row.created_at.replace(" ", "T")}Z`)
  };
}
