import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

// Banco em arquivo: o teste confere que o conteúdo não aparece nos bytes do arquivo.
const dbFile = join(mkdtempSync(join(tmpdir(), "ai-hub-cripto-")), "ai-hub.db");
process.env.AI_HUB_DB_PATH = dbFile;

const { db } = await import("../src/database/connection.js");
const crypto = await import("../src/database/history-crypto.js");
const { createSession, getMessages, getSession, saveExchange, listSessionsWithCount } = await import("../src/database/sessions.js");
const { sqliteJournalStore } = await import("../src/database/journal.js");
const { getToolCall, saveToolCall } = await import("../src/database/tool-log.js");
const { parsePolicy, mergePolicies } = await import("../src/config/policy.js");

const { encryptExistingHistory, historyKeyStatus, open, seal, setHistoryKey, UNREADABLE } = crypto;
const testKey = (key = randomBytes(32)) => ({ key, source: "env" as const, detail: "teste", keychainProblem: "", created: false });
const raw = () => readFileSync(dbFile).toString("latin1") + (existsSync(`${dbFile}-wal`) ? readFileSync(`${dbFile}-wal`).toString("latin1") : "");

afterEach(() => {
  setHistoryKey(null);
  // Cada teste parte de um banco limpo: a migração não sobrescreve mais o key_id, então o
  // estado cifrado de um teste tornaria os seguintes "chave trocada" sem querer.
  for (const table of ["messages", "sessions", "agent_task_files", "agent_tasks", "tool_calls", "usage_records", "spend_ledger", "history_meta"]) {
    try {
      db.exec(`DELETE FROM ${table}`);
    } catch {
      // Tabela que ainda não existe nesta execução.
    }
  }
});

describe("criptografia dos campos", () => {
  it("cifra e abre, com nonce novo a cada valor", () => {
    setHistoryKey(testKey());
    const a = seal("messages.content", "olá, código secreto");
    const b = seal("messages.content", "olá, código secreto");

    assert.ok(a.startsWith("enc1:") && a !== b);
    assert.ok(!a.includes("secreto"));
    assert.equal(open("messages.content", a), "olá, código secreto");
  });

  it("valor de outro campo, adulterado ou com outra chave vira o aviso de ilegível", () => {
    setHistoryKey(testKey());
    const sealed = seal("messages.content", "texto");
    const tampered = sealed.slice(0, -4) + (sealed.endsWith("AAAA") ? "BBBB" : "AAAA");

    assert.equal(open("sessions.title", sealed), UNREADABLE);
    assert.equal(open("messages.content", tampered), UNREADABLE);

    setHistoryKey(testKey());
    assert.equal(open("messages.content", sealed), UNREADABLE);
  });

  it("textos fixos da CLI e valores antigos, ainda abertos, passam como estão", () => {
    setHistoryKey(testKey());
    assert.equal(seal("sessions.title", "Nova conversa"), "Nova conversa");
    assert.equal(open("messages.content", "gravado antes da 1.6"), "gravado antes da 1.6");
  });
});

describe("histórico no banco", () => {
  it("conversas, títulos, /undo e /log ficam cifrados no arquivo e voltam abertos", () => {
    setHistoryKey(testKey());
    const session = createSession("openai", "gpt-5.5");
    saveExchange(session.id, "PEDIDO-CONFIDENCIAL-XYZ", "RESPOSTA-CONFIDENCIAL-XYZ");
    const task = sqliteJournalStore.createTask("/projeto", "TAREFA-CONFIDENCIAL-XYZ");
    sqliteJournalStore.saveFile(task, 0, { path: "a.ts", before: "CODIGO-ORIGINAL-XYZ", afterHash: "h" });
    saveToolCall({
      workspaceRoot: "/projeto", runId: "r", provider: "openai", model: "m", step: 1, tool: "read_file",
      args: { path: "ARGUMENTO-CONFIDENCIAL-XYZ" }, ok: false, error: "ERRO-CONFIDENCIAL-XYZ", outputChars: 0, durationMs: 1
    });
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");

    assert.ok(!raw().includes("CONFIDENCIAL-XYZ"), "conteúdo aberto no arquivo do banco");
    assert.ok(!raw().includes("CODIGO-ORIGINAL-XYZ"));

    assert.deepEqual(getMessages(session.id).map(message => message.content), ["PEDIDO-CONFIDENCIAL-XYZ", "RESPOSTA-CONFIDENCIAL-XYZ"]);
    assert.equal(getSession(session.id)?.title, "PEDIDO-CONFIDENCIAL-XYZ");
    assert.ok(listSessionsWithCount().some(row => row.title === "PEDIDO-CONFIDENCIAL-XYZ" && row.message_count === 2));

    const stored = sqliteJournalStore.listTasks("/projeto").find(item => item.id === task);
    assert.equal(stored?.label, "TAREFA-CONFIDENCIAL-XYZ");
    assert.equal(stored?.files[0].before, "CODIGO-ORIGINAL-XYZ");

    const id = Number((db.prepare("SELECT MAX(id) AS id FROM tool_calls").get() as { id: number }).id);
    const call = getToolCall("/projeto", id);
    assert.deepEqual(call?.args, { path: "ARGUMENTO-CONFIDENCIAL-XYZ" });
    assert.equal(call?.error, "ERRO-CONFIDENCIAL-XYZ");
  });

  it("banco de versão anterior: o conteúdo aberto é cifrado na abertura e sai do arquivo", () => {
    const key = testKey();
    setHistoryKey(key);
    encryptExistingHistory();
    db.prepare("INSERT INTO sessions (title, provider, model) VALUES ('TITULO-ANTIGO-ABC', 'openai', 'gpt-5.5')").run();
    const sessionId = Number((db.prepare("SELECT MAX(id) AS id FROM sessions").get() as { id: number }).id);
    db.prepare("INSERT INTO messages (session_id, role, content) VALUES (?, 'user', 'MENSAGEM-ANTIGA-ABC')").run(sessionId);
    db.prepare("INSERT INTO agent_tasks (workspace_root, label) VALUES ('/antigo', 'TAREFA-ANTIGA-ABC')").run();
    const taskId = Number((db.prepare("SELECT MAX(id) AS id FROM agent_tasks").get() as { id: number }).id);
    db.prepare("INSERT INTO agent_task_files (task_id, position, path, before_content, after_hash) VALUES (?, 0, 'b.ts', 'COPIA-ANTIGA-ABC', 'h')").run(taskId);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    assert.ok(raw().includes("MENSAGEM-ANTIGA-ABC"), "o banco começa com o texto aberto");

    const report = encryptExistingHistory();

    assert.ok(report.encrypted >= 4, String(report.encrypted));
    assert.equal(report.keyChanged, false);
    assert.ok(!raw().includes("-ANTIGA-ABC") && !raw().includes("TITULO-ANTIGO-ABC"), "texto aberto sobrou no arquivo");
    assert.deepEqual(getMessages(sessionId).map(message => message.content), ["MENSAGEM-ANTIGA-ABC"]);
    assert.equal(sqliteJournalStore.listTasks("/antigo")[0].files[0].before, "COPIA-ANTIGA-ABC");
    assert.equal(encryptExistingHistory().encrypted, 0, "segunda abertura: nada a cifrar");
  });

  // Num banco real (14 conversas, 108 mensagens), 8 mensagens curtas continuavam abertas no
  // arquivo depois de cifradas, mesmo com secure_delete: sobras de uma página reorganizada pelo
  // SQLite. O VACUUM do fim da migração resolve. Este banco sintético não reproduziu a sobra
  // sem o VACUUM; o teste fica como proteção da propriedade.
  it("banco grande: nenhuma sobra do texto aberto fica no arquivo", () => {
    setHistoryKey(testKey());
    encryptExistingHistory();
    db.prepare("INSERT INTO sessions (title, provider, model) VALUES ('Nova conversa', 'openai', 'gpt-5.5')").run();
    const sessionId = Number((db.prepare("SELECT MAX(id) AS id FROM sessions").get() as { id: number }).id);
    const insert = db.prepare("INSERT INTO messages (session_id, role, content) VALUES (?, 'user', ?)");

    // Tamanhos variados, como num histórico real: o valor cifrado é maior e o SQLite move registros.
    for (let index = 0; index < 300; index += 1) {
      insert.run(sessionId, `SOBRA-${String(index).padStart(3, "0")}-` + "x".repeat(20 + (index * 37) % 200));
    }

    // Páginas cheias, como num banco antigo compactado: cifrar obriga o SQLite a mover registros.
    db.exec("VACUUM");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    encryptExistingHistory();

    const left = Array.from({ length: 300 }, (_, index) => `SOBRA-${String(index).padStart(3, "0")}-`).filter(text => raw().includes(text));
    assert.deepEqual(left, [], "texto aberto sobrou no arquivo");
  });

  it("chave trocada: detecta, não mexe no banco e segue detectando (sem esconder a troca)", () => {
    const original = testKey();
    setHistoryKey(original);
    encryptExistingHistory();
    const session = createSession("openai", "gpt-5.5");
    saveExchange(session.id, "PEDIDO-DA-CHAVE-ANTIGA", "resposta");
    const task = sqliteJournalStore.createTask("/trocada", "tarefa");
    sqliteJournalStore.saveFile(task, 0, { path: "c.ts", before: null, afterHash: "h" });
    sqliteJournalStore.saveFile(task, 1, { path: "d.ts", before: "original", afterHash: "h" });

    setHistoryKey(testKey());
    assert.equal(historyKeyStatus().keyChanged, true);
    const report = encryptExistingHistory();
    assert.equal(report.keyChanged, true);
    assert.equal(report.encrypted, 0, "não deve cifrar nada sob a chave nova");
    assert.deepEqual(getMessages(session.id).map(message => message.content), [UNREADABLE, UNREADABLE]);
    // Restaurar o aviso no lugar do arquivo (ou apagar c.ts, criado na tarefa) seria pior.
    assert.deepEqual(sqliteJournalStore.listTasks("/trocada"), []);
    // Segue detectando a cada abertura (a troca não é escondida sobrescrevendo o key_id).
    assert.equal(historyKeyStatus().keyChanged, true, "a troca continua detectada");

    // Como o banco não foi mexido, a chave original volta a ler tudo: nada foi dividido.
    setHistoryKey(original);
    assert.equal(historyKeyStatus().keyChanged, false);
    assert.deepEqual(getMessages(session.id).map(message => message.content), ["PEDIDO-DA-CHAVE-ANTIGA", "resposta"]);
  });
});

describe("política historyEncryption", () => {
  const parse = (value: unknown) => parsePolicy(JSON.stringify(value), "teste.json");

  it("aceita auto e required, e required vale em qualquer política", () => {
    assert.equal(parse({}).historyEncryption, "auto");
    assert.equal(parse({ historyEncryption: "required" }).historyEncryption, "required");
    assert.throws(() => parse({ historyEncryption: "sim" }), /"historyEncryption" deve ser "auto" ou "required"/);
    assert.equal(mergePolicies([parse({}), parse({ historyEncryption: "required" })]).historyEncryption, "required");
    assert.equal(mergePolicies([parse({ historyEncryption: "required" }), parse({ historyEncryption: "auto" })]).historyEncryption, "required");
  });
});
