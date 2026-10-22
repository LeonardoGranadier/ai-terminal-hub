import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  bindsThinkingToHistory,
  getClaudeEffort,
  parseEffort,
  setClaudeEffort,
  supportsEffort,
  writesProgressAsThinking
} from "../src/config/effort.js";
import { reasoningParams } from "../src/providers/anthropic.js";

const original = process.env.ANTHROPIC_EFFORT;

afterEach(() => {
  if (original === undefined) {
    delete process.env.ANTHROPIC_EFFORT;
  } else {
    process.env.ANTHROPIC_EFFORT = original;
  }
});

describe("esforço do Claude", () => {
  it("aceita só os níveis conhecidos", () => {
    assert.equal(parseEffort(" High "), "high");
    assert.equal(parseEffort("xhigh"), "xhigh");
    assert.equal(parseEffort("alto"), null);
    assert.equal(parseEffort(undefined), null);
  });

  it("usa ANTHROPIC_EFFORT e depois a escolha do /effort", () => {
    process.env.ANTHROPIC_EFFORT = "low";
    assert.equal(getClaudeEffort(), "low");

    process.env.ANTHROPIC_EFFORT = "inválido";
    setClaudeEffort("high");
    assert.equal(getClaudeEffort(), "high");
  });

  it("reconhece os modelos que aceitam esforço e vinculam o raciocínio", () => {
    for (const model of ["claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-1", "claude-opus-4-8", "claude-sonnet-4-6"]) {
      assert.ok(supportsEffort(model), model);
    }

    for (const model of ["claude-haiku-4-5", "claude-sonnet-4-5", "claude-3-7-sonnet-latest"]) {
      assert.ok(!supportsEffort(model), model);
    }

    assert.ok(bindsThinkingToHistory("claude-opus-5-5"));
    assert.ok(writesProgressAsThinking("claude-opus-5-5"));
    assert.ok(!writesProgressAsThinking("claude-opus-5"));
    assert.ok(!bindsThinkingToHistory("claude-opus-5"));
  });

  it("monta os campos do pedido conforme o modelo", () => {
    setClaudeEffort("low");

    assert.deepEqual(reasoningParams("claude-opus-5-5", true), {
      body: {
        output_config: { effort: "low" },
        thinking: {
          type: "adaptive",
          display: "updates",
          block_binding: { prefix_mismatch_behavior: "drop_block" }
        }
      },
      headers: { "anthropic-beta": "thinking-display-updates-2026-08-18,thinking-binding-controls-2026-08-01" }
    });
    assert.deepEqual(reasoningParams("claude-haiku-5-5", true), {
      body: {
        output_config: { effort: "low" },
        thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } }
      },
      headers: { "anthropic-beta": "thinking-binding-controls-2026-08-01" }
    });
    assert.deepEqual(reasoningParams("claude-opus-5-5", false), { body: { output_config: { effort: "low" } } });
    assert.deepEqual(reasoningParams("claude-opus-4-8", true), { body: { output_config: { effort: "low" } } });
    assert.deepEqual(reasoningParams("claude-haiku-4-5", true), { body: {} });
  });
});
