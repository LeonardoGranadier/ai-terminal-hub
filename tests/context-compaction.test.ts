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

    assert.deepEqual(compactHistory(messages, 1_000_000), { compacted: 0, savedChars: 0 });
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
});
