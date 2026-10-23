import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { escapeInvisible, hasInvisibleChars, sanitizeOutputLine } from "../src/core/safe-text.js";
import { formatToolAction } from "../src/cli/renderer.js";

describe("escapeInvisible", () => {
  it("mostra escapes ANSI, \\r isolado e marcas bidi como texto", () => {
    assert.equal(escapeInvisible("node a.js\x1b[2K\x1b[1G"), "node a.js\\x1b[2K\\x1b[1G");
    assert.equal(escapeInvisible("a\rb"), "a\\x0db");
    assert.equal(escapeInvisible("node \u202esj.live"), "node \\u202esj.live");
    assert.equal(escapeInvisible("a\u200bb"), "a\\u200bb");
  });

  it("preserva tab, quebra de linha, acentos e CRLF como quebra", () => {
    assert.equal(escapeInvisible("ação\tok\nfim"), "ação\tok\nfim");
    assert.equal(escapeInvisible("a\r\nb"), "a\nb");
  });

  it("detecta caracteres invisíveis", () => {
    assert.equal(hasInvisibleChars("npm test"), false);
    assert.equal(hasInvisibleChars("npm test\x1b[8m"), true);
    assert.equal(hasInvisibleChars("npm\u2066 test"), true);
  });
});

describe("escapeInvisible e emojis", () => {
  it("mantém o ZWJ de emojis compostos, mas não o ZWJ solto", () => {
    const dev = "\u{1F468}\u200d\u{1F4BB}";
    assert.equal(escapeInvisible(`ok ${dev}`), `ok ${dev}`);
    assert.equal(escapeInvisible("npm\u200dtest"), "npm\\u200dtest");
  });
});

describe("sanitizeOutputLine", () => {
  it("mantém cores e encerra com reset", () => {
    assert.equal(sanitizeOutputLine("\x1b[32m✓ passou\x1b[39m"), "\x1b[32m✓ passou\x1b[39m\x1b[0m");
  });

  it("impede que texto oculto vaze para o que vem depois", () => {
    assert.ok(sanitizeOutputLine("\x1b[8msegredo").endsWith("\x1b[0m"));
  });

  it("mostra como texto sequências que movem o cursor ou apagam a tela", () => {
    assert.equal(sanitizeOutputLine("a\x1b[2Kb\x1b[1A"), "a\\x1b[2Kb\\x1b[1A");
    assert.equal(sanitizeOutputLine("\x1b]0;título\x07"), "\\x1b]0;título\\x07");
  });

  it("barra de progresso com \\r mostra só o último estado", () => {
    assert.equal(sanitizeOutputLine("10%\r50%\r100%"), "100%");
    assert.equal(sanitizeOutputLine("linha\r"), "linha");
    assert.equal(sanitizeOutputLine("texto comum"), "texto comum");
  });
});

describe("formatToolAction", () => {
  it("argumentos do modelo não reescrevem a linha exibida", () => {
    assert.equal(
      formatToolAction("read_file", { path: "a.ts\x1b[2K\rLendo b.ts" }),
      "Lendo a.ts\\x1b[2K\\x0dLendo b.ts"
    );
  });
});
