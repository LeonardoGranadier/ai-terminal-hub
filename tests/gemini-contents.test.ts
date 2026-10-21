import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toGeminiContents } from "../src/providers/gemini.js";

describe("toGeminiContents", () => {
  it("reenvia assinaturas e IDs reais, omitindo IDs locais", () => {
    const contents = toGeminiContents([
      { role: "user", content: "leia" },
      {
        role: "assistant",
        content: "Vou ler.",
        toolCalls: [
          { id: "abc", name: "read_file", args: { path: "a.ts" }, thoughtSignature: "sig1" },
          { id: "gemini-local-1", name: "list_files", args: {} }
        ]
      },
      {
        role: "tool",
        results: [
          { callId: "abc", name: "read_file", content: "conteúdo", isError: false },
          { callId: "gemini-local-1", name: "list_files", content: "negado", isError: true }
        ]
      }
    ]);

    assert.deepEqual(contents, [
      { role: "user", parts: [{ text: "leia" }] },
      {
        role: "model",
        parts: [
          { text: "Vou ler." },
          { functionCall: { id: "abc", name: "read_file", args: { path: "a.ts" } }, thoughtSignature: "sig1" },
          { functionCall: { name: "list_files", args: {} } }
        ]
      },
      {
        role: "user",
        parts: [
          { functionResponse: { id: "abc", name: "read_file", response: { output: "conteúdo" } } },
          { functionResponse: { name: "list_files", response: { error: "negado" } } }
        ]
      }
    ]);
  });
});
