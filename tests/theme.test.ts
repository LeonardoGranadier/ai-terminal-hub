import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { box, plural, prefersAscii, statusLine, symbolsFor, truncate, truncateStart } from "../src/cli/theme.js";
import { formatHeader, workspaceLine } from "../src/cli/renderer.js";
import { displayWidth } from "../src/cli/input-reflow.js";
import { currentBranch } from "../src/workspace/git-head.js";

const ANSI = /\x1b\[[0-9;]*m/g;
const plain = (text: string) => text.replace(ANSI, "");
const unicode = symbolsFor(false);
const ascii = symbolsFor(true);

describe("tema da interface", () => {
  it("caixa do tamanho do conteúdo, com as bordas alinhadas mesmo com acentos e emoji", () => {
    const lines = plain(box(["ação concluída", "🔒 ok", "abc"], { title: "AI Hub", columns: 80, sym: unicode })).split("\n");

    assert.equal(lines.length, 5);
    assert.match(lines[0], /^╭─ AI Hub ─+╮$/);
    assert.match(lines[4], /^╰─+╯$/);

    const widths = new Set(lines.map(displayWidth));
    assert.equal(widths.size, 1, lines.join("\n"));
    assert.equal(lines[1], "│ ação concluída │");
  });

  it("linhas longas são cortadas na largura do terminal", () => {
    const lines = plain(box(["x".repeat(200)], { columns: 30, sym: unicode })).split("\n");

    assert.ok(lines.every(line => displayWidth(line) <= 30), lines.join("\n"));
    assert.match(lines[1], /x…\s│$/);
  });

  it("versão ASCII para terminais sem desenho de caixa", () => {
    const text = plain(box(["oi"], { title: "T", columns: 40, sym: ascii }));
    assert.equal(text, "+- T -+\n| oi  |\n+-----+");
    assert.ok(!/[╭╮╰╯─│…·]/.test(text));
    assert.equal(truncate("abcdefgh", 6, ascii), "abc...");

    assert.equal(prefersAscii({ AI_HUB_ASCII: "1" }, "linux"), true);
    assert.equal(prefersAscii({ TERM: "dumb" }, "linux"), true);
    assert.equal(prefersAscii({}, "win32"), true);
    assert.equal(prefersAscii({ WT_SESSION: "x" }, "win32"), false);
    assert.equal(prefersAscii({ TERM: "xterm-256color" }, "linux"), false);
    assert.equal(prefersAscii({ AI_HUB_ASCII: "0" }, "win32"), false, "força o Unicode");
    assert.equal(prefersAscii({ AI_HUB_ASCII: "0", TERM: "dumb" }, "linux"), false);
  });

  it("corte por colunas: caracteres largos não estouram a largura", () => {
    assert.equal(truncate("日本語テキスト", 7, unicode), "日本語…");
    assert.equal(displayWidth(truncate("日本語テキスト", 7, unicode)), 7);
    assert.equal(truncate("curto", 10, unicode), "curto");
  });

  it("linha de status e plural", () => {
    const text = plain(statusLine(["agente", "", "modelo", "2 etapas"], 40, unicode));
    assert.equal(text, `${"─".repeat(40)}\n agente · modelo · 2 etapas`);

    // Sem espaço, quebra por palavras e a continuação fica alinhada.
    const narrow = plain(statusLine(["agente", "modelo", "2 etapas"], 20, unicode));
    assert.equal(narrow, `${"─".repeat(20)}\n agente · modelo · 2\n etapas`);

    assert.equal(plural(1, "etapa"), "1 etapa");
    assert.equal(plural(3, "etapa"), "3 etapas");
    assert.equal(plural(1200, "ferramenta"), "1.200 ferramentas");
  });

  it("cabeçalho: uma linha por grupo, sem grupos vazios entre separadores", () => {
    const text = plain(formatHeader("AI Hub 1.1.0", [["~/loja", "main"], ["DeepSeek x", "", "/help"]], 80));
    assert.match(text, /│ ~\/loja · main\s+│/);
    assert.match(text, /│ DeepSeek x · \/help\s+│/);
  });

  it("caminho longo cede pelo começo e o branch continua visível", () => {
    assert.equal(truncateStart("/muito/longo/projetos/loja", 15, unicode), "…/projetos/loja");

    const root = "/srv/" + "pasta-comprida/".repeat(10) + "loja";
    const text = plain(formatHeader("AI Hub", [workspaceLine(root, "main", 60)], 60));
    assert.match(text, /│ …[^\n]*\/loja · main │/);
    assert.ok(text.split("\n").every(line => displayWidth(line) <= 60));
  });
});

describe("branch atual sem rodar o git", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ai-hub-head-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("lê o branch do .git/HEAD, inclusive de uma subpasta do repositório", () => {
    mkdirSync(join(dir, ".git"));
    mkdirSync(join(dir, "app", "src"), { recursive: true });
    writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/feature/login\n");

    assert.equal(currentBranch(dir), "feature/login");
    assert.equal(currentBranch(join(dir, "app", "src")), "feature/login");
  });

  it("HEAD destacado mostra o commit curto; fora de repositório, null", () => {
    mkdirSync(join(dir, ".git"));
    writeFileSync(join(dir, ".git", "HEAD"), "3f2a9c1d0e8b7a6f5e4d3c2b1a0f9e8d7c6b5a49\n");
    assert.equal(currentBranch(dir), "3f2a9c1");

    writeFileSync(join(dir, ".git", "HEAD"), "lixo\n");
    assert.equal(currentBranch(dir), null);
  });

  it("worktree (.git é um arquivo gitdir) e nome de branch com escape não mexe no terminal", () => {
    const real = join(dir, "real-gitdir");
    mkdirSync(real);
    writeFileSync(join(real, "HEAD"), "ref: refs/heads/x\u001b[2Jy\n");
    mkdirSync(join(dir, "wt"));
    writeFileSync(join(dir, "wt", ".git"), "gitdir: ../real-gitdir\n");

    const branch = currentBranch(join(dir, "wt"));
    assert.ok(branch && !branch.includes("\u001b"), String(branch));
    assert.match(String(branch), /^x.*y$/);
  });
});

describe("branch: .git hostil não trava a abertura", () => {
  it("FIFO no lugar do .git ou do HEAD é ignorado (sem bloquear)", async () => {
    if (process.platform === "win32") {
      return;
    }

    const { execFileSync } = await import("node:child_process");
    const dir = mkdtempSync(join(tmpdir(), "ai-hub-fifo-"));

    try {
      execFileSync("mkfifo", [join(dir, ".git")]);
      const started = Date.now();
      assert.equal(currentBranch(dir), null);
      assert.ok(Date.now() - started < 1000);

      const repo = join(dir, "repo");
      mkdirSync(join(repo, ".git"), { recursive: true });
      execFileSync("mkfifo", [join(repo, ".git", "HEAD")]);
      assert.equal(currentBranch(repo), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
