import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { escapeInvisible, hasInvisibleChars } from "../src/core/safe-text.js";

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
