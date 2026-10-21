import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shortenHome } from "../src/cli/renderer.js";

describe("shortenHome", () => {
  it("abrevia a pasta pessoal como ~", () => {
    assert.equal(shortenHome("/home/ana/projetos/meu-site", "/home/ana"), "~/projetos/meu-site");
    assert.equal(shortenHome("/home/ana", "/home/ana"), "~");
  });

  it("não abrevia caminhos fora dela nem prefixos parecidos", () => {
    assert.equal(shortenHome("/tmp/x", "/home/ana"), "/tmp/x");
    assert.equal(shortenHome("/home/anabela/x", "/home/ana"), "/home/anabela/x");
  });
});
