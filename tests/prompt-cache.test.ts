import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toAnthropicMessage, withCacheBreakpoint } from "../src/providers/anthropic.js";
import { toOpenAIInput } from "../src/providers/openai.js";
import { toChatUsage } from "../src/providers/chat-completions-tools.js";
import { calculateCost } from "../src/core/costs.js";
import { workspaceCacheKey } from "../src/agents/coding-agent.js";
import { ProjectContext } from "../src/workspace/project-context.js";

describe("cache da Anthropic", () => {
  it("marca o último bloco da última mensagem", () => {
    const marked = withCacheBreakpoint([
      { role: "user", content: "primeira" },
      { role: "assistant", content: "resposta" },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }
    ]);

    assert.equal(typeof marked[0].content, "string", "mensagens anteriores ficam intactas");
    const last = marked[2].content as { cache_control?: unknown }[];
    assert.deepEqual(last[0].cache_control, { type: "ephemeral" });
  });

  it("converte texto simples em bloco para poder marcar", () => {
    const [message] = withCacheBreakpoint([{ role: "user", content: "oi" }]);
    assert.deepEqual(message.content, [{ type: "text", text: "oi", cache_control: { type: "ephemeral" } }]);
  });

  it("não marca bloco de raciocínio", () => {
    const messages = [{ role: "assistant" as const, content: [{ type: "thinking" as const, thinking: "", signature: "s" }] }];
    assert.equal(withCacheBreakpoint(messages), messages);
  });

  it("reenvia a resposta original, com os blocos de raciocínio", () => {
    const items = [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "t1", name: "read_file", input: { path: "a.ts" } }
    ];
    const message = toAnthropicMessage({
      role: "assistant",
      content: "",
      toolCalls: [{ id: "t1", name: "read_file", args: { path: "a.ts" } }],
      providerContent: { provider: "anthropic", items }
    });

    assert.deepEqual(message, { role: "assistant", content: items });
  });
});

describe("cache da OpenAI", () => {
  it("reenvia os itens de saída como vieram (inclui raciocínio)", () => {
    const items = [
      { type: "reasoning", id: "rs_1", summary: [] },
      { type: "function_call", call_id: "c1", name: "list_files", arguments: "{}" }
    ];

    assert.deepEqual(
      toOpenAIInput({ role: "assistant", content: "", toolCalls: [], providerContent: { provider: "openai", items } }),
      items
    );
  });
});

describe("consumo com cache", () => {
  it("lê os campos do DeepSeek e do Grok", () => {
    assert.equal(
      toChatUsage({ prompt_tokens: 100, completion_tokens: 5, total_tokens: 105, prompt_cache_hit_tokens: 80 }).cachedInputTokens,
      80
    );
    assert.equal(
      toChatUsage({ prompt_tokens: 100, completion_tokens: 5, total_tokens: 105, prompt_tokens_details: { cached_tokens: 60 } }).cachedInputTokens,
      60
    );
  });

  it("calcula leitura e gravação de cache com os preços próprios", () => {
    // Opus 5.5: entrada 4.00, cache lido 0.20, cache gravado 5.00, saída 20.00 (por 1M)
    const cost = calculateCost({
      provider: "anthropic",
      model: "claude-opus-5-5",
      inputTokens: 1_000_000,
      outputTokens: 0,
      cachedInputTokens: 800_000,
      cacheWriteTokens: 100_000
    });

    assert.ok(cost);
    assert.equal(cost.inputCost.toFixed(4), (0.1 * 4 + 0.8 * 0.2 + 0.1 * 5).toFixed(4));
    assert.equal(cost.costWithoutCache, 4);
  });

  it("sem tokens de cache, o custo é o de sempre", () => {
    const cost = calculateCost({ provider: "openai", model: "gpt-5.5", inputTokens: 1_000_000, outputTokens: 0 });
    assert.equal(cost?.totalCost, 5);
    assert.equal(cost?.costWithoutCache, 5);
  });
});

describe("chave de cache", () => {
  it("é estável por workspace e não expõe o caminho", () => {
    const workspace = new ProjectContext(process.cwd());
    const key = workspaceCacheKey(workspace);

    assert.equal(key, workspaceCacheKey(workspace));
    assert.match(key, /^ai-hub-[0-9a-f]{16}$/);
    assert.ok(!key.includes("home"));
  });
});
