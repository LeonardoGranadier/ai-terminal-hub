import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AIProvider } from "../src/providers/types.js";

process.env.AI_HUB_DB_PATH = ":memory:";

const { ChatManager } = await import("../src/core/chat.js");
const { getMessages } = await import("../src/database/sessions.js");
const { getSessionUsage } = await import("../src/database/usage.js");

const provider: AIProvider = {
  name: "Fake",
  model: "fake-1",
  chat: async () => "resposta do chat"
};

describe("ChatManager.recordAgentRun", () => {
  it("cria a sessão quando não existe e grava troca e consumo", () => {
    const chat = new ChatManager(provider, "openai");
    assert.equal(chat.getSessionId(), null);

    chat.recordAgentRun("rode os testes", "Tudo ok.", {
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120
    });

    const id = chat.getSessionId();
    assert.ok(id !== null);
    assert.deepEqual(
      getMessages(id).map(m => [m.role, m.content]),
      [["user", "rode os testes"], ["assistant", "Tudo ok."]]
    );
    assert.equal(chat.getHistory().length, 2);

    const usage = getSessionUsage(id);
    assert.equal(usage.input_tokens, 100);
    assert.equal(usage.output_tokens, 20);
  });

  it("reaproveita a sessão existente nas trocas seguintes", async () => {
    const chat = new ChatManager(provider, "openai");
    chat.recordAgentRun("pedido", "feito", { inputTokens: 1, outputTokens: 1, totalTokens: 2 });
    const id = chat.getSessionId();

    await chat.send("e agora?");

    assert.equal(chat.getSessionId(), id);
    assert.equal(getMessages(id!).length, 4);
  });
});
