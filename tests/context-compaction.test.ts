import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compactHistory, historySize } from "../src/agents/context-compaction.js";
import type { AgentMessage } from "../src/providers/types.js";

function readStep(id: string, path: string, chars: number): AgentMessage[] {
  return [
    { role: "assistant", content: "", toolCalls: [{ id, name: "read_file", args: { path } }] },
    { role: "tool", results: [{ callId: id, name: "read_file", content: "x".repeat(chars), isError: false }] }
  ];
}

function history(): AgentMessage[] {
  return [
    { role: "user", content: "ajuste o login" },
    ...readStep("c1", "src/a.ts", 5_000),
    ...readStep("c2", "src/b.ts", 100),
    ...readStep("c3", "src/c.ts", 5_000),
    ...readStep("c4", "src/d.ts", 5_000)
  ];
}

const resultOf = (messages: AgentMessage[], index: number) => {
  const message = messages[index];
  assert.ok(message.role === "tool");
  return message.results[0].content;
};

describe("compactHistory", () => {
  it("não mexe no histórico dentro do orçamento", () => {
    const messages = history();
    const before = structuredClone(messages);

    assert.deepEqual(compactHistory(messages, 1_000_000), { compacted: 0, compactedArgs: 0, savedChars: 0 });
    assert.deepEqual(messages, before);
  });

  it("acima do orçamento, resume os resultados antigos e mantém os recentes", () => {
    const messages = history();
    const before = historySize(messages);
    const result = compactHistory(messages, 10_000, 2);

    assert.equal(result.compacted, 1, "só c1: c2 é pequeno, c3 e c4 são recentes");
    assert.match(resultOf(messages, 2), /Resultado antigo de read_file \(path: src\/a\.ts\).*5000 caracteres/);
    assert.equal(resultOf(messages, 4), "x".repeat(100));
    assert.equal(resultOf(messages, 6).length, 5_000);
    assert.equal(resultOf(messages, 8).length, 5_000);
    assert.equal(historySize(messages), before - result.savedChars);
  });

  it("preserva callId, nome e isError do resultado", () => {
    const messages = history();
    compactHistory(messages, 1, 0);

    const message = messages[2];
    assert.ok(message.role === "tool");
    assert.equal(message.results[0].callId, "c1");
    assert.equal(message.results[0].name, "read_file");
    assert.equal(message.results[0].isError, false);
  });

  it("uma segunda passada não compacta de novo o que já foi resumido", () => {
    const messages = history();
    compactHistory(messages, 1, 0);

    assert.equal(compactHistory(messages, 1, 0).compacted, 0);
  });

  it("resume argumentos longos de chamadas antigas e mantém os curtos", () => {
    const content = "y".repeat(3_000);
    const messages: AgentMessage[] = [
      { role: "user", content: "crie o arquivo" },
      { role: "assistant", content: "", toolCalls: [{ id: "w1", name: "write_file", args: { path: "src/a.ts", content } }] },
      { role: "tool", results: [{ callId: "w1", name: "write_file", content: "ok", isError: false }] },
      { role: "assistant", content: "", toolCalls: [{ id: "w2", name: "write_file", args: { path: "src/b.ts", content } }] },
      { role: "tool", results: [{ callId: "w2", name: "write_file", content: "ok", isError: false }] }
    ];
    const before = historySize(messages);
    const result = compactHistory(messages, 1, 1);

    assert.equal(result.compactedArgs, 1, "só w1: w2 é a chamada mais recente");
    const old = messages[1];
    const recent = messages[3];
    assert.ok(old.role === "assistant" && recent.role === "assistant");
    assert.equal(old.toolCalls[0].id, "w1");
    assert.equal(old.toolCalls[0].args.path, "src/a.ts");
    assert.match(String(old.toolCalls[0].args.content), /argumento antigo omitido.*3000 caracteres/);
    assert.equal(recent.toolCalls[0].args.content, content);
    assert.equal(historySize(messages), before - result.savedChars);
    assert.equal(compactHistory(messages, 1, 1).compactedArgs, 0, "não compacta de novo");
  });

  it("aplica a mesma troca na resposta original do provedor", () => {
    const old_text = "a".repeat(1_000);
    const thinking = { type: "thinking", thinking: "pensando", signature: "sig" };
    const messages: AgentMessage[] = [
      { role: "user", content: "edite" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "e1", name: "edit_file", args: { path: "a.ts", old_text, new_text: "b" } }],
        providerContent: {
          provider: "anthropic",
          items: [thinking, { type: "tool_use", id: "e1", name: "edit_file", input: { path: "a.ts", old_text, new_text: "b" } }]
        }
      },
      { role: "tool", results: [{ callId: "e1", name: "edit_file", content: "ok", isError: false }] },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "e2", name: "edit_file", args: { path: "a.ts", old_text, new_text: "c" } }],
        providerContent: {
          provider: "openai",
          items: [{ type: "function_call", call_id: "e2", name: "edit_file", arguments: JSON.stringify({ path: "a.ts", old_text, new_text: "c" }) }]
        }
      },
      { role: "tool", results: [{ callId: "e2", name: "edit_file", content: "ok", isError: false }] },
      { role: "assistant", content: "", toolCalls: [{ id: "e3", name: "read_file", args: { path: "a.ts" } }] },
      { role: "tool", results: [{ callId: "e3", name: "read_file", content: "ok", isError: false }] }
    ];

    compactHistory(messages, 1, 1);

    const anthropic = messages[1];
    const openai = messages[3];
    assert.ok(anthropic.role === "assistant" && openai.role === "assistant");
    const [keptThinking, toolUse] = anthropic.providerContent!.items as Record<string, any>[];
    assert.deepEqual(keptThinking, thinking, "o raciocínio fica como veio");
    assert.equal(toolUse.id, "e1");
    assert.equal(toolUse.input.new_text, "b");
    assert.match(toolUse.input.old_text, /argumento antigo omitido/);
    const call = (openai.providerContent!.items as Record<string, any>[])[0];
    assert.equal(call.call_id, "e2");
    assert.match(JSON.parse(call.arguments).old_text, /argumento antigo omitido/);
  });

  it("não compacta quando a economia fica abaixo de 25% do orçamento", () => {
    const messages: AgentMessage[] = [
      { role: "user", content: "ajuste o login" },
      ...readStep("c1", "src/a.ts", 1_000),
      ...readStep("c2", "src/b.ts", 5_000),
      ...readStep("c3", "src/c.ts", 5_000)
    ];
    const before = structuredClone(messages);
    const size = historySize(messages);

    // Acima do orçamento, mas só c1 é elegível: ~1.000 caracteres, menos que 25% do orçamento.
    assert.ok(size > 11_000);
    assert.deepEqual(compactHistory(messages, 11_000, 2), { compacted: 0, compactedArgs: 0, savedChars: 0 });
    assert.deepEqual(messages, before, "o histórico (e o cache) fica como estava");

    assert.equal(compactHistory(messages, 3_000, 2).compacted, 1, "25% de 3.000 é menos que a economia");
  });
});
