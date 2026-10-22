import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { AgentContext } from "../src/agents/agent-context.js";
import { runAgentLoop } from "../src/agents/agent-loop.js";
import { compactHistory } from "../src/agents/context-compaction.js";
import { LANGUAGE_REMINDER } from "../src/agents/coding-agent.js";
import { createDefaultTools } from "../src/agents/tool-registry.js";
import { toAnthropicMessage } from "../src/providers/anthropic.js";
import { toChatMessages } from "../src/providers/chat-completions-tools.js";
import { toGeminiContents } from "../src/providers/gemini.js";
import { toOpenAIInput } from "../src/providers/openai.js";
import type { AgentMessage, AgentRequest, AgentTurn, AIProvider, ToolCallingProvider } from "../src/providers/types.js";
import { ProjectContext } from "../src/workspace/project-context.js";

const toolMessage: AgentMessage = {
  role: "tool",
  results: [{ callId: "c1", name: "list_files", content: "a.ts", isError: false }],
  reminder: "LEMBRETE"
};

describe("lembrete de idioma", () => {
  it("vai depois dos resultados, na forma que cada provedor aceita", () => {
    const anthropic = toAnthropicMessage(toolMessage);
    assert.ok(Array.isArray(anthropic.content));
    assert.deepEqual(anthropic.content.map(block => block.type), ["tool_result", "text"]);

    assert.deepEqual(toOpenAIInput(toolMessage).at(-1), { role: "user", content: "LEMBRETE" });

    const chat = toChatMessages({ system: "s", messages: [toolMessage], tools: [] });
    assert.deepEqual(chat.slice(1).map(message => message.role), ["tool", "user"]);

    const [gemini] = toGeminiContents([toolMessage]);
    assert.equal(gemini.role, "user");
    assert.deepEqual(gemini.parts?.at(-1), { text: "LEMBRETE" });
  });

  it("sem lembrete, a mensagem fica como antes", () => {
    const plain: AgentMessage = { role: "tool", results: [{ callId: "c1", name: "x", content: "y", isError: false }] };
    assert.equal(toOpenAIInput(plain).length, 1);
    assert.equal(toChatMessages({ system: "s", messages: [plain], tools: [] }).length, 2);
  });

  it("o loop só acrescenta: as mensagens já enviadas não mudam", async () => {
    const root = mkdtempSync(join(tmpdir(), "ai-hub-lembrete-"));
    const requests: AgentRequest[] = [];
    const turns: AgentTurn[] = [
      { text: "", toolCalls: [{ id: "a", name: "list_files", args: {} }], usage: null },
      { text: "", toolCalls: [{ id: "b", name: "list_files", args: {} }], usage: null },
      { text: "fim", toolCalls: [], usage: null }
    ];
    const provider: AIProvider & ToolCallingProvider = {
      name: "Fake",
      model: "fake",
      chat: async () => "",
      chatWithTools: async request => {
        requests.push(structuredClone(request));
        return turns.shift()!;
      }
    };

    try {
      const workspace = new ProjectContext(root);
      const context = new AgentContext(workspace, 5);
      context.add({ role: "user", content: "liste" });

      await runAgentLoop({ provider, system: "s", context, registry: createDefaultTools(workspace), reminder: LANGUAGE_REMINDER });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    const [, second, third] = requests;
    assert.deepEqual(third.messages.slice(0, second.messages.length), second.messages, "prefixo idêntico entre etapas");

    const reminders = third.messages.filter(message => message.role === "tool" && message.reminder === LANGUAGE_REMINDER);
    assert.equal(reminders.length, 2, "um lembrete por rodada, cópias antigas mantidas");
  });

  it("a compactação mantém o lembrete", () => {
    const history: AgentMessage[] = [
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", args: { path: "a.ts" } }] },
      { role: "tool", results: [{ callId: "c1", name: "read_file", content: "x".repeat(1_000), isError: false }], reminder: "LEMBRETE" }
    ];

    compactHistory(history, 1, 0);
    assert.ok(history[1].role === "tool" && history[1].reminder === "LEMBRETE");
  });
});
