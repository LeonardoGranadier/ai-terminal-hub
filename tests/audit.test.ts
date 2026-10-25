import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { AuditLog, auditText, auditToolArgs, expandAuditPath } from "../src/core/audit.js";
import { parsePolicy, mergePolicies } from "../src/config/policy.js";

describe("auditoria", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ai-hub-audit-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("expande ~ e {user} no caminho", () => {
    // resolve(): no Windows o caminho absoluto ganha a letra do disco.
    assert.equal(expandAuditPath("~/logs/{user}.jsonl", "ana", "/home/ana"), resolve("/home/ana/logs/ana.jsonl"));
    assert.equal(expandAuditPath("~\\logs\\{user}.jsonl", "ana", "/home/ana"), resolve("/home/ana\\logs\\ana.jsonl"));
    assert.equal(expandAuditPath("/var/log/ai-hub/{user}.jsonl", "ana", "/home/ana"), resolve("/var/log/ai-hub/ana.jsonl"));
  });

  it("textos sem segredos, numa linha e com tamanho limitado", () => {
    // Montada em tempo de execução para que scanners de segredo não acusem o teste.
    const key = "sk-" + "proj-" + "a1B2c3D4e5F6g7H8i9J0k1L2";
    const text = auditText(`falhou com ${key}\nlinha 2 ${"x".repeat(900)}`);

    assert.ok(!text.includes("a1B2c3D4"));
    assert.ok(!text.includes("\n"));
    assert.ok(text.length <= 501);
  });

  it("argumentos das ferramentas viram caminhos e tamanhos, nunca conteúdo", () => {
    assert.deepEqual(
      auditToolArgs({ path: "src/a.ts", old_text: "segredo", new_text: "novo", content: "código", query: "senha", start_line: 3 }),
      { path: "src/a.ts", old_textChars: 7, new_textChars: 4, contentChars: 6, queryChars: 5, start_line: 3 }
    );
  });

  it("grava JSONL com quem, onde e quando", () => {
    const path = join(dir, "sub", "audit.jsonl");
    const audit = new AuditLog(path, { workspace: "/proj", version: "9.9.9" });

    audit.start({ policy: ["/etc/ai-hub/policy.json"] });
    audit.record("tool", { tool: "read_file" });

    const lines = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
    assert.deepEqual(lines.map(line => line.event), ["session_start", "tool"]);
    assert.equal(lines[0].session, lines[1].session);
    assert.equal(lines[1].workspace, "/proj");
    assert.equal(lines[1].version, "9.9.9");
    assert.ok(typeof lines[1].user === "string" && typeof lines[1].host === "string" && typeof lines[1].ts === "string");
  });

  it("falha na gravação: a abertura recusa e, depois, a sessão fica marcada como indisponível", () => {
    // Um arquivo no lugar da pasta impede criar o registro.
    writeFileSync(join(dir, "arquivo"), "");
    assert.throws(() => new AuditLog(join(dir, "arquivo", "audit.jsonl"), { workspace: "/p", version: "1" }).start({}));

    const failures: unknown[] = [];
    const audit = new AuditLog(join(dir, "arquivo", "audit.jsonl"), { workspace: "/p", version: "1" }, error => failures.push(error));
    audit.record("tool", {});
    audit.record("tool", {});

    assert.equal(audit.healthy, false);
    assert.equal(failures.length, 1);
  });

  it("desligada sem política: não grava nada", () => {
    const audit = new AuditLog(null, { workspace: "/p", version: "1" });
    audit.start({});
    audit.record("tool", {});
    assert.equal(audit.enabled, false);
    assert.equal(audit.healthy, true);
  });

  it("política: auditLog validado e sem conflito entre arquivos", () => {
    assert.throws(() => parsePolicy(JSON.stringify({ auditLog: "" }), "p.json"), /caminho do arquivo de auditoria/);
    assert.equal(
      mergePolicies([parsePolicy("{}", "a.json"), parsePolicy(JSON.stringify({ auditLog: "/var/log/a.jsonl" }), "b.json")]).auditLog,
      "/var/log/a.jsonl"
    );
    assert.throws(() => mergePolicies([
      parsePolicy(JSON.stringify({ auditLog: "/var/log/a.jsonl" }), "a.json"),
      parsePolicy(JSON.stringify({ auditLog: "/tmp/b.jsonl" }), "b.json")
    ]), /em conflito/);
  });
});

describe("auditoria de ferramentas MCP", () => {
  it("só tamanho e hash dos argumentos, mesmo com parâmetros chamados command ou path", async () => {
    const { auditCallArgs } = await import("../src/core/audit.js");
    const args = { command: "SELECT nome, cpf FROM clientes WHERE cpf = '123.456.789-00'", path: "/rh/salarios.xlsx", valor: 15230.75 };
    const audited = auditCallArgs("mcp__db__query", args);

    assert.deepEqual(Object.keys(audited), ["argsChars", "argsSha256"]);
    assert.ok(!JSON.stringify(audited).includes("cpf") && !JSON.stringify(audited).includes("15230"));
    assert.match(String(audited.argsSha256), /^[0-9a-f]{64}$/);

    // Ferramentas internas continuam como antes: caminhos ficam, textos viram tamanho.
    assert.deepEqual(auditCallArgs("read_file", { path: "src/a.ts" }), { path: "src/a.ts" });
  });
});

describe("auditoria do erro de ferramentas MCP", () => {
  it("só o tamanho: a mensagem do servidor pode repetir os argumentos", async () => {
    const { auditCallError } = await import("../src/core/audit.js");
    assert.deepEqual(auditCallError("mcp__db__query", "erro no SELECT cpf = '123.456.789-00'"), { errorChars: 37 });
    assert.deepEqual(auditCallError("read_file", "arquivo não encontrado"), { error: "arquivo não encontrado" });
  });
});
