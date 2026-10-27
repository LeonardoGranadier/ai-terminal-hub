import { DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { appHome, legacyDbPath, PRIVATE_DIR } from "../config/paths.js";
import { migrateLegacyDatabase } from "./legacy-migration.js";

// AI_HUB_DB_PATH permite outro arquivo (ou ":memory:" nos testes).
export const dbPath = process.env.AI_HUB_DB_PATH || join(appHome(), "ai-hub.db");

// Banco trazido da pasta de instalação nesta execução (versões antigas guardavam lá).
export const migratedFrom = !process.env.AI_HUB_DB_PATH && migrateLegacyDatabase(dbPath)
  ? legacyDbPath
  : null;

if (dbPath !== ":memory:") {
  mkdirSync(dirname(dbPath), { recursive: true, mode: PRIVATE_DIR });
}

export const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  -- Conteúdo apagado (/delete, prazo de retenção) é sobrescrito com zeros no arquivo.
  PRAGMA secure_delete = ON;

  CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(session_id)
      REFERENCES sessions(id)
      ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS usage_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER,
    output_tokens INTEGER,
    total_tokens INTEGER,
    cached_input_tokens INTEGER,
    cache_write_tokens INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (session_id)
      REFERENCES sessions(id)
      ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_usage_session
    ON usage_records(session_id);

  CREATE INDEX IF NOT EXISTS idx_messages_session
    ON messages(session_id, id);

  -- Registro do /undo: estado original dos arquivos alterados por tarefa do agente
  CREATE TABLE IF NOT EXISTS agent_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_root TEXT NOT NULL,
    label TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS agent_task_files (
    task_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    path TEXT NOT NULL,
    before_content TEXT,
    after_hash TEXT NOT NULL,
    PRIMARY KEY (task_id, path),
    FOREIGN KEY (task_id)
      REFERENCES agent_tasks(id)
      ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_agent_tasks_workspace
    ON agent_tasks(workspace_root, id);

  -- Auditoria das chamadas de ferramentas do agente (/log)
  CREATE TABLE IF NOT EXISTS tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_root TEXT NOT NULL,
    run_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    step INTEGER NOT NULL,
    tool TEXT NOT NULL,
    args_json TEXT NOT NULL,
    ok INTEGER NOT NULL,
    error TEXT,
    output_chars INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_tool_calls_workspace
    ON tool_calls(workspace_root, id);

  -- Gasto por chamada ao modelo, para os limites de custo da política. Só números, sem
  -- ligação com as conversas: /delete e o prazo de retenção não o apagam.
  CREATE TABLE IF NOT EXISTS spend_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cost_usd REAL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_spend_ledger_created
    ON spend_ledger(created_at);
`);

// Conversas e cópias do /undo: só o dono lê, mesmo numa pasta compartilhada (ex.: o volume do
// container, aberto a qualquer uid). O WAL e o índice de memória compartilhada também.
if (dbPath !== ":memory:") {
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (existsSync(file)) {
        chmodSync(file, 0o600);
      }
    } catch {
      // Sem efeito no Windows; arquivo de outro dono não impede a abertura.
    }
  }
}

// Migração: bancos criados antes das colunas de cache.
const usageColumns = new Set(
  (db.prepare("PRAGMA table_info(usage_records)").all() as unknown as { name: string }[])
    .map(column => column.name)
);

for (const column of ["cached_input_tokens", "cache_write_tokens"]) {
  if (!usageColumns.has(column)) {
    db.exec(`ALTER TABLE usage_records ADD COLUMN ${column} INTEGER`);
  }
}

// Depois de apagar conteúdo (/delete, /clear, prazo de retenção) ou de cifrar o que estava
// aberto. O secure_delete zera os registros apagados, mas não as sobras que ficam dentro de uma
// página quando o SQLite a reorganiza: numa cópia de um banco real, 27 de 86 valores apagados
// pela retenção continuavam no arquivo. O VACUUM reconstrói o arquivo só com o conteúdo atual,
// e o checkpoint tira as cópias do WAL.
export function wipeFreedContent(): void {
  db.exec("VACUUM");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
}
