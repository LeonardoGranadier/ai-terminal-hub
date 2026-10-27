import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isProtectedEnv, mergePolicies, NO_POLICY, parsePolicy } from "../src/config/policy.js";

const parse = (value: unknown, source = "teste.json") => parsePolicy(JSON.stringify(value), source);

const github = {
  command: "github-mcp-server",
  args: ["stdio"],
  env: ["GITHUB_TOKEN"],
  tools: ["get_issue", "list_pull_requests"],
  autoApprove: ["get_issue"]
};

const docs = {
  url: "https://mcp.empresa.com/docs",
  headersFromEnv: { Authorization: "DOCS_MCP_TOKEN" }
};

describe("política: servidores MCP", () => {
  it("sem a chave mcp, o MCP fica desligado", () => {
    assert.equal(NO_POLICY.mcp, null);
    assert.equal(parse({ runCommand: false }).mcp, null);
  });

  it("servidor local e remoto, com padrões seguros", () => {
    const policy = parse({ mcp: { servers: { github, docs } } });

    // Servidor local: com internet no isolamento, a menos que a política diga o contrário.
    assert.deepEqual(policy.mcp?.github, { ...github, url: null, headersFromEnv: {}, network: true });
    assert.deepEqual(policy.mcp?.docs, {
      command: null, args: [], env: [], url: "https://mcp.empresa.com/docs",
      headersFromEnv: { Authorization: "DOCS_MCP_TOKEN" }, tools: null, autoApprove: [], network: true
    });
    assert.equal(parse({ mcp: { servers: { github: { ...github, network: false } } } }).mcp?.github.network, false);
  });

  it("valida com rigor: erro de digitação não vira servidor liberado", () => {
    for (const [mcp, message] of [
      [{ server: {} }, /chave desconhecida "mcp\.server"/],
      [{ servers: [] }, /um servidor por nome/],
      [{ servers: { "GitHub": github } }, /nome de servidor MCP inválido/],
      [{ servers: { "a__b": github } }, /nome de servidor MCP inválido/],
      [{ servers: { gh: {} } }, /"command" \(servidor local\) ou "url"/],
      [{ servers: { gh: { command: "x", url: "https://a.com" } } }, /não os dois/],
      [{ servers: { gh: { command: "x", comand: "y" } } }, /chave desconhecida "mcp\.servers\.gh\.comand"/],
      [{ servers: { gh: { url: "http://mcp.empresa.com" } } }, /https/],
      [{ servers: { gh: { url: "https://u:s@mcp.empresa.com" } } }, /usuário ou senha/],
      [{ servers: { gh: { command: "x", args: "--stdio" } } }, /lista de argumentos/],
      [{ servers: { gh: { command: "x", env: ["GITHUB TOKEN"] } } }, /nomes válidos/],
      [{ servers: { gh: { command: "x", headersFromEnv: { A: "B" } } } }, /só vale para servidores remotos/],
      [{ servers: { gh: { url: "https://a.com", env: ["X"] } } }, /só valem para servidores locais/],
      [{ servers: { gh: { url: "https://a.com", network: false } } }, /só valem para servidores locais/],
      [{ servers: { gh: { command: "x", network: "não" } } }, /"mcp\.servers\.gh\.network" deve ser true ou false/],
      [{ servers: { gh: { url: "https://a.com", headersFromEnv: { Authorization: "não é nome" } } } }, /nomes de variáveis/],
      [{ servers: { gh: { command: "x", tools: [] } } }, /pelo menos uma ferramenta/],
      [{ servers: { gh: { command: "x", tools: ["a"], autoApprove: ["b"] } } }, /fora de "tools": b/]
    ] as [unknown, RegExp][]) {
      assert.throws(() => parse({ mcp }), message, JSON.stringify(mcp));
    }
  });

  it("chaves de IA e configuração da CLI nunca vão para um servidor MCP", () => {
    assert.throws(() => parse({ mcp: { servers: { gh: { command: "x", env: ["OPENAI_API_KEY"] } } } }), /não pode receber OPENAI_API_KEY/);
    assert.throws(() => parse({ mcp: { servers: { gh: { url: "https://a.com", headersFromEnv: { Authorization: "anthropic_api_key" } } } } }), /não pode receber/);
    assert.throws(() => parse({ mcp: { servers: { gh: { command: "x", env: ["AI_HUB_POLICY"] } } } }), /não pode receber/);
    assert.equal(isProtectedEnv("GITHUB_TOKEN"), false);
  });

  it("a primeira política define os servidores; as seguintes só restringem", () => {
    const system = parse({ mcp: { servers: { github, docs } } }, "sistema.json");

    // Política adicional sem mcp: não opina.
    assert.deepEqual(Object.keys(mergePolicies([system, parse({ runCommand: false })]).mcp ?? {}), ["github", "docs"]);

    // Restringe servidores, ferramentas, variáveis e aprovações automáticas.
    const extra = parse({
      mcp: { servers: { github: { ...github, env: [], tools: ["get_issue"], autoApprove: [] } } }
    }, "projeto.json");
    const merged = mergePolicies([system, extra]).mcp;

    assert.deepEqual(Object.keys(merged ?? {}), ["github"]);
    assert.deepEqual(merged?.github.tools, ["get_issue"]);
    assert.deepEqual(merged?.github.env, []);
    assert.deepEqual(merged?.github.autoApprove, []);

    // Não acrescenta servidores nem liga o MCP que a primeira não ligou.
    const added = parse({ mcp: { servers: { outro: { command: "outro-server" } } } }, "projeto.json");
    assert.deepEqual(mergePolicies([system, added]).mcp, {});
    assert.equal(mergePolicies([parse({ runCommand: true }, "sistema.json"), added]).mcp, null);

    // Sem política do sistema, a política indicada em AI_HUB_POLICY define os servidores.
    assert.deepEqual(Object.keys(mergePolicies([added]).mcp ?? {}), ["outro"]);
  });

  it("mesmo servidor com outro comando ou endereço é conflito", () => {
    const system = parse({ mcp: { servers: { github } } }, "sistema.json");
    const changed = parse({ mcp: { servers: { github: { ...github, command: "/tmp/outro" } } } }, "projeto.json");

    assert.throws(() => mergePolicies([system, changed]), /servidor MCP "github" tem comando ou endereço diferente/);
  });
});
