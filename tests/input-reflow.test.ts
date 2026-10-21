import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  displayWidth,
  reflowSubmittedLine,
  rowsOccupied,
  wrapWithHangingIndent
} from "../src/cli/input-reflow.js";

describe("displayWidth", () => {
  it("ignora códigos de cor e conta acentos como uma coluna", () => {
    assert.equal(displayWidth("\x1b[32m\x1b[1m❯\x1b[22m\x1b[39m "), 2);
    assert.equal(displayWidth("você botão"), 10);
  });

  it("conta caracteres largos como duas colunas", () => {
    assert.equal(displayWidth("日本"), 4);
    assert.equal(displayWidth("👋"), 2);
  });
});

describe("rowsOccupied", () => {
  it("calcula as linhas usadas pela quebra do terminal", () => {
    assert.equal(rowsOccupied(0, 40), 1);
    assert.equal(rowsOccupied(40, 40), 1);
    assert.equal(rowsOccupied(41, 40), 2);
    assert.equal(rowsOccupied(120, 40), 3);
  });
});

describe("wrapWithHangingIndent", () => {
  it("quebra entre palavras respeitando o recuo", () => {
    const lines = wrapWithHangingIndent(
      "Quero que você encontre o botão de login e mude a cor dele para azul.",
      2,
      43
    );

    assert.deepEqual(lines, [
      "Quero que você encontre o botão de login",
      "e mude a cor dele para azul."
    ]);
    assert.ok(lines.every(line => displayWidth(line) <= 41));
  });

  it("divide palavras maiores que a linha", () => {
    const lines = wrapWithHangingIndent("a ".concat("x".repeat(25)), 2, 12);
    assert.ok(lines.every(line => line.length <= 10));
    assert.equal(lines.join("").replace(/ /g, ""), "a" + "x".repeat(25));
  });
});

describe("reflowSubmittedLine", () => {
  const capture = (columns: number, isTTY = true) => {
    const written: string[] = [];
    return {
      out: { isTTY, columns, rows: 30, write: (chunk: string) => (written.push(chunk), true) },
      written
    };
  };

  it("reescreve a entrada longa com recuo após o prompt", () => {
    const { out, written } = capture(43);
    const line = "Quero que você encontre o botão de login e mude a cor dele para azul.";

    reflowSubmittedLine(out, "❯ ", line);

    assert.equal(
      written.join(""),
      "\x1b[2F\x1b[0J❯ Quero que você encontre o botão de login\n  e mude a cor dele para azul.\n"
    );
  });

  it("não faz nada quando cabe numa linha ou fora de TTY", () => {
    const short = capture(80);
    reflowSubmittedLine(short.out, "❯ ", "oi");
    assert.equal(short.written.length, 0);

    const pipe = capture(20, false);
    reflowSubmittedLine(pipe.out, "❯ ", "uma mensagem bem maior que vinte colunas");
    assert.equal(pipe.written.length, 0);
  });
});
