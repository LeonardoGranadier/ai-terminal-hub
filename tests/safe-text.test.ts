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

  it("impede que um estilo vaze para o que vem depois; texto oculto nem é aplicado", () => {
    assert.ok(sanitizeOutputLine("\x1b[1mnegrito").endsWith("\x1b[0m"));
    assert.equal(sanitizeOutputLine("\x1b[8msegredo"), "segredo");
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

describe("caracteres invisíveis da revisão de segurança", () => {
  const cp = (...codes: number[]) => String.fromCodePoint(...codes);
  // "Tags" Unicode: o texto "SECRET" escondido, invisível na tela.
  const tags = (text: string) => [...text].map(char => cp(0xe0000 + char.charCodeAt(0))).join("");

  it("tags, seletores de variação, hífen suave e preenchimentos aparecem escapados", async () => {
    const { escapeInvisible, hasInvisibleChars, stripInvisible } = await import("../src/core/safe-text.js");
    const hidden = `Corrigir bug${tags("SECRET")}`;

    assert.equal(escapeInvisible(hidden), "Corrigir bug\\u{e0053}\\u{e0045}\\u{e0043}\\u{e0052}\\u{e0045}\\u{e0054}");
    assert.equal(hasInvisibleChars(hidden), true);
    assert.equal(stripInvisible(hidden), "Corrigir bug");

    for (const code of [0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x180e, 0x3164, 0xffa0, 0xfe00, 0xe0100, 0x1d173, 0xfff9]) {
      const text = `a${cp(code)}b`;
      assert.equal(hasInvisibleChars(text), true, code.toString(16));
      assert.ok(!escapeInvisible(text).includes(cp(code)), code.toString(16));
    }
  });

  it("emoji continua emoji: U+FE0F e ZWJ logo depois de um emoji ficam; soltos, aparecem escapados", async () => {
    const { escapeInvisible, hasInvisibleChars } = await import("../src/core/safe-text.js");
    const warning = cp(0x26a0, 0xfe0f);
    const heart = cp(0x2764, 0xfe0f);
    const developer = cp(0x1f468, 0x200d, 0x1f4bb);

    for (const emoji of [warning, heart, developer]) {
      assert.equal(escapeInvisible(`ok ${emoji}`), `ok ${emoji}`);
      assert.equal(hasInvisibleChars(`ok ${emoji}`), false);
    }

    assert.equal(escapeInvisible(`a${cp(0xfe0f)}b`), "a\\ufe0fb");
    assert.equal(hasInvisibleChars(`a${cp(0xfe0f)}b`), true);
  });
});

describe("cores na saída de comandos", () => {
  it("mantém as cores de texto, mas tira texto oculto e cores de fundo (que escondem parte da linha)", async () => {
    const { sanitizeOutputLine } = await import("../src/core/safe-text.js");

    // Texto oculto (8): "sucesso" na tela, com o resto invisível.
    assert.equal(sanitizeOutputLine("ok \x1b[8mrm -rf\x1b[0m fim"), "ok rm -rf\x1b[0m fim\x1b[0m");
    // Fundo igual ao texto (31 sobre 41) e fundo de 256 cores / RGB.
    assert.equal(sanitizeOutputLine("\x1b[31;41mescondido\x1b[0m"), "\x1b[31mescondido\x1b[0m\x1b[0m");
    assert.equal(sanitizeOutputLine("\x1b[48;5;1;38;5;1mx\x1b[0m"), "x\x1b[0m\x1b[0m");
    assert.equal(sanitizeOutputLine("\x1b[48;2;0;0;0mx"), "x");
    // Cores de texto, negrito, sublinhado e resets continuam.
    assert.equal(sanitizeOutputLine("\x1b[1;4;32mPASS\x1b[39;22m"), "\x1b[1;4;32mPASS\x1b[39;22m\x1b[0m");
    assert.equal(sanitizeOutputLine("\x1b[38;2;255;0;0mvermelho\x1b[m"), "vermelho\x1b[m\x1b[0m");
  });
});

describe("segunda revisão: invisíveis, emoji e cores", () => {
  const cp = (...codes: number[]) => String.fromCodePoint(...codes);

  it("faixas que faltavam (Default_Ignorable e formatação) são invisíveis", async () => {
    const { hasInvisibleChars, escapeInvisible } = await import("../src/core/safe-text.js");

    for (const code of [0x1bca0, 0x13430, 0x2065, 0xfff0, 0xe0080, 0xe0fff]) {
      assert.equal(hasInvisibleChars(`a${cp(code)}b`), true, code.toString(16));
      assert.ok(!escapeInvisible(`a${cp(code)}b`).includes(cp(code)), code.toString(16));
    }
  });

  it("exceção de emoji estrita: um só U+FE0F logo depois, ZWJ só entre dois emoji", async () => {
    const { hasInvisibleChars } = await import("../src/core/safe-text.js");
    const grin = cp(0x1f600);
    const vs16 = cp(0xfe0f);
    const zwj = cp(0x200d);

    assert.equal(hasInvisibleChars(`${grin}${vs16}`), false);
    assert.equal(hasInvisibleChars(`${grin}${vs16}${vs16}`), true, "dois seletores seguidos");
    assert.equal(hasInvisibleChars(`${cp(0xa9)}${vs16}${zwj}`), true, "ZWJ sem emoji depois");
    assert.equal(hasInvisibleChars(`${cp(0x1f468)}${zwj}${cp(0x1f4bb)}`), false, "homem + ZWJ + computador");
    assert.equal(hasInvisibleChars(`${cp(0x1f44d, 0x1f3fb)}`), false, "tom de pele é visível");
  });

  it("cores: só as de texto cromáticas básicas; nada que possa coincidir com o fundo", async () => {
    const { sanitizeOutputLine } = await import("../src/core/safe-text.js");

    // A cor exata do fundo do tema, inverso com ela, 256 cores perto do fundo.
    assert.equal(sanitizeOutputLine("ok \x1b[38;2;30;30;46mescondido"), "ok escondido");
    assert.equal(sanitizeOutputLine("\x1b[7;38;2;30;30;46mx"), "x");
    assert.equal(sanitizeOutputLine("\x1b[38;5;235mx"), "x");
    // Preto, branco, cinza, esmaecido e piscante saem; as cromáticas ficam.
    assert.equal(sanitizeOutputLine("\x1b[30mx\x1b[97my\x1b[90mz\x1b[2;5mw"), "xyzw");
    assert.equal(sanitizeOutputLine("\x1b[1;31mFAIL\x1b[39;22m \x1b[32mPASS\x1b[0m"), "\x1b[1;31mFAIL\x1b[39;22m \x1b[32mPASS\x1b[0m\x1b[0m");
  });
});
