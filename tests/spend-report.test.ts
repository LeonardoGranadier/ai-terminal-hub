import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

process.env.AI_HUB_DB_PATH = ":memory:";

const { csvField, formatTable, groupSpend, localDay, parseAuditLine, parseLedgerTimestamp, sumSpend } = await import("../src/core/spend-report.js");
const { auditFiles, formatSpendReport, parseSpendReportArgs, readAuditSpend, spendCsv } = await import("../src/cli/spend-report.js");
const { spendReport } = await import("../src/cli/spend-command.js");
const { recordSpend, spendEntriesSince } = await import("../src/database/spend.js");
const { AuditLog } = await import("../src/core/audit.js");

// Horário local: os relatórios agrupam por dia e mês locais.
const at = (day: number, hour = 12) => new Date(2026, 9, day, hour);

function modelCall(user: string, ts: Date, model: string, costUsd: number | null): string {
  return JSON.stringify({
    ts: ts.toISOString(), event: "model_call", session: "s", user, host: "h", workspace: "/w", version: "1",
    provider: "deepseek", model, inputTokens: 1000, outputTokens: 100, costUsd
  });
}

describe("relatório de gastos", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ai-hub-spend-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("linha de auditoria: só model_call no formato certo vira gasto", () => {
    const parsed = parseAuditLine(modelCall("ana", at(20), "deepseek-flash", 0.5));
    assert.equal(parsed.kind, "entry");
    assert.equal(parsed.kind === "entry" && parsed.entry.user, "ana");

    assert.equal(parseAuditLine(modelCall("ana", at(20), "m", null)).kind, "entry");
    assert.equal(parseAuditLine(JSON.stringify({ event: "task_end", estimatedCostUsd: 1 })).kind, "other");

    for (const line of [
      "não é json",
      "[1,2]",
      JSON.stringify({ event: "model_call", ts: "ontem", user: "a", provider: "p", model: "m", inputTokens: 1, outputTokens: 1, costUsd: 1 }),
      JSON.stringify({ event: "model_call", ts: at(1).toISOString(), user: "a", provider: "p", model: "m", inputTokens: -1, outputTokens: 1, costUsd: 1 }),
      JSON.stringify({ event: "model_call", ts: at(1).toISOString(), user: "a", provider: "p", model: "m", inputTokens: 1, outputTokens: 1, costUsd: "1" })
    ]) {
      assert.equal(parseAuditLine(line).kind, "invalid", line);
    }
  });

  it("soma e agrupa, com chamadas sem preço fora do custo", () => {
    const entries = [
      { at: at(20), provider: "p", model: "b", inputTokens: 10, outputTokens: 1, costUsd: 0.25 },
      { at: at(21), provider: "p", model: "a", inputTokens: 5, outputTokens: 2, costUsd: null },
      { at: at(21), provider: "p", model: "b", inputTokens: 1, outputTokens: 1, costUsd: 0.5 }
    ];

    assert.deepEqual(sumSpend(entries), { calls: 3, inputTokens: 16, outputTokens: 4, costUsd: 0.75, unpricedCalls: 1 });
    assert.deepEqual(groupSpend(entries, entry => entry.model).map(([name, totals]) => [name, totals.calls]), [["a", 1], ["b", 2]]);
    assert.equal(localDay(at(5, 0)), "2026-10-05");
    assert.equal(parseLedgerTimestamp("2026-10-25 10:54:40").toISOString(), "2026-10-25T10:54:40.000Z");
  });

  it("nomes vindos dos arquivos não mexem no terminal nem viram fórmula", () => {
    const table = formatTable(["usuário"], [["ana\u001b[2J\nfalso"]]);
    assert.ok(!table.includes("\u001b"));
    assert.equal(table.split("\n").length, 2);

    assert.equal(csvField("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
    assert.equal(csvField("-1"), "\"'-1\"");
    assert.equal(csvField(-1), "\"-1\"");
    assert.ok(!csvField("a\u001bb").includes("\u001b"));
  });

  it("argumentos: datas válidas, período em ordem e pelo menos um caminho", () => {
    assert.deepEqual(parseSpendReportArgs(["a.jsonl", "--from", "2026-10-01", "--csv"]), {
      paths: ["a.jsonl"], csv: true, from: "2026-10-01"
    });
    assert.match(parseSpendReportArgs([]) as string, /pelo menos um/);
    assert.match(parseSpendReportArgs(["a", "--from", "2026-02-30"]) as string, /AAAA-MM-DD/);
    assert.match(parseSpendReportArgs(["a", "--to"]) as string, /AAAA-MM-DD/);
    assert.match(parseSpendReportArgs(["a", "--from", "2026-10-02", "--to", "2026-10-01"]) as string, /anterior/);
    assert.match(parseSpendReportArgs(["a", "--user", "x"]) as string, /desconhecida/);
  });

  it("lê pastas e arquivos, filtra o período e soma por usuário, dia e modelo", async () => {
    const logs = join(dir, "logs");
    mkdirSync(logs);
    writeFileSync(join(logs, "ana.jsonl"), [
      modelCall("ana", at(20), "deepseek-flash", 0.25),
      modelCall("ana", at(21), "deepseek-flash", 0.5),
      JSON.stringify({ ts: at(21).toISOString(), event: "task_end" }),
      "linha quebrada",
      ""
    ].join("\n"));
    writeFileSync(join(logs, "bia.jsonl"), modelCall("bia", at(21), "deepseek-v4-pro", 1) + "\n" + modelCall("bia", at(22), "sem-preco", null) + "\n");
    writeFileSync(join(logs, "notas.txt"), "ignorado");

    const files = auditFiles([logs]);
    assert.equal(files.length, 2);
    assert.throws(() => auditFiles([join(dir, "nao-existe")]), /não encontrado/);

    const all = await readAuditSpend(files);
    assert.equal(all.entries.length, 4);
    assert.equal(all.invalidLines, 1);
    assert.equal(all.otherEvents, 1);

    const period = await readAuditSpend(files, "2026-10-21", "2026-10-21");
    assert.deepEqual(period.entries.map(entry => entry.user).sort(), ["ana", "bia"]);

    const text = formatSpendReport(all, files.length, { paths: [logs], csv: false });
    assert.match(text, /Total: US\$ 1\.7500 em 4 chamada/);
    assert.match(text, /Por usuário[\s\S]*ana\s+2[\s\S]*US\$ 0\.7500[\s\S]*bia\s+2/);
    assert.match(text, /2026-10-21\s+2/);
    assert.match(text, /deepseek\/sem-preco[^\n]*\+1 sem preço/);
    assert.match(text, /1 linha\(s\) ignorada/);

    const csv = spendCsv(all.entries).trim().split("\n");
    assert.equal(csv[0], "user,day,provider,model,calls,input_tokens,output_tokens,cost_usd,unpriced_calls");
    assert.equal(csv.length, 5);
    assert.ok(csv.includes("\"ana\",\"2026-10-21\",\"deepseek\",\"deepseek-flash\",\"1\",\"1000\",\"100\",\"0.500000\",\"0\""));
  });

  it("sem model_call: avisa que os arquivos podem ser de uma versão anterior", async () => {
    const file = join(dir, "antigo.jsonl");
    writeFileSync(file, JSON.stringify({ ts: at(1).toISOString(), event: "task_end", estimatedCostUsd: 1 }) + "\n");

    const text = formatSpendReport(await readAuditSpend([file]), 1, { paths: [file], csv: false });
    assert.match(text, /Nenhuma chamada/);
    assert.match(text, /versão que ainda não registrava/);
  });

  it("evento model_call gravado pela auditoria é lido pelo relatório", async () => {
    const file = join(dir, "audit.jsonl");
    const audit = new AuditLog(file, { workspace: "/w", version: "1" });
    audit.start({});
    audit.record("model_call", { provider: "deepseek", model: "deepseek-flash", inputTokens: 10, outputTokens: 2, costUsd: 0.001 });

    const spend = await readAuditSpend([file]);
    assert.equal(spend.entries.length, 1);
    assert.equal(spend.entries[0].costUsd, 0.001);
  });

  it("/spend: hoje, mês, uso dos limites, por modelo e últimos 7 dias", () => {
    const now = at(25, 15);
    const entries = [
      { at: at(25, 9), provider: "deepseek", model: "deepseek-flash", inputTokens: 100, outputTokens: 10, costUsd: 0.25 },
      { at: at(24), provider: "deepseek", model: "deepseek-flash", inputTokens: 100, outputTokens: 10, costUsd: 0.5 },
      { at: at(3), provider: "openai", model: "gpt", inputTokens: 100, outputTokens: 10, costUsd: 1 },
      { at: at(25, 10), provider: "deepseek", model: "sem-preco", inputTokens: 1, outputTokens: 1, costUsd: null }
    ];
    let cutoff = "";
    const text = spendReport({ dailyUsd: 1, monthlyUsd: 10, taskUsd: 0.5 }, since => {
      cutoff = since;
      return entries;
    }, now);

    // O mês começa antes dos últimos 7 dias: a consulta parte do dia 1.
    assert.equal(cutoff, new Date(2026, 9, 1).toISOString().replace("T", " ").slice(0, 19));
    assert.match(text, /│ Hoje\s+US\$ 0\.2500\s+│\n│\s+███░{7} 25% de US\$ 1\.00 \(limite diário\)/);
    assert.match(text, /│ Este mês\s+US\$ 1\.7500\s+│\n│\s+██░{8} 17% de US\$ 10\.00 \(limite mensal\)/);
    assert.match(text, /│ Por tarefa limite de US\$ 0\.50/);
    assert.match(text, /openai\/gpt\s+1/);
    assert.match(text, /2026-10-19/);
    assert.ok(!text.includes("2026-10-18"));
    assert.match(text, /2026-10-24\s+1\s+100\s+10\s+US\$ 0\.5000/);
    assert.match(text, /1 chamada\(s\) neste mês sem preço/);

    // Começo do mês: os últimos 7 dias vêm do mês anterior, mas não entram no mês.
    const early = spendReport({}, since => {
      cutoff = since;
      return [{ at: new Date(2026, 9, 30), provider: "p", model: "m", inputTokens: 1, outputTokens: 1, costUsd: 2 }];
    }, new Date(2026, 10, 2, 12));
    assert.equal(cutoff, new Date(2026, 9, 27).toISOString().replace("T", " ").slice(0, 19));
    assert.match(early, /│ Este mês\s+US\$ 0\.0000/);
    assert.ok(!early.includes("limite"), "sem limites, sem barras");
    assert.match(early, /Nenhuma chamada ao modelo registrada neste mês/);
    assert.match(early, /2026-10-30\s+1/);
  });

  it("/spend lê o registro de gastos do banco", () => {
    recordSpend("deepseek", "deepseek-flash", { inputTokens: 1_000_000, outputTokens: 0, totalTokens: 1_000_000 });

    const entries = spendEntriesSince("2000-01-01 00:00:00");
    assert.equal(entries.length, 1);
    assert.equal(entries[0].model, "deepseek-flash");
    assert.ok(Math.abs(Date.now() - entries[0].at.getTime()) < 60_000);
    assert.match(spendReport({}), /deepseek\/deepseek-flash\s+1\s+1\.000\.000/);
  });
});
