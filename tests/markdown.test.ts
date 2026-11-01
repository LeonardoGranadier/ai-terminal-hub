import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { displayWidth } from "../src/cli/input-reflow.js";
import { MarkdownStream, renderInline, renderTable, wrapStyled } from "../src/cli/markdown.js";
import { symbolsFor } from "../src/cli/theme.js";

const ANSI = /\x1b\[[0-9;]*m/g;
const plain = (text: string) => text.replace(ANSI, "");
const unicode = symbolsFor(false);
const ascii = symbolsFor(true);

// Terminal mínimo: quebra automática na largura, \r, \n, cursor para cima (\x1b[nA) e
// apagar até o fim da tela (\x1b[0J). Cores são ignoradas.
class FakeTerminal {
  rows: string[][] = [[]];
  row = 0;
  col = 0;

  constructor(readonly columns: number) {}

  write(data: string): void {
    const text = plain(data);
    let index = 0;

    while (index < text.length) {
      const control = /^\x1b\[(\d*)([AJ])/.exec(text.slice(index));

      if (control) {
        if (control[2] === "A") {
          this.row = Math.max(0, this.row - Number(control[1] || 1));
        } else {
          this.rows[this.row] = this.rows[this.row].slice(0, this.col);
          this.rows.length = this.row + 1;
        }

        index += control[0].length;
        continue;
      }

      const char = [...text.slice(index)][0];
      index += char.length;

      if (char === "\r") {
        this.col = 0;
      } else if (char === "\n") {
        this.row++;
        this.col = 0;
        this.rows[this.row] ??= [];
      } else {
        if (this.col >= this.columns) {
          this.row++;
          this.col = 0;
          this.rows[this.row] ??= [];
        }

        this.rows[this.row][this.col++] = char;
      }
    }
  }

  get screen(): string {
    return this.rows.map(row => Array.from(row, char => char ?? " ").join("").trimEnd()).join("\n");
  }
}

const SAMPLE = [
  "Vou explicar.",
  "## Como os itens foram resolvidos",
  "",
  "| Item | Onde | O que faz |",
  "|---|---|---|",
  "| 1. Conta ativa | `desafio6.js:20` | primeiro `if`, sai na hora se `contaAtiva` for `false` e muito texto para obrigar a quebra da célula |",
  "| 2. Operação | `:25`, `:36` | a cadeia `else if` |",
  "",
  "**Negrito com `código`** e *ênfase*.",
  "```js",
  "const a = **nao formata** + `x`;",
  "```",
  "- item"
].join("\n");

function renderAll(text: string, out: { isTTY: boolean; columns: number; write(text: string): unknown }, chunk: number, indent = ""): void {
  const markdown = new MarkdownStream(out, unicode, indent);

  for (let index = 0; index < text.length; index += chunk) {
    markdown.write(text.slice(index, index + chunk));
  }

  markdown.end();
}

describe("Markdown no terminal", () => {
  it("negrito, código, itálico, tachado e links sem as marcações; snake_case e contas intactos", () => {
    assert.equal(plain(renderInline("**a `b` c** e `**d**`")), "a b c e **d**");
    assert.equal(plain(renderInline("*x* e _y_ e ~~z~~")), "x e y e z");
    assert.equal(plain(renderInline("[docs](https://ex.com/a)")), "docs (https://ex.com/a)");
    assert.equal(plain(renderInline("minha_variavel_aqui e 2 * 3 * 4")), "minha_variavel_aqui e 2 * 3 * 4");
  });

  it("tabela com bordas, cabeçalho separado e células quebradas sem perder texto", () => {
    const rows = SAMPLE.split("\n").slice(3, 7);
    const table = plain(renderTable(rows, 60, unicode)).split("\n");

    assert.ok(table.every(line => displayWidth(line) === displayWidth(table[0])), table.join("\n"));
    assert.ok(displayWidth(table[0]) <= 60);
    assert.match(table[0], /^┌─+┬─+┬─+┐$/);
    assert.match(table[2], /^├─+┼─+┼─+┤$/);
    assert.match(table.at(-1)!, /^└─+┴─+┴─+┘$/);

    const content = table.join(" ").replace(/[│┌┐└┘├┤┬┴┼─]/g, " ").replace(/\s+/g, " ");
    assert.match(content, /primeiro if, sai na hora se contaAtiva for false e muito texto para obrigar a quebra da célula/);
    assert.ok(!content.includes("`"));

    const asciiTable = plain(renderTable(rows, 60, ascii));
    assert.ok(!/[│┌┐└┘├┤┬┴┼─]/.test(asciiTable));
  });

  it("negrito quebrado entre linhas da célula não deixa ** aparecendo", () => {
    const rows = [
      "| | **1. Aprenda tudo sobre o Linux! Completo e atualizado** | ~~preço antigo muito longo para caber~~ |",
      "|---|---|---|",
      "| Nota | `a**b` e **dois** | x |"
    ];
    const table = plain(renderTable(rows, 40, unicode));

    assert.ok(!table.replace("a**b", "").includes("**"), table);
    assert.ok(!table.includes("~~"), table);
    assert.match(table, /a\*\*b/, "dentro de código o ** continua literal");
    assert.ok(table.split("\n").every(line => displayWidth(line) === displayWidth(table.split("\n")[0])), table);
  });

  it("quebra por palavras com cores: não perde texto, não corta escapes e alinha a continuação", () => {
    const styled = `• ${"\x1b[1m"}negrito longo aqui${"\x1b[22m"} e mais ${"\x1b[36m"}codigoMuitoMuitoMuitoLongoSemEspacos${"\x1b[39m"} fim`;
    const lines = wrapStyled(styled, 20, "  ");

    assert.ok(lines.length > 2);
    assert.ok(lines.every(line => displayWidth(plain(line)) <= 20), lines.map(plain).join("\n"));
    assert.ok(lines.slice(1).every(line => plain(line).startsWith("  ")), "continuação depois do marcador");
    assert.ok(lines.every(line => !/\x1b(?!\[[0-9;]*m)/.test(line)), "nenhuma sequência cortada");
    assert.equal(plain(lines.join("")).replace(/\s+/g, ""), plain(styled).replace(/\s+/g, ""));
    assert.deepEqual(wrapStyled("curto", 20), ["curto"]);
  });

  it("código maior que a coluna da tabela continua destacado, sem crases à mostra", () => {
    const table = plain(renderTable(["| a | b |", "|---|---|", "| x | `um.caminho.bem.longo/arquivo.ts:120` |"], 30, unicode));
    assert.ok(!table.includes("`"), table);
  });

  it("sem a linha de separação não é tabela: sai como texto", () => {
    const out: string[] = [];
    renderAll("| a | b |\n| c | d |", { isTTY: false, columns: 80, write: text => out.push(plain(text)) }, 5);
    assert.equal(out.join(""), "| a | b |\n| c | d |\n");
  });

  it("dentro de bloco de código nada é formatado", () => {
    const out: string[] = [];
    renderAll(SAMPLE, { isTTY: false, columns: 80, write: text => out.push(plain(text)) }, 3);
    const text = out.join("");

    assert.match(text, /╭─ js\n {2}│ const a = \*\*nao formata\*\* \+ `x`;\n {2}╰─+/);
    assert.match(text, /^Como os itens foram resolvidos$/m);
    assert.match(text, /^Negrito com código e ênfase\.$/m);
    assert.match(text, /^• item$/m);
  });

  it("escapes do modelo (prompt injection) viram texto visível", () => {
    const out: string[] = [];
    renderAll("ok \u001b[2J\u001b]8;;http://x\u0007 fim", { isTTY: false, columns: 80, write: text => out.push(text) }, 4);
    const text = out.join("").replace(ANSI, "");

    assert.ok(!text.includes("\u001b"), JSON.stringify(text));
    assert.match(text, /\\x1b\[2J/);
  });

  for (const chunk of [1, 4, 17, 1000]) {
    it(`terminal interativo: a tela final é a versão formatada (pedaços de ${chunk})`, () => {
      const expected: string[] = [];
      renderAll(SAMPLE, { isTTY: false, columns: 70, write: text => expected.push(plain(text)) }, 1000);

      const terminal = new FakeTerminal(70);
      terminal.write("cabeçalho\n");
      renderAll(SAMPLE, { isTTY: true, columns: 70, write: text => terminal.write(text) }, chunk);

      assert.equal(terminal.screen.trimEnd(), `cabeçalho\n${expected.join("").trimEnd()}`);
    });
  }

  for (const chunk of [1, 6, 1000]) {
    it(`margem à esquerda em todas as linhas, inclusive ao vivo (pedaços de ${chunk})`, () => {
      const text = SAMPLE + "\n" + "palavra ".repeat(20);
      const expected: string[] = [];
      renderAll(text, { isTTY: false, columns: 50, write: part => expected.push(plain(part)) }, 1000, "  ");

      const lines = expected.join("").trimEnd().split("\n");
      assert.ok(lines.every(line => line === "" || line.startsWith("  ")), lines.join("\n"));
      assert.ok(lines.every(line => displayWidth(line) <= 50), lines.join("\n"));

      const terminal = new FakeTerminal(50);
      renderAll(text, { isTTY: true, columns: 50, write: part => terminal.write(part) }, chunk, "  ");
      const wrapped = lines.flatMap(line => displayWidth(line) > 50 ? [line.slice(0, 50), line.slice(50)] : [line]).join("\n");
      assert.equal(terminal.screen.trimEnd(), wrapped);
    });
  }

  it("tabela no fim da resposta e linha longa que quebra no terminal são redesenhadas", () => {
    const text = "x".repeat(150) + "\n| a | b |\n|---|---|\n| 1 | 2 |";
    const expected: string[] = [];
    renderAll(text, { isTTY: false, columns: 40, write: part => expected.push(plain(part)) }, 1000);

    const terminal = new FakeTerminal(40);
    renderAll(text, { isTTY: true, columns: 40, write: part => terminal.write(part) }, 9);

    const wrapped = expected.join("").trimEnd().split("\n").flatMap(line =>
      line.length > 40 ? line.match(/.{1,40}/g)! : [line]
    ).join("\n");
    assert.equal(terminal.screen.trimEnd(), wrapped);
  });
});

describe("redesenho do Markdown não apaga linhas que não são da resposta", () => {
  const cp = (...codes: number[]) => String.fromCodePoint(...codes);

  // Quanto o redesenho sobe (\x1b[nA) ao terminar uma linha crua de 300 "caracteres".
  function upMoves(line: string, columns = 80): number[] {
    const writes: string[] = [];
    const markdown = new MarkdownStream({ isTTY: true, columns, write: text => writes.push(text) }, unicode);
    markdown.write(line);
    markdown.write("\n");
    return [...writes.join("").matchAll(/\x1b\[(\d+)A/g)].map(match => Number(match[1]));
  }

  // Linhas que a linha crua ocupa de verdade num terminal (largura real de cada caractere).
  const realUp = (columns: number) => Math.floor((columns - 1) / 80);

  it("marcas combinantes (largura 0) e emoji de apresentação texto (largura 1) não fazem subir demais", () => {
    // a + U+20DD (círculo combinante, largura 0): 300 colunas reais, 4 linhas, sobe no máximo 3.
    for (const up of upMoves(`a${cp(0x20dd)}`.repeat(300))) {
      assert.ok(up <= realUp(300), `subiu ${up}`);
    }

    // U+1F321 (termômetro): a maioria dos terminais desenha com 1 coluna.
    for (const up of upMoves(cp(0x1f321).repeat(300))) {
      assert.ok(up <= realUp(300), `subiu ${up}`);
    }
  });

  it("CJK continua contando 2 colunas (largo em todos os terminais)", () => {
    assert.deepEqual(upMoves("語".repeat(300)), [realUp(600)]);
  });
});

describe("segunda revisão: emoji compostos no redesenho", () => {
  const cp = (...codes: number[]) => String.fromCodePoint(...codes);

  it("tom de pele e emoji depois de ZWJ não contam: a altura mínima nunca passa da real", async () => {
    const { minimumWidth } = await import("../src/cli/markdown.js");
    // Num terminal que junta as sequências: 👍🏻 ocupa 2 colunas; a família ZWJ, 2.
    const thumbs = cp(0x1f44d, 0x1f3fb);
    const family = cp(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);

    assert.ok(minimumWidth(thumbs.repeat(60)) <= 120, String(minimumWidth(thumbs.repeat(60))));
    assert.ok(minimumWidth(family.repeat(30)) <= 60, String(minimumWidth(family.repeat(30))));
    assert.equal(minimumWidth("abc"), 3);
    assert.equal(minimumWidth("語"), 2);
  });
});
