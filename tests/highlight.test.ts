import assert from "node:assert/strict";
import chalk from "chalk";
import { after, before, describe, it } from "node:test";
import { highlightLine, languageOf } from "../src/cli/highlight.js";

const ANSI = /\x1b\[[0-9;]*m/g;
const plain = (text: string) => text.replace(ANSI, "");

describe("realce de sintaxe nos blocos de código", () => {
  let level: typeof chalk.level;

  before(() => {
    level = chalk.level;
    chalk.level = 3;
  });

  after(() => {
    chalk.level = level;
  });

  const run = (lines: string[], lang: string) => {
    const state = { inBlockComment: false };
    return lines.map(line => highlightLine(line, languageOf(lang), state));
  };

  it("só acrescenta cores: o texto visível é exatamente o mesmo, para qualquer entrada", () => {
    const samples = [
      "const x = \"a // não é comentário\" + 'b\\'c' + `d${1}`; // fim",
      "def f(n): return n * 2  # dobra",
      "SELECT nome FROM clientes WHERE id = 42 -- só um",
      "echo \"$HOME\" # comentário",
      "/* abre", "continua */ int y = 0x1F;",
      "texto com \\x1b[2J escapado e ünïcödé 日本",
      "\"string sem fim \\",
      "", "   ", "a\"b'c`d"
    ];

    for (const lang of ["js", "py", "sql", "sh", "c", "json", "css", "desconhecida", ""]) {
      const output = run(samples, lang);
      assert.deepEqual(output.map(plain), samples, lang);
    }
  });

  it("palavras-chave, textos, números e comentários com cores diferentes; nada dentro de textos vira palavra-chave", () => {
    const [line] = run(["const total = \"const\" + 42; // soma"], "ts");

    assert.match(line, /\x1b\[38;2;199;146;234mconst\x1b\[39m/, "palavra-chave");
    assert.match(line, /\x1b\[38;2;166;227;161m"const"\x1b\[39m/, "texto inteiro numa cor, sem realçar o const de dentro");
    assert.match(line, /\x1b\[38;2;250;179;135m42\x1b\[39m/, "número");
    assert.match(line, /\x1b\[90m\x1b\[3m\/\/ soma/, "comentário");
  });

  it("comentário de bloco continua nas linhas seguintes; SQL sem diferenciar maiúsculas", () => {
    const [first, second, third] = run(["x = 1 /* começa", "meio", "fim */ y"], "js");
    assert.match(first, /\x1b\[90m\x1b\[3m\/\* começa/);
    assert.match(second, /\x1b\[90m\x1b\[3mmeio/);
    assert.match(third, /\x1b\[90m\x1b\[3mfim \*\//);

    const [sql] = run(["select * from t"], "SQL");
    assert.match(sql, /\x1b\[38;2;199;146;234mselect/);
  });

  it("linguagem desconhecida: uma cor só, como antes", () => {
    assert.equal(languageOf("brainfuck"), null);
    assert.equal(run(["+++>"], "brainfuck")[0], chalk.hex("#e5c07b")("+++>"));
    assert.ok(languageOf("TypeScript") && languageOf("bash") && languageOf("rust"));
  });
});
