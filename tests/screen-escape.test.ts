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

describe("segunda revisão: chaves herdadas e auditoria", () => {
  it("validateArgs não aceita chaves herdadas do protótipo (constructor, __proto__, toString)", async () => {
    const { validateArgs } = await import("../src/agents/tool-registry.js");
    const schema = { type: "object" as const, properties: { path: { type: "string" as const } } };

    for (const key of ["constructor", "toString", "hasOwnProperty"]) {
      assert.throws(() => validateArgs(schema, { path: "x", [key]: { dump: "x" } }), /Argumento desconhecido/, key);
    }

    assert.throws(() => validateArgs(schema, JSON.parse('{"path":"x","__proto__":{"a":1}}')), /Argumento desconhecido/);
  });

  it("auditoria: valores que não são texto viram tamanho, não conteúdo", async () => {
    const { auditToolArgs } = await import("../src/core/audit.js");
    const audited = auditToolArgs({ path: "a.ts", start_line: 3, extra: { cpf: "123.456.789-00" }, lista: ["x", "y"] });

    assert.deepEqual(audited, { path: "a.ts", start_line: 3, extraChars: 24, listaChars: 9 });
  });
});
