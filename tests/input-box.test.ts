import assert from "node:assert/strict";
import chalk from "chalk";
import { after, before, describe, it } from "node:test";
import { InputBox } from "../src/cli/input-box.js";
import { displayWidth } from "../src/cli/input-reflow.js";
import { formatSplash } from "../src/cli/splash.js";
import { mascot } from "../src/cli/mascot.js";
import { symbolsFor } from "../src/cli/theme.js";

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const plain = (text: string) => text.replace(ANSI, "");
const unicode = symbolsFor(false);

const info = {
  mode: "agent" as const,
  model: "DeepSeek deepseek-flash",
  version: "1.1.0",
  workspace: "~/loja",
  branch: "main",
  spend: "hoje US$ 0.12 de US$ 5.00"
};

describe("abertura com o Hubi, o logo e as informações", () => {
  const splash = {
    version: "1.1.0",
    info: [
      "DeepSeek deepseek-flash · agente",
      { text: "/home/ana/projetos/clientes/loja-virtual · main", keepEnd: true as const },
      "conversa #3 retomada",
      ""
    ]
  };

  it("largo: Hubi à esquerda, logo, versão e informações à direita, comandos em duas colunas", () => {
    const lines = formatSplash(splash, 100, true).map(plain);
    const logoRow = lines.findIndex(line => /\|__\| +\| +\|__\|/.test(line));
    const commandRow = lines.findIndex(line => /\/new +nova conversa/.test(line));
    const logoColumn = lines[logoRow].indexOf("|__|");

    assert.ok(logoRow >= 0 && logoRow <= 3 && /^\s+\|/.test(lines[logoRow]), "o logo começa na altura do Hubi");
    assert.equal(lines[commandRow].indexOf("/new"), logoColumn, "comandos alinhados com o logo");
    assert.match(lines[commandRow], /\/new +nova conversa +\/mode +agente ou chat/, "duas colunas");
    assert.ok(lines.some(line => line.indexOf("DeepSeek deepseek-flash · agente") === logoColumn));
    assert.ok(lines.some(line => line.includes("conversa #3 retomada")));
    assert.ok(lines.every(line => displayWidth(line) <= 100));

    // Centralizado: sobra o mesmo espaço dos dois lados (com folga de uma coluna).
    const widest = Math.max(...lines.map(line => displayWidth(line)));
    const left = Math.min(...lines.filter(Boolean).map(line => line.search(/\S/)));
    assert.ok(Math.abs(left - (100 - widest)) <= 1, `${left} x ${100 - widest}`);
  });

  it("caminho longo cede pelo começo; texto comum, pelo fim; o rótulo fica inteiro", () => {
    const lines = formatSplash(splash, 60, true).map(plain);
    assert.ok(lines.some(line => /(…|\.\.\.)\S*loja-virtual · main$/.test(line)), lines.join("\n"));

    const labeled = formatSplash({
      version: "1.0.0",
      info: ["modelo", { label: "política: ", text: `/var/folders/${"x".repeat(80)}/politica.json`, keepEnd: true }]
    }, 70, true).map(plain);
    assert.ok(labeled.some(line => /política: \.\.\.x+\/politica\.json$/.test(line)), labeled.join("\n"));
  });

  it("estreito: tudo empilhado e centralizado; sem espaço para o logo, o nome em texto", () => {
    // O logo ASCII tem 25 colunas: em 34, não cabe ao lado do Hubi, mas cabe sozinho.
    const narrow = formatSplash(splash, 34, true).map(plain);
    const text = narrow.join("\n");
    assert.ok(text.indexOf("o   o") < text.indexOf("|__|"), text);
    assert.ok(narrow.every(line => displayWidth(line) <= 34), text);

    const tiny = formatSplash(splash, 20, true).map(plain).join("\n");
    assert.match(tiny, /AI HUB v1\.1\.0/);
    assert.ok(!tiny.includes("|__|"));
  });
});

describe("Hubi", () => {
  let level: typeof chalk.level;

  before(() => {
    level = chalk.level;
  });

  after(() => {
    chalk.level = level;
  });

  it("pixel art colorida: 8 linhas de 16 colunas, dois pixels por caractere", () => {
    chalk.level = 3;
    const art = mascot(false);

    assert.equal(art.length, 8);
    assert.ok(art.every(line => displayWidth(line) === 16), art.map(plain).join("\n"));
    assert.match(art.join(""), /\x1b\[38;2;34;211;238m/, "olhos ciano");
    assert.match(art.join(""), /\x1b\[48;2;/, "pixel de baixo na cor de fundo");
  });

  it("sem cores ou no modo ASCII, a versão em texto", () => {
    chalk.level = 0;
    assert.match(mascot(false).join("\n"), /\| o {3}o \|/);
    chalk.level = 3;
    assert.ok(!/[▀▄]/.test(mascot(true).join("")));
  });
});

describe("caixa de entrada", () => {
  let level: typeof chalk.level;

  before(() => {
    level = chalk.level;
    chalk.level = 3;
  });

  after(() => {
    chalk.level = level;
  });

  function setup(isTTY = true, columns = 80) {
    const writes: string[] = [];
    const out = { isTTY, columns, write: (text: string) => writes.push(text) };
    return { writes, out, box: new InputBox(out, unicode, false) };
  }

  it("só num terminal interativo com cores e fora do ASCII", () => {
    assert.equal(setup(true).box.enabled, true);
    assert.equal(setup(false).box.enabled, false);
    assert.equal(new InputBox({ isTTY: true, write: () => 0 }, symbolsFor(true), true).enabled, false);
  });

  it("barra com versão, pasta, gasto, modelo e selo do modo, na largura do terminal", () => {
    const { writes, box } = setup(true, 100);
    const prompt = box.open(info);
    const [, bar, pad] = writes.join("").split("\n");

    assert.equal(displayWidth(bar), 100, plain(bar));
    assert.match(plain(bar), /^ ai hub v1\.1\.0 {2}~\/loja · main {2}hoje US\$ 0\.12 de US\$ 5\.00 +DeepSeek deepseek-flash {2} AGENTE  $/);
    assert.equal(plain(pad), "▌");
    assert.match(pad, /\x1b\[48;2;/, "fundo da caixa");
    assert.equal(plain(prompt), "▌ > ");
    assert.ok(prompt.endsWith("\x1b[K"), "o prompt pinta a linha inteira");
  });

  it("barra estreita corta o texto da esquerda e mantém o selo", () => {
    const { writes, box } = setup(true, 50);
    box.open({ ...info, mode: "chat" });
    const bar = writes.join("").split("\n")[1];

    assert.equal(displayWidth(bar), 50);
    assert.match(plain(bar), /… +DeepSeek deepseek-flash {2} CHAT  $/);
  });

  it("com a caixa aberta, zera o fundo antes de apagar a tela; fechada, não mexe", () => {
    const { writes, box } = setup();
    const written: unknown[] = [];
    const wrapped = box.wrapOutput({ columns: 80, write: (chunk: unknown) => written.push(chunk) });

    wrapped.write("a\x1b[0Jb");
    box.open(info);
    wrapped.write("\x1b[1G\x1b[0J> texto");
    box.dismiss("▌ > ", "");
    wrapped.write("\x1b[0J");

    assert.deepEqual(written, ["a\x1b[0Jb", "\x1b[1G\x1b[0m\x1b[0J> texto", "\x1b[0J"]);
    assert.equal(wrapped.columns, 80);
    assert.ok(writes.length > 0);
  });

  it("depois do Enter apaga barra e caixa e mostra a mensagem (escapada) no histórico", () => {
    const { writes, box } = setup(true, 40);
    const prompt = box.open(info);
    writes.length = 0;

    box.submit(prompt, "x".repeat(50) + "\u001b[2J", "agent");
    const text = writes.join("");

    // 4 colunas do prompt + 56 de texto = 2 linhas; mais a barra e a borda de cima.
    assert.match(text, /\x1b\[4F\x1b\[0J/);
    assert.match(plain(text), /▌ x{50}\\x1b\[2J\n$/);
  });
});

describe("fundo do terminal", () => {
  let level: typeof chalk.level;

  before(() => {
    level = chalk.level;
    chalk.level = 3;
  });

  after(() => {
    chalk.level = level;
  });

  it("só num terminal interativo com cores, fora do ASCII e sem AI_HUB_TERMINAL_BG=0", async () => {
    const { wantsTerminalBackground } = await import("../src/cli/terminal-theme.js");
    const tty = { isTTY: true, write: () => 0 };

    assert.equal(wantsTerminalBackground(tty, false, {}), true);
    assert.equal(wantsTerminalBackground({ ...tty, isTTY: false }, false, {}), false);
    assert.equal(wantsTerminalBackground(tty, true, {}), false);
    assert.equal(wantsTerminalBackground(tty, false, { AI_HUB_TERMINAL_BG: "0" }), false);
  });

  it("pinta o fundo pela saída: toda volta ao fundo padrão volta para o tema; ao sair, restaura", async () => {
    const { applyTerminalBackground, backgroundCode, TERMINAL_BG } = await import("../src/cli/terminal-theme.js");
    const writes: string[] = [];
    const out = { write: (chunk: unknown) => (writes.push(String(chunk)), true) };
    let exitHandler: (() => void) | null = null;
    const bg = backgroundCode(TERMINAL_BG);

    const restore = applyTerminalBackground(out, handler => {
      exitHandler = handler;
    });

    assert.deepEqual(writes, [`\x1b]11;${TERMINAL_BG}\x07${bg}`], "OSC 11 e o fundo ativo");

    out.write(`${chalk.red("erro")} texto \x1b[0m fim \x1b[48;2;1;2;3mcaixa\x1b[49m`);
    assert.equal(writes[1], `\x1b[31merro\x1b[39m texto \x1b[0m${bg} fim \x1b[48;2;1;2;3mcaixa${bg}`);

    restore();
    exitHandler!();
    assert.deepEqual(writes.slice(2), ["\x1b[0m\x1b[0J\x1b]111\x07"], "restaura uma vez só");

    out.write("\x1b[0m");
    assert.equal(writes.at(-1), "\x1b[0m", "depois de restaurar, a saída volta ao normal");
  });
});
