import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatPanel } from "../src/cli/approval-view.js";
import { HELP_SECTIONS } from "../src/cli/commands.js";
import { displayWidth } from "../src/cli/input-reflow.js";
import { formatCosts, formatHelp, formatStats, formatUsage } from "../src/cli/reports.js";
import { limitUse } from "../src/cli/spend-command.js";
import { symbolsFor } from "../src/cli/theme.js";

const ANSI = /\x1b\[[0-9;]*m/g;
const plain = (text: string) => text.replace(ANSI, "");
const aligned = (text: string) => new Set(plain(text).split("\n").map(displayWidth)).size === 1;

describe("telas de ajuda e consumo", () => {
  it("/help: todos os comandos, agrupados, com a descrição alinhada", () => {
    const text = plain(formatHelp(100));

    assert.ok(aligned(text), text);
    assert.match(text, /^╭─ Ajuda ─+╮$/m);

    for (const section of HELP_SECTIONS) {
      assert.match(text, new RegExp(`│ ${section.title}\\s+│`));

      for (const [command, description] of section.commands) {
        assert.ok(text.includes(command) && text.includes(description), command);
      }
    }

    // Descrições começam na mesma coluna.
    const starts = ["Listar provedores", "Nova conversa", "Sair"].map(word =>
      text.split("\n").find(line => line.includes(word))!.indexOf(word)
    );
    assert.equal(new Set(starts).size, 1);
  });

  it("/stats: resumo, tabelas por provedor e por modelo, ou aviso sem consumo", () => {
    const global = { sessions: 3, requests: 12, input_tokens: 1500, output_tokens: 300, total_tokens: 1800 };
    const text = plain(formatStats(global, [
      { provider: "deepseek", requests: 12, input_tokens: 1500, output_tokens: 300, total_tokens: 1800 }
    ], [
      { provider: "deepseek", model: "deepseek-flash", requests: 12, input_tokens: 1500, output_tokens: 300, total_tokens: 1800 }
    ], 80));

    assert.ok(aligned(text), text);
    assert.match(text, /│ Conversas\s+3\s+│/);
    assert.match(text, /│ Total\s+1\.800 tokens\s+│/);
    assert.match(text, /│ provedor\s+requisições\s+tokens\s+│/);
    assert.match(text, /│ deepseek\/deepseek-flash\s+12\s+1\.800\s+│/);

    const empty = plain(formatStats({ ...global, requests: 0 }, [], [], 80));
    assert.match(empty, /Nenhum consumo registrado/);
  });

  it("/usage e /costs, com avisos de métricas incompletas e modelo sem preço", () => {
    const usage = {
      requests: 3, measured_requests: 2, input_tokens: 1000, output_tokens: 50,
      total_tokens: 1050, cached_input_tokens: 800, cache_write_tokens: 0
    };
    const text = plain(formatUsage(7, "DeepSeek deepseek-flash", usage, 80));
    assert.match(text, /^╭─ Consumo da conversa #7 ─+╮$/m);
    assert.match(text, /│ Entrada\s+1\.000 tokens \(80% do cache\)/);
    assert.match(text, /não possuem métricas completas/);

    const priced = { provider: "deepseek", model: "deepseek-flash", inputTokens: 1_000_000, outputTokens: 0 };
    const unpriced = { provider: "deepseek", model: "sem-preco", inputTokens: 10, outputTokens: 1 };
    const costs = plain(formatCosts(7, [priced, unpriced], false, 80) ?? "");
    assert.ok(aligned(costs), costs);
    assert.match(costs, /│ Total\s+US\$ 0\.300000\s+│/);
    assert.match(costs, /deepseek\/sem-preco\s+10\s+1\s+sem preço/);
    assert.match(costs, /Fora do total, sem preço configurado: deepseek\/sem-preco\./);

    assert.equal(formatCosts(7, [unpriced], false, 80), null);
  });

  it("barra de uso do limite, cheia no máximo, e versão ASCII", () => {
    assert.equal(limitUse("diário", 0.25, 1, false), "███░░░░░░░ 25% de US$ 1.00 (limite diário)");
    assert.equal(limitUse("mensal", 30, 10, false), "██████████ 300% de US$ 10.00 (limite mensal)");
    assert.equal(limitUse("diário", 0.5, 1, true), "#####----- 50% de US$ 1.00 (limite diário)");
    assert.equal(limitUse("diário", 1, undefined, false), "");
  });

  it("linha de largura total ignora a coluna da esquerda", () => {
    const panel = plain(formatPanel({
      title: "T",
      rows: [{ gutter: "Rótulo", text: "valor" }, { text: "tabela inteira", span: true }]
    }, 60, symbolsFor(false)));

    assert.match(panel, /│ Rótulo valor\s+│/);
    assert.match(panel, /│ tabela inteira\s+│/);
    assert.ok(aligned(panel), panel);
  });
});
