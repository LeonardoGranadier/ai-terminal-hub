import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type OpenAI from "openai";
import {
  chatCompletionsWithTools,
  toChatMessages
} from "../src/providers/chat-completions-tools.js";
import type { AgentRequest } from "../src/providers/types.js";

function fakeClient(chunks: unknown[]) {
  const calls: unknown[] = [];
  const client = {
    chat: {
      completions: {
        create: async (params: unknown) => {
          calls.push(params);
          return (async function* () {
            yield* chunks;
          })();
        }
      }
    }
  } as unknown as OpenAI;

  return { client, calls };
}

const request: AgentRequest = {
  system: "sys",
  messages: [{ role: "user", content: "oi" }],
  tools: [{
    name: "read_file",
    description: "lê",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] }
  }]
};

describe("chatCompletionsWithTools", () => {
  it("monta tool calls fragmentadas, texto, raciocínio e consumo", async () => {
    const { client, calls } = fakeClient([
      { choices: [{ delta: { reasoning_content: "pensando" } }] },
      { choices: [{ delta: { content: "Vou ler." } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "read_", arguments: "{\"pa" } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "file", arguments: "th\":\"a.ts\"}" } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 1, id: "c2", function: { name: "list_files", arguments: "" } }] } }] },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } }
    ]);
    const tokens: string[] = [];

    const turn = await chatCompletionsWithTools(client, "m", request, token => tokens.push(token));

    assert.equal(turn.text, "Vou ler.");
    assert.deepEqual(tokens, ["Vou ler."]);
    assert.equal(turn.reasoning, "pensando");
    assert.deepEqual(turn.toolCalls, [
      { id: "c1", name: "read_file", args: { path: "a.ts" } },
      { id: "c2", name: "list_files", args: {} }
    ]);
    assert.deepEqual(turn.usage, { inputTokens: 10, outputTokens: 4, totalTokens: 14, cachedInputTokens: 0 });

    const params = calls[0] as { tools: { function: { name: string } }[]; stream_options: unknown };
    assert.equal(params.tools[0].function.name, "read_file");
    assert.deepEqual(params.stream_options, { include_usage: true });
  });

  it("converte histórico com tools e reenvia o raciocínio", () => {
    const messages = toChatMessages({
      ...request,
      messages: [
        { role: "user", content: "leia" },
        {
          role: "assistant",
          content: "",
          reasoning: "r",
          toolCalls: [{ id: "c1", name: "read_file", args: { path: "a.ts" } }]
        },
        { role: "tool", results: [{ callId: "c1", name: "read_file", content: "negado", isError: true }] }
      ]
    });

    assert.deepEqual(messages, [
      { role: "system", content: "sys" },
      { role: "user", content: "leia" },
      {
        role: "assistant",
        content: null,
        reasoning_content: "r",
        tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.ts\"}" } }]
      },
      { role: "tool", tool_call_id: "c1", content: "ERRO: negado" }
    ]);
  });
});
