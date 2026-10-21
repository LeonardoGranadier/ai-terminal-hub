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

    assert.deepEqual(priorConversation(history, 3), [
      { role: "user", content: "u2" },
      { role: "assistant", content: "a2", toolCalls: [] }
    ]);
  });

  it("trunca mensagens longas", () => {
    const [message] = priorConversation([{ role: "user", content: "x".repeat(50) }], 12, 10);
    assert.ok(message.role === "user" && message.content.startsWith("xxxxxxxxxx\n[mensagem truncada]"));
  });

  it("devolve vazio sem histórico", () => {
    assert.deepEqual(priorConversation([]), []);
  });
});
