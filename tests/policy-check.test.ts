import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { NO_POLICY, parsePolicy } from "../src/config/policy.js";
import { describePolicy, runPolicyCheck } from "../src/cli/policy-check.js";

describe("ai-hub policy-check", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ai-hub-policy-check-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    mock.restoreAll();
  });

  it("resume o que a política libera, inclusive os servidores MCP", () => {
    const policy = parsePolicy(JSON.stringify({
      providers: ["openai"],
      models: { openai: ["gpt-5.5"] },
      baseUrls: { openai: "https://gateway.empresa.com/v1" },
      runCommand: false,
      auditLog: "/var/log/ai-hub/{user}.jsonl",
      retentionDays: 30,
      costLimits: { dailyUsd: 5 },
      mcp: {
        servers: {
          gh: { command: "github-mcp-server", args: ["stdio"], env: ["GITHUB_TOKEN"], tools: ["get_issue"], autoApprove: ["get_issue"] },
          docs: { url: "https://mcp.empresa.com", headersFromEnv: { Authorization: "DOCS_TOKEN" } }
        }
      }
    }), "politica.json");

    const text = describePolicy(policy);
    assert.match(text, /^Política válida: politica\.json/);
    assert.match(text, /Provedores: +openai/);
    assert.match(text, /modelos openai: gpt-5\.5/);
    assert.match(text, /endereço openai: https:\/\/gateway\.empresa\.com\/v1/);
    assert.match(text, /Comandos: +desligados/);
    assert.match(text, /Isolamento: +quando disponível, sem internet/);
    assert.match(text, /Histórico: +criptografado, com a chave no cofre do sistema/);
    assert.match(text, /Retenção: +30 dia\(s\)/);
    assert.match(text, /Limites de custo: dailyUsd US\$ 5/);
    assert.match(text, /gh: local, github-mcp-server stdio\n {4}isolado: com internet\n {4}ferramentas: get_issue\n {4}sem pergunta: get_issue\n {4}variáveis: GITHUB_TOKEN/);
    assert.match(text, /docs: remoto, https:\/\/mcp\.empresa\.com\n {4}ferramentas: todas as do servidor/);
    assert.match(text, /variáveis: DOCS_TOKEN \(cabeçalho Authorization\)/);

    assert.match(describePolicy(NO_POLICY), /Nenhuma política nesta máquina/);
  });

  it("código de saída: 0 válida, 1 inválida ou ausente, com a mensagem do erro", () => {
    const logs: string[] = [];
    mock.method(console, "log", (text: string) => logs.push(text));
    mock.method(console, "error", (text: string) => logs.push(text));

    const valid = join(dir, "ok.json");
    writeFileSync(valid, JSON.stringify({ runCommand: false }));
    assert.equal(runPolicyCheck([valid]), 0);

    const invalid = join(dir, "ruim.json");
    writeFileSync(invalid, JSON.stringify({ runComand: false }));
    assert.equal(runPolicyCheck([invalid]), 1);
    assert.match(logs.join("\n"), /chave desconhecida "runComand"[\s\S]*a CLI não abre/);

    assert.equal(runPolicyCheck([join(dir, "nao-existe.json")]), 1);
    assert.equal(runPolicyCheck(["a", "b"]), 1);
    assert.equal(runPolicyCheck(["--help"]), 0);
  });
});
