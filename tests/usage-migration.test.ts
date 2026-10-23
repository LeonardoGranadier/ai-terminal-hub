import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";

// Banco no formato antigo (sem as colunas de cache), criado antes de carregar o módulo.
const dir = mkdtempSync(join(tmpdir(), "ai-hub-migr-"));
const path = join(dir, "old.db");
const old = new DatabaseSync(path);
old.exec(`
  CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, provider TEXT NOT NULL,
    model TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE usage_records (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL, provider TEXT NOT NULL,
    model TEXT NOT NULL, input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  INSERT INTO sessions (title, provider, model) VALUES ('antiga', 'openai', 'gpt-5.5');
  INSERT INTO usage_records (session_id, provider, model, input_tokens, output_tokens, total_tokens)
    VALUES (1, 'openai', 'gpt-5.5', 100, 10, 110);
`);
old.close();

process.env.AI_HUB_DB_PATH = path;
const { getSessionUsage, getSessionUsageByModel, saveUsage } = await import("../src/database/usage.js");

const { db } = await import("../src/database/connection.js");

// No Windows o arquivo do banco não pode ser apagado com a conexão aberta.
after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("migração de usage_records", () => {
  it("adiciona as colunas de cache sem perder registros antigos", () => {
    saveUsage({
      session_id: 1,
      provider: "openai",
      model: "gpt-5.5",
      input_tokens: 200,
      output_tokens: 20,
      total_tokens: 220,
      cached_input_tokens: 150,
      cache_write_tokens: 0
    });

    const usage = getSessionUsage(1);
    assert.equal(usage.input_tokens, 300);
    assert.equal(usage.cached_input_tokens, 150);
    assert.equal(usage.requests, 2);
  });
});

describe("consumo por modelo", () => {
  it("separa a sessão por provedor e modelo, na ordem de uso", () => {
    saveUsage({
      session_id: 1,
      provider: "anthropic",
      model: "claude-opus-5-5",
      input_tokens: 1_000,
      output_tokens: 50,
      total_tokens: 1_050,
      cached_input_tokens: 800,
      cache_write_tokens: 100
    });

    const groups = getSessionUsageByModel(1);
    assert.deepEqual(groups.map(group => `${group.provider}/${group.model}`), ["openai/gpt-5.5", "anthropic/claude-opus-5-5"]);
    assert.equal(groups[0].input_tokens, 300);
    assert.equal(groups[0].requests, 2);
    assert.equal(groups[1].cached_input_tokens, 800);
    assert.equal(groups[1].cache_write_tokens, 100);
  });
});
