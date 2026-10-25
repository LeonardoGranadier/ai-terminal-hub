import assert from "node:assert/strict";
import chalk from "chalk";
import { after, before, describe, it } from "node:test";
import { InputBox } from "../src/cli/input-box.js";
import { displayWidth } from "../src/cli/input-reflow.js";
import { formatSplash, logo } from "../src/cli/splash.js";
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

describe("abertura com o logo", () => {
  it("logo AI HUB em pixels, versão e comandos, centralizados", () => {
    const lines = plain(formatSplash({ version: "1.1.0", note: "conversa #3 retomada" }, 80, false)).split("\n");
    const art = logo(false);

    assert.match(lines[2], /██▄▄██ +██ +██▄▄██ ██ {2}██ ██▄▄█▀/);
    assert.ok(lines[1].search(/\S/) >= Math.floor((80 - art.width) / 2) - 2, "centralizado");
    assert.ok(lines.some(line => /v1\.1\.0$/.test(line)));
    assert.ok(lines.some(line => /\/new +nova conversa/.test(line)));
    assert.match(lines.at(-1)!, /^\s+conversa #3 retomada$/);
  });

  it("ASCII e terminal estreito não quebram", () => {
    const text = plain(formatSplash({ version: "1.1.0", note: "" }, 20, true));
    assert.ok(!/[▄▀█]/.test(text));
    assert.match(text, /\|__\|/);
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
