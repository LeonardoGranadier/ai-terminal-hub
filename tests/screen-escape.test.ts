import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { printToolCallDetail } from "../src/cli/renderer.js";
import { describeProviderError } from "../src/providers/errors.js";

// Pontos que a revisão de segurança achou imprimindo texto não confiável sem escape.
describe("texto não confiável na tela", () => {
  afterEach(() => mock.restoreAll());

  it("/log ID: nome da ferramenta, chaves e valores vindos do modelo aparecem escapados", () => {
    const lines: string[] = [];
    mock.method(console, "log", (text: string) => lines.push(String(text)));

    printToolCallDetail({
      id: 1, runId: "r", provider: "deepseek", model: "m", step: 1,
      tool: "x\x1b]0;PWN\x07",
      args: { "\x1b]52;c;QUJD\x07": 1, valor: "a\u009b2Jb\u202e" },
      ok: false, error: "Argumento desconhecido", outputChars: 0, durationMs: 1, createdAt: new Date()
    } as Parameters<typeof printToolCallDetail>[0]);

    const output = lines.join("\n");
    assert.ok(!/[\x1b\u009b\u202e]/.test(output), JSON.stringify(output));
    assert.match(output, /x\\x1b\]0;PWN\\x07/);
    assert.match(output, /\\x1b\]52;c;QUJD\\x07/);
  });

  it("erro do provedor ou do gateway: o corpo aparece escapado", () => {
    const error = Object.assign(new Error("400 {\"error\":{\"message\":\"bad \x1b]0;PWN\x07 \x1b[2J\"}}"), { status: 400 });
    const text = describeProviderError(error, "DeepSeek");

    assert.ok(!text.includes("\x1b"), text);
    assert.match(text, /\\x1b\]0;PWN/);
  });
});
