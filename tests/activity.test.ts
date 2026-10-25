import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Activity, hubiFace, toolResultDetail } from "../src/cli/activity.js";

const ANSI = /\x1b\[[0-9;]*m/g;

function fakeOutput(isTTY: boolean) {
  const writes: string[] = [];
  return {
    writes,
    out: { isTTY, columns: 80, write: (text: string) => writes.push(text.replace(ANSI, "")) },
    // O que fica visível: cada \r\x1b[2K apaga a linha atual.
    get screen() {
      return writes.join("").split("\n").map(line => line.split("\r\x1b[2K").at(-1)).join("\n");
    }
  };
}

describe("linha viva (spinner e ações)", () => {
  it("terminal: spinner com o Hubi some na próxima saída, sem deixar resto", () => {
    let clock = 0;
    const term = fakeOutput(true);
    const activity = new Activity(term.out, false, () => clock);

    activity.think();
    assert.match(term.writes.join(""), /⠋ \[•_•\] pensando…/);

    clock = 3_000;
    activity.flush();
    assert.equal(term.screen, "");
  });

  it("terminal: ◐ vira ● com o resumo; com saída no meio, a ação fica fixada", () => {
    const term = fakeOutput(true);
    const activity = new Activity(term.out, false);

    activity.toolStart("Lendo src/auth.js");
    assert.match(term.screen, /◐ Lendo src\/auth\.js$/);
    activity.toolEnd(true, "84 linhas");
    assert.equal(term.screen, "  ● Lendo src/auth.js  84 linhas\n");

    activity.toolStart("Propondo alteração em a.ts");
    activity.flush(); // aprovação mostrada no meio
    term.out.write("diff...\n");
    activity.toolEnd(false);
    assert.match(term.screen, /● Propondo alteração em a\.ts\ndiff\.\.\.\n$/);
  });

  it("ação longa é cortada numa linha só (a reescrita não alcança linhas quebradas)", () => {
    const term = fakeOutput(true);
    const activity = new Activity(term.out, false);

    activity.toolStart(`Lendo ${"pasta/".repeat(40)}arquivo.ts`);
    activity.toolEnd(true);
    assert.ok(term.screen.trimEnd().length <= 80, term.screen);
    assert.match(term.screen, /…/);
  });

  it("fora do terminal (pipe, testes): sem animação nem escapes, uma linha por ação", () => {
    const pipe = fakeOutput(false);
    const activity = new Activity(pipe.out, false);

    activity.think();
    activity.toolStart("Lendo a.ts");
    activity.toolEnd(true, "3 linhas");
    activity.flush();

    assert.equal(pipe.writes.join(""), "  ● Lendo a.ts\n");
  });

  it("ASCII: spinner, rosto e marcadores sem caracteres especiais", () => {
    const term = fakeOutput(true);
    const activity = new Activity(term.out, true);

    activity.think();
    activity.toolStart("Lendo a.ts");
    activity.toolEnd(true);

    const text = term.writes.join("");
    assert.match(text, /\| \[o_o\] pensando\.\.\./);
    assert.match(term.screen, /^ {2}\* Lendo a\.ts\n$/);
    assert.ok(!/[⠋◐●•…]/.test(text));
  });

  it("rostos do Hubi", () => {
    assert.equal(hubiFace("done", false), "[^_^]");
    assert.equal(hubiFace("error", true), "[x_x]");
  });
});

describe("resumo do resultado das ferramentas", () => {
  it("conta na própria saída: linhas lidas, resultados e arquivos", () => {
    assert.equal(toolResultDetail("read_file", "    1  a\n    2  \n    3  b\n[mais 10 linhas]", 20), "3 linhas");
    assert.equal(toolResultDetail("search_code", "src/a.ts:4: x\nsrc/b.ts:10: y", 350), "2 resultados · 0.3s");
    assert.equal(toolResultDetail("search_code", "(nenhum resultado)", 5), "nenhum resultado");
    assert.equal(toolResultDetail("list_files", "a.ts\nsrc/b.ts\n[lista limitada a 500 arquivos]", 5), "2 arquivos");
    assert.equal(toolResultDetail("list_files", "(nenhum arquivo)", 5), "0 arquivos");
    assert.equal(toolResultDetail("git_status", "## main", 50), "");
  });
});
