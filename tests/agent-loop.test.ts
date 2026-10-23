import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { AgentContext } from "../src/agents/agent-context.js";
import { runAgentLoop } from "../src/agents/agent-loop.js";
import { CodingAgent } from "../src/agents/coding-agent.js";
import {
  createDefaultTools,
  numberLines,
  readWithLimit,
  validateArgs
} from "../src/agents/tool-registry.js";
import type {
  AgentRequest,
  AgentTurn,
  AIProvider,
  ToolCallingProvider
} from "../src/providers/types.js";
import { buildCommandEnv } from "../src/tools/run-command.js";
import { ProjectContext } from "../src/workspace/project-context.js";

class FakeProvider implements AIProvider, ToolCallingProvider {
  name = "Fake";
  model = "fake-1";
  readonly requests: AgentRequest[] = [];

  constructor(private readonly turns: AgentTurn[]) {}

  async chat(): Promise<string> {
    return "";
  }

  async chatWithTools(request: AgentRequest): Promise<AgentTurn> {
    this.requests.push(structuredClone(request));
    const turn = this.turns.shift();
    assert.ok(turn, "provider chamado mais vezes que o esperado");
    return turn;
  }
}

let root: string;
let outside: string;
let workspace: ProjectContext;

before(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-ws-"));
  outside = mkdtempSync(join(tmpdir(), "ai-hub-out-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "login.ts"), "export const color = 'red';\n// segunda linha\n");
  writeFileSync(join(root, ".env"), "SECRET=1\n");
  writeFileSync(join(outside, "secret.ts"), "export const leak = 1;\n");
  symlinkSync(join(outside, "secret.ts"), join(root, "src", "link.ts"));
  workspace = new ProjectContext(root);
});

after(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("agent loop", () => {
  it("limite de custo: para antes da próxima chamada e informa o consumo de cada uma", async () => {
    const provider = new FakeProvider([
      {
        text: "",
        toolCalls: [{ id: "c1", name: "search_code", args: { query: "color" } }],
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 }
      }
    ]);
    const context = new AgentContext(workspace, 5);
    context.add({ role: "user", content: "onde está a cor?" });
    const usages: number[] = [];
    let checks = 0;

    const result = await runAgentLoop({
      provider,
      system: "sys",
      context,
      registry: createDefaultTools(workspace),
      onEvent: event => {
        if (event.type === "usage") {
          usages.push(event.usage.inputTokens ?? 0);
        }
      },
      // Libera a primeira chamada e recusa a segunda.
      canCallModel: () => ++checks === 1
    });

    assert.equal(result.stopReason, "cost_limit");
    assert.equal(provider.requests.length, 1);
    assert.equal(result.toolCalls, 1);
    assert.deepEqual(usages, [10]);
  });

  it("executa a tool pedida e devolve o resultado ao modelo", async () => {
    const provider = new FakeProvider([
      {
        text: "",
        toolCalls: [{ id: "c1", name: "search_code", args: { query: "color" } }],
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 }
      },
      {
        text: "A cor está em src/login.ts:1.",
        toolCalls: [],
        usage: { inputTokens: 20, outputTokens: 7, totalTokens: 27 }
      }
    ]);
    const context = new AgentContext(workspace, 5);
    context.add({ role: "user", content: "onde está a cor?" });

    const result = await runAgentLoop({
      provider,
      system: "sys",
      context,
      registry: createDefaultTools(workspace)
    });

    assert.equal(result.stopReason, "done");
    assert.equal(result.answer, "A cor está em src/login.ts:1.");
    assert.equal(result.toolCalls, 1);
    assert.deepEqual(result.usage, {
      inputTokens: 30,
      outputTokens: 12,
      totalTokens: 42,
      cachedInputTokens: 0,
      cacheWriteTokens: 0
    });

    const toolMessage = provider.requests[1].messages.at(-1);
    assert.equal(toolMessage?.role, "tool");
    assert.ok(toolMessage?.role === "tool" && toolMessage.results[0].content.includes("src/login.ts:1"));
  });

  it("devolve erro da tool ao modelo sem derrubar o loop", async () => {
    const provider = new FakeProvider([
      { text: "", toolCalls: [{ id: "c1", name: "read_file", args: { path: ".env" } }], usage: null },
      { text: "Não consegui ler.", toolCalls: [], usage: null }
    ]);
    const context = new AgentContext(workspace, 5);
    context.add({ role: "user", content: "leia o .env" });

    const result = await runAgentLoop({
      provider,
      system: "sys",
      context,
      registry: createDefaultTools(workspace)
    });

    const toolMessage = provider.requests[1].messages.at(-1);
    assert.ok(toolMessage?.role === "tool" && toolMessage.results[0].isError);
    assert.ok(toolMessage?.role === "tool" && !toolMessage.results[0].content.includes("SECRET"));
    assert.equal(result.stopReason, "done");
  });

  it("para ao atingir o limite de etapas", async () => {
    const looping = (): AgentTurn => ({
      text: "",
      toolCalls: [{ id: "x", name: "list_files", args: {} }],
      usage: null
    });
    const provider = new FakeProvider([looping(), looping()]);
    const context = new AgentContext(workspace, 2);
    context.add({ role: "user", content: "loop" });

    const result = await runAgentLoop({
      provider,
      system: "sys",
      context,
      registry: createDefaultTools(workspace)
    });

    assert.equal(result.stopReason, "limit_reached");
    assert.equal(provider.requests.length, 2);
  });

  it("continua após o limite quando o usuário permite", async () => {
    const looping = (): AgentTurn => ({
      text: "",
      toolCalls: [{ id: "x", name: "list_files", args: {} }],
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }
    });
    const provider = new FakeProvider([
      looping(),
      looping(),
      looping(),
      { text: "Pronto.", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
    ]);
    const context = new AgentContext(workspace, 2);
    context.add({ role: "user", content: "tarefa longa" });
    const asked: number[] = [];

    const result = await runAgentLoop({
      provider,
      system: "sys",
      context,
      registry: createDefaultTools(workspace),
      onLimitReached: async steps => {
        asked.push(steps);
        return 2;
      }
    });

    assert.equal(result.stopReason, "done");
    assert.equal(result.answer, "Pronto.");
    assert.equal(result.steps, 4);
    assert.equal(result.usage.inputTokens, 4, "consumo somado nas etapas extras");
    assert.deepEqual(asked, [2]);
  });

  it("para no limite quando o usuário recusa continuar", async () => {
    const provider = new FakeProvider([
      { text: "", toolCalls: [{ id: "x", name: "list_files", args: {} }], usage: null }
    ]);
    const context = new AgentContext(workspace, 1);
    context.add({ role: "user", content: "tarefa" });

    const result = await runAgentLoop({
      provider,
      system: "sys",
      context,
      registry: createDefaultTools(workspace),
      onLimitReached: async () => 0
    });

    assert.equal(result.stopReason, "limit_reached");
    assert.equal(result.steps, 1);
  });

  it("compacta resultados antigos antes de chamar o provedor", async () => {
    const read = (id: string): AgentTurn => ({
      text: "",
      toolCalls: [{ id, name: "read_file", args: { path: "src/login.ts" } }],
      usage: null
    });
    const provider = new FakeProvider([
      read("r1"),
      read("r2"),
      read("r3"),
      read("r4"),
      { text: "fim", toolCalls: [], usage: null }
    ]);
    // Orçamento mínimo: tudo que pode ser compactado é compactado.
    const context = new AgentContext(workspace, 10, 1);
    context.add({ role: "user", content: "leia" });
    const events: string[] = [];

    // read_file de src/login.ts é pequeno; troca por um arquivo grande.
    writeFileSync(join(root, "src", "login.ts"), "export const color = 'red';\n// segunda linha\n" + "// x\n".repeat(200));

    await runAgentLoop({
      provider,
      system: "sys",
      context,
      registry: createDefaultTools(workspace),
      onEvent: event => events.push(event.type)
    });

    writeFileSync(join(root, "src", "login.ts"), "export const color = 'red';\n// segunda linha\n");

    assert.ok(events.includes("compacted"));
    const last = provider.requests.at(-1)!.messages;
    const toolContents = last.flatMap(message => (message.role === "tool" ? message.results.map(result => result.content) : []));
    assert.match(toolContents[0], /Resultado antigo de read_file \(path: src\/login\.ts\)/);
    assert.ok(!toolContents.at(-1)!.startsWith("[Resultado antigo"), "o resultado mais recente fica inteiro");
  });
});

describe("prefixo do cache", () => {
  it("instruções, ferramentas e chave são idênticas entre tarefas", async () => {
    const provider = new FakeProvider([
      { text: "um", toolCalls: [], usage: null },
      { text: "dois", toolCalls: [], usage: null }
    ]);

    await new CodingAgent(provider, workspace).run("primeira");
    await new CodingAgent(provider, workspace, [
      { role: "user", content: "primeira" },
      { role: "assistant", content: "um" }
    ]).run("segunda");

    const [first, second] = provider.requests;
    assert.equal(second.system, first.system);
    assert.deepEqual(second.tools, first.tools);
    assert.equal(second.cacheKey, first.cacheKey);
    assert.deepEqual(second.messages[0], first.messages[0]);
  });
});

describe("tool registry", () => {
  const registry = () => createDefaultTools(workspace);

  it("rejeita tool desconhecida e argumentos inválidos", async () => {
    await assert.rejects(registry().execute("rm_rf", {}), /desconhecida/);
    await assert.rejects(registry().execute("read_file", {}), /obrigatório/);
    await assert.rejects(registry().execute("read_file", { path: 1 }), /string/);
    await assert.rejects(registry().execute("read_file", { path: "a", extra: 1 }), /desconhecido/);
  });

  it("bloqueia traversal, symlink de escape e .env", async () => {
    await assert.rejects(registry().execute("read_file", { path: "../x.ts" }), /fora do workspace/);
    await assert.rejects(registry().execute("read_file", { path: "src/link.ts" }), /fora do workspace/);
    await assert.rejects(registry().execute("read_file", { path: ".env" }));
  });

  it("lê trechos com numeração de linhas", async () => {
    const output = await registry().execute("read_file", { path: "src/login.ts", start_line: 2, end_line: 2 });
    assert.equal(output, "    2  // segunda linha");
  });

  it("valida inteiros", () => {
    const schema = { type: "object" as const, properties: { n: { type: "integer" as const } } };
    assert.throws(() => validateArgs(schema, { n: 1.5 }));
    assert.doesNotThrow(() => validateArgs(schema, { n: 3 }));
  });

  it("readWithLimit corta arquivos longos e indica como continuar", () => {
    const content = Array.from({ length: 1000 }, (_, index) => `linha ${index + 1}`).join("\n");
    const output = readWithLimit(content);

    assert.equal(output.split("\n").length, 401);
    assert.match(output, /mostrando linhas 1-400 de 1000/);
    assert.match(readWithLimit(content, 900), /^  900  linha 900/);
    assert.equal(readWithLimit(content, 10, 12).split("\n").length, 3);
    assert.ok(!readWithLimit("a\nb").includes("mostrando"));
  });

  it("numberLines respeita os limites do arquivo", () => {
    assert.equal(numberLines("a\nb", 5), "(arquivo tem 2 linhas)");
  });
});

describe("run-command env", () => {
  it("não repassa chaves de API", () => {
    const env = buildCommandEnv({ PATH: "/bin", OPENAI_API_KEY: "sk-x", ANTHROPIC_API_KEY: "a" });
    assert.equal(env.PATH, "/bin");
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
  });
});
