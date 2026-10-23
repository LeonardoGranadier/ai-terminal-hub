import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

// Banco em arquivo: o teste confere também que o texto apagado sai dos bytes do arquivo.
const dbFile = join(mkdtempSync(join(tmpdir(), "ai-hub-retention-")), "ai-hub.db");
process.env.AI_HUB_DB_PATH = dbFile;

const { db } = await import("../src/database/connection.js");
const { EXPIRED_TITLE, purgeOlderThan, retentionCutoff } = await import("../src/database/retention.js");
const { parsePolicy, mergePolicies } = await import("../src/config/policy.js");

const now = new Date("2026-10-23T12:00:00Z");
const old = "2026-09-01 10:00:00";
const recent = "2026-10-22 10:00:00";

function seed(): void {
  db.exec("DELETE FROM sessions; DELETE FROM agent_tasks; DELETE FROM tool_calls;");
  db.prepare("INSERT INTO sessions (id, title, provider, model, created_at, updated_at) VALUES (1, 'segredo-comercial-antigo', 'openai', 'gpt-5.5', ?, ?)").run(old, old);
  db.prepare("INSERT INTO sessions (id, title, provider, model, created_at, updated_at) VALUES (2, 'conversa nova', 'openai', 'gpt-5.5', ?, ?)").run(old, recent);
  db.prepare("INSERT INTO messages (session_id, role, content, created_at) VALUES (1, 'user', 'TEXTO-CONFIDENCIAL-ANTIGO', ?)").run(old);
  db.prepare("INSERT INTO messages (session_id, role, content, created_at) VALUES (2, 'user', 'pedido antigo da conversa nova', ?)").run(old);
  db.prepare("INSERT INTO messages (session_id, role, content, created_at) VALUES (2, 'user', 'pedido recente', ?)").run(recent);
  db.prepare("INSERT INTO usage_records (session_id, provider, model, input_tokens, output_tokens, total_tokens, created_at) VALUES (1, 'openai', 'gpt-5.5', 100, 10, 110, ?)").run(old);
  db.prepare("INSERT INTO agent_tasks (id, workspace_root, label, created_at) VALUES (1, '/p', 'tarefa antiga', ?)").run(old);
  db.prepare("INSERT INTO agent_task_files (task_id, position, path, before_content, after_hash) VALUES (1, 0, 'a.ts', 'CODIGO-ORIGINAL-ANTIGO', 'h')").run();
  db.prepare("INSERT INTO agent_tasks (id, workspace_root, label, created_at) VALUES (2, '/p', 'tarefa nova', ?)").run(recent);
  db.prepare("INSERT INTO tool_calls (workspace_root, run_id, provider, model, step, tool, args_json, ok, output_chars, duration_ms, created_at) VALUES ('/p', 'r', 'openai', 'm', 1, 'edit_file', '{}', 1, 0, 1, ?)").run(old);
}

describe("prazo de retenção do histórico local", () => {
  it("corte no formato do SQLite", () => {
    assert.equal(retentionCutoff(30, now), "2026-09-23 12:00:00");
  });

  it("apaga o conteúdo antigo e mantém o consumo", () => {
    seed();
    const report = purgeOlderThan(30, now);

    assert.deepEqual(report, { messages: 2, sessions: 1, undoTasks: 1, toolCalls: 1 });

    const sessions = db.prepare("SELECT id, title FROM sessions ORDER BY id").all() as { id: number; title: string }[];
    assert.deepEqual(sessions.map(row => row.title), [EXPIRED_TITLE, "conversa nova"]);

    const messages = db.prepare("SELECT content FROM messages").all() as { content: string }[];
    assert.deepEqual(messages.map(row => row.content), ["pedido recente"]);

    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM usage_records").get() as { n: number }).n, 1);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM agent_task_files").get() as { n: number }).n, 0);
    assert.deepEqual((db.prepare("SELECT label FROM agent_tasks").all() as { label: string }[]).map(row => row.label), ["tarefa nova"]);

    // Segunda execução: nada novo para apagar.
    assert.deepEqual(purgeOlderThan(30, now), { messages: 0, sessions: 0, undoTasks: 0, toolCalls: 0 });
  });

  it("o texto apagado não fica no arquivo do banco nem no WAL", () => {
    seed();
    purgeOlderThan(30, now);

    for (const file of [dbFile, `${dbFile}-wal`]) {
      if (existsSync(file)) {
        const bytes = readFileSync(file).toString("latin1");
        assert.ok(!bytes.includes("TEXTO-CONFIDENCIAL-ANTIGO"), file);
        assert.ok(!bytes.includes("CODIGO-ORIGINAL-ANTIGO"), file);
        assert.ok(!bytes.includes("segredo-comercial-antigo"), file);
      }
    }
  });

  it("o banco fica só para o dono (600)", { skip: process.platform === "win32" }, () => {
    for (const file of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`].filter(existsSync)) {
      assert.equal(statSync(file).mode & 0o777, 0o600, file);
    }
  });

  it("política: dias inteiros e o menor prazo vence", () => {
    assert.throws(() => parsePolicy(JSON.stringify({ retentionDays: 0 }), "p.json"), /número inteiro de dias/);
    assert.throws(() => parsePolicy(JSON.stringify({ retentionDays: 1.5 }), "p.json"), /número inteiro de dias/);
    assert.equal(mergePolicies([
      parsePolicy(JSON.stringify({ retentionDays: 90 }), "a.json"),
      parsePolicy(JSON.stringify({ retentionDays: 30 }), "b.json")
    ]).retentionDays, 30);
  });
});
