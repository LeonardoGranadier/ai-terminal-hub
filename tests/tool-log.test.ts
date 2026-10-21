import assert from "node:assert/strict";
import { describe, it } from "node:test";

process.env.AI_HUB_DB_PATH = ":memory:";

const {
  getToolCall,
  listToolCalls,
  pruneToolCalls,
  sanitizeArgs,
  saveToolCall
} = await import("../src/database/tool-log.js");

const base = {
  runId: "run-1",
  provider: "openai",
  model: "gpt-5-mini",
  step: 1,
  outputChars: 10,
  durationMs: 5
};

describe("registro de ferramentas", () => {
  it("grava e devolve a chamada com argumentos e erro", () => {
    saveToolCall({
      ...base,
      workspaceRoot: "/ws/a",
      tool: "edit_file",
      args: { path: "src/a.ts", old_text: "x  = 1", new_text: "x = 2" },
      ok: false,
      error: "Trecho old_text não encontrado."
    });

    const [call] = listToolCalls("/ws/a");
    assert.equal(call.tool, "edit_file");
    assert.equal(call.ok, false);
    assert.equal(call.error, "Trecho old_text não encontrado.");
    assert.deepEqual(call.args, { path: "src/a.ts", old_text: "x  = 1", new_text: "x = 2" });
    assert.ok(!Number.isNaN(call.createdAt.getTime()));
    assert.deepEqual(getToolCall("/ws/a", call.id), call);
  });

  it("separa por workspace", () => {
    assert.equal(listToolCalls("/ws/outro").length, 0);
    const [call] = listToolCalls("/ws/a");
    assert.equal(getToolCall("/ws/outro", call.id), null);
  });

  it("lista as mais recentes, em ordem cronológica, e mantém só o limite", () => {
    for (let step = 1; step <= 5; step += 1) {
      saveToolCall({ ...base, workspaceRoot: "/ws/b", step, tool: "list_files", args: {}, ok: true });
    }

    assert.deepEqual(listToolCalls("/ws/b", 3).map(call => call.step), [3, 4, 5]);

    pruneToolCalls("/ws/b", 2);
    assert.deepEqual(listToolCalls("/ws/b").map(call => call.step), [4, 5]);
  });

  it("corta argumentos longos e mascara chaves", () => {
    const args = sanitizeArgs({
      content: "a".repeat(2_500),
      command: "node x.js sk-abcdefghijklmnopqrst",
      start_line: 3
    });

    assert.match(String(args.content), /… \[\+500 caracteres\]$/);
    assert.equal(String(args.content).startsWith("a".repeat(2_000)), true);
    assert.equal(args.command, "node x.js sk-***");
    assert.equal(args.start_line, 3);
  });
});
