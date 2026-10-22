import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { priorConversation } from "../src/agents/coding-agent.js";
import type { ChatMessage } from "../src/providers/types.js";

describe("priorConversation", () => {
  it("mantém as últimas trocas como texto, começando pelo usuário", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "u1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "u2" },
      { role: "assistant", content: "a2" }
    ];

    const [first, second] = priorConversation(history, 3);

    assert.ok(first.role === "user" && first.content.endsWith("---\n\nu2"));
    assert.deepEqual(second, { role: "assistant", content: "a2", toolCalls: [] });
  });

  it("resume os pedidos mais antigos no início da primeira mensagem", () => {
    const history: ChatMessage[] = [];

    for (let index = 1; index <= 30; index += 1) {
      history.push({ role: "user", content: `pedido ${index}\n  com   detalhes` });
      history.push({ role: "assistant", content: `resposta ${index}` });
    }

    const messages = priorConversation(history, 4, 4_000, 5);
    const first = messages[0];

    assert.equal(messages.length, 4);
    assert.ok(first.role === "user");
    assert.match(first.content, /^\[Resumo da conversa anterior/);
    assert.ok(first.content.includes("- pedido 24 com detalhes"));
    assert.ok(first.content.includes("- pedido 28 com detalhes"));
    assert.ok(!first.content.includes("pedido 23 "), "só os 5 mais recentes do resumo");
    assert.ok(!first.content.includes("resposta 28"), "respostas antigas ficam de fora");
    assert.ok(first.content.endsWith("pedido 29\n  com   detalhes"));
  });

  it("não resume quando tudo cabe na janela", () => {
    const messages = priorConversation([
      { role: "user", content: "u1" },
      { role: "assistant", content: "a1" }
    ]);

    assert.deepEqual(messages[0], { role: "user", content: "u1" });
  });

  it("trunca mensagens longas", () => {
    const [message] = priorConversation([{ role: "user", content: "x".repeat(50) }], 12, 10);
    assert.ok(message.role === "user" && message.content.startsWith("xxxxxxxxxx\n[mensagem truncada]"));
  });

  it("devolve vazio sem histórico", () => {
    assert.deepEqual(priorConversation([]), []);
  });
});
