import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  isModelAllowed,
  loadPolicy,
  mergePolicies,
  NO_POLICY,
  parsePolicy,
  setPolicy,
  systemPolicyPath
} from "../src/config/policy.js";
import { createProvider, PolicyError } from "../src/providers/index.js";

const parse = (value: unknown) => parsePolicy(JSON.stringify(value), "teste.json");

describe("política da empresa", () => {
  it("valida com rigor: erro de digitação não vira política vazia", () => {
    for (const [value, message] of [
      [{ provider: ["openai"] }, /chave desconhecida "provider"/],
      [{ providers: ["chatgpt"] }, /provedor desconhecido "chatgpt"/],
      [{ providers: [] }, /pelo menos um provedor/],
      [{ models: { openai: [] } }, /lista de nomes de modelos/],
      [{ baseUrls: { openai: "http://gateway.empresa.com/v1" } }, /https/],
      [{ baseUrls: { openai: "https://user:senha@gateway.empresa.com" } }, /usuário ou senha/],
      [{ baseUrls: { openai: "gateway" } }, /URL válida/],
      [{ runCommand: "false" }, /true ou false/],
      [{ personalInstructions: "nao" }, /true ou false/],
      [{ version: 2 }, /versão não suportada/],
      [["openai"], /objeto JSON/]
    ] as [unknown, RegExp][]) {
      assert.throws(() => parse(value), message, JSON.stringify(value));
    }

    assert.throws(() => parsePolicy("{ quebrado", "x.json"), /JSON inválido/);
  });

  it("aceita gateway https e proxy local em http", () => {
    const policy = parse({
      version: 1,
      providers: ["openai", "anthropic"],
      models: { openai: ["gpt-5.5"] },
      baseUrls: { openai: "https://llm.empresa.com/v1/", anthropic: "http://localhost:4000" },
      runCommand: false
    });

    assert.deepEqual(policy.providers, ["openai", "anthropic"]);
    assert.equal(policy.baseUrls.openai, "https://llm.empresa.com/v1");
    assert.equal(policy.runCommand, false);
  });

  it("combina políticas sempre pelo lado mais restrito", () => {
    const merged = mergePolicies([
      parse({ providers: ["openai", "anthropic"], models: { openai: ["gpt-5.5", "gpt-5.5-mini"] } }),
      parse({ providers: ["anthropic", "openai", "deepseek"], models: { openai: ["gpt-5.5-mini"] }, runCommand: false })
    ]);

    assert.deepEqual(merged.providers, ["openai", "anthropic"]);
    assert.deepEqual(merged.models.openai, ["gpt-5.5-mini"]);
    assert.equal(merged.runCommand, false);
    assert.equal(isModelAllowed("openai", "gpt-5.5", merged), false);
    assert.equal(isModelAllowed("deepseek", "deepseek-flash", merged), false);

    assert.throws(() => mergePolicies([
      parse({ baseUrls: { openai: "https://a.empresa.com" } }),
      parse({ baseUrls: { openai: "https://b.empresa.com" } })
    ]), /em conflito/);
  });

  it("personalização: padrão permitida, a empresa pode desligar, e o merge é pelo mais restrito", () => {
    assert.equal(NO_POLICY.personalInstructions, true);
    assert.equal(parse({ version: 1 }).personalInstructions, true);
    assert.equal(parse({ personalInstructions: false }).personalInstructions, false);

    assert.equal(mergePolicies([parse({}), parse({ personalInstructions: false })]).personalInstructions, false);
    assert.equal(mergePolicies([parse({ personalInstructions: false }), parse({})]).personalInstructions, false);
    assert.equal(mergePolicies([parse({}), parse({})]).personalInstructions, true);
  });

  it("pasta do sistema em cada plataforma", () => {
    assert.equal(systemPolicyPath("linux", {}), "/etc/ai-hub/policy.json");
    assert.equal(systemPolicyPath("darwin", {}), "/Library/Application Support/ai-hub/policy.json");
    assert.equal(systemPolicyPath("win32", { ProgramData: "D:\\Dados" }), "D:\\Dados\\ai-hub\\policy.json");
  });

  describe("arquivos", () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "ai-hub-policy-"));
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it("lê a do sistema e a adicional; sem arquivos, não há restrição", () => {
      const system = join(dir, "sistema.json");
      const extra = join(dir, "extra.json");
      writeFileSync(system, JSON.stringify({ providers: ["openai", "anthropic"] }));
      writeFileSync(extra, JSON.stringify({ providers: ["anthropic"] }));

      assert.deepEqual(loadPolicy(system, extra).providers, ["anthropic"]);
      assert.deepEqual(loadPolicy(join(dir, "nao-existe.json"), undefined), NO_POLICY);
      assert.throws(() => loadPolicy(system, join(dir, "sumiu.json")), /não existe/);
    });
  });
});

describe("provedores sob a política", () => {
  afterEach(() => {
    setPolicy(NO_POLICY);
  });

  it("recusa provedor e modelo fora da lista, inclusive trocando depois", async () => {
    setPolicy(parse({ providers: ["deepseek"], models: { deepseek: ["deepseek-pro"] } }));

    assert.throws(() => createProvider("openai"), PolicyError);

    const provider = createProvider("deepseek");
    assert.equal(provider.model, "deepseek-pro", "o padrão do .env fora da lista vira o primeiro permitido");

    assert.throws(() => { provider.model = "deepseek-flash"; }, /não é permitido/);
    assert.equal(provider.model, "deepseek-pro");

    // A política muda depois de criado: a chamada à API confere de novo antes de sair.
    setPolicy(parse({ providers: ["deepseek"], models: { deepseek: ["deepseek-flash"] } }));
    const old = createProvider("deepseek");
    setPolicy(parse({ providers: ["deepseek"], models: { deepseek: ["deepseek-pro"] } }));
    await assert.rejects(Promise.resolve().then(() => old.chat([{ role: "user", content: "oi" }])), /não é permitido/);
  });
});
