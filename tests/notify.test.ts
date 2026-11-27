import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { NO_POLICY, mergePolicies, parsePolicy, setPolicy } from "../src/config/policy.js";
import {
  formatDuration,
  noticeText,
  notifyMinSeconds,
  notifyState,
  sendTelegram,
  setNotify,
  telegramConfig
} from "../src/core/notify.js";
import { approvalNotice, describeApproval, taskEndNotice, taskErrorNotice } from "../src/cli/notices.js";
import type { AgentRunResult } from "../src/agents/agent-loop.js";

const TOKEN = "123456:AAFakeTokenForTestsOnly_abcdefghijk";
const CONFIG = { token: TOKEN, chatId: "42" };
const ENV = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "42" };

let root: string;
let prevHome: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-notify-"));
  prevHome = process.env.AI_HUB_HOME;
  process.env.AI_HUB_HOME = root;
  setPolicy(NO_POLICY);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (prevHome === undefined) { delete process.env.AI_HUB_HOME; } else { process.env.AI_HUB_HOME = prevHome; }
  setPolicy(NO_POLICY);
});

function result(overrides: Partial<AgentRunResult> = {}): AgentRunResult {
  return {
    answer: "pronto",
    steps: 3,
    toolCalls: 4,
    stopReason: "done",
    usage: {},
    changedFiles: [],
    commandChanges: [],
    ...overrides
  } as AgentRunResult;
}

// fetch falso: guarda a chamada e devolve a resposta pedida.
function fakeFetch(status: number, body: unknown, calls: { url: string; body: Record<string, unknown> }[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}

describe("configuração dos avisos", () => {
  it("precisa do token e da conversa", () => {
    assert.equal(telegramConfig({}), null);
    assert.equal(telegramConfig({ TELEGRAM_BOT_TOKEN: TOKEN }), null);
    assert.equal(telegramConfig({ TELEGRAM_CHAT_ID: "42" }), null);
    assert.deepEqual(telegramConfig({ TELEGRAM_BOT_TOKEN: ` ${TOKEN} `, TELEGRAM_CHAT_ID: "42" }), CONFIG);
  });

  it("tempo mínimo: padrão 60 s, aceita 0, ignora valor inválido", () => {
    assert.equal(notifyMinSeconds({}), 60);
    assert.equal(notifyMinSeconds({ AI_HUB_NOTIFY_MIN_SECONDS: "0" }), 0);
    assert.equal(notifyMinSeconds({ AI_HUB_NOTIFY_MIN_SECONDS: "300" }), 300);
    assert.equal(notifyMinSeconds({ AI_HUB_NOTIFY_MIN_SECONDS: "-5" }), 60);
    assert.equal(notifyMinSeconds({ AI_HUB_NOTIFY_MIN_SECONDS: "abc" }), 60);
  });

  it("sem bot: não configurado; com bot: ligado por padrão; /notify off guarda a escolha", () => {
    assert.equal(notifyState({}), "unconfigured");
    assert.equal(notifyState(ENV), "on");
    assert.equal(setNotify(false), true);
    assert.equal(notifyState(ENV), "off");
    assert.equal(setNotify(true), true);
    assert.equal(notifyState(ENV), "on");
  });

  it("a política com notifications: false desliga e impede ligar", () => {
    setPolicy(parsePolicy(JSON.stringify({ notifications: false }), "politica.json"));
    assert.equal(notifyState(ENV), "policy");
    assert.equal(setNotify(true), false);
    assert.equal(notifyState(ENV), "policy");
  });

  it("notifications só aperta: false em qualquer política vence", () => {
    const merged = mergePolicies([
      parsePolicy(JSON.stringify({ notifications: true }), "a.json"),
      parsePolicy(JSON.stringify({ notifications: false }), "b.json")
    ]);
    assert.equal(merged.notifications, false);
    assert.equal(NO_POLICY.notifications, true);
  });

  it("notifications precisa ser booleano", () => {
    assert.throws(() => parsePolicy(JSON.stringify({ notifications: "sim" }), "politica.json"), /notifications/);
  });
});

describe("envio pelo Telegram", () => {
  it("manda texto puro para a conversa configurada", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const sent = await sendTelegram("Tarefa concluída", CONFIG, fakeFetch(200, { ok: true }, calls));

    assert.deepEqual(sent, { ok: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
    assert.equal(calls[0]?.body.chat_id, "42");
    assert.equal(calls[0]?.body.text, "Tarefa concluída");
    assert.equal(calls[0]?.body.parse_mode, undefined);
  });

  it("omite segredos e caracteres de controle do texto", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    await sendTelegram("chave sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 \u001b[31mvermelho", CONFIG, fakeFetch(200, { ok: true }, calls));

    const text = String(calls[0]?.body.text);
    assert.doesNotMatch(text, /sk-ant-api03/);
    assert.match(text, /segredo omitido/);
    assert.doesNotMatch(text, /\u001b/);
  });

  it("erro da API vira mensagem útil, sem o token", async () => {
    const unauthorized = await sendTelegram("x", CONFIG, fakeFetch(401, { ok: false, description: "Unauthorized" }));
    assert.equal(unauthorized.ok, false);
    assert.match(!unauthorized.ok ? unauthorized.error : "", /TELEGRAM_BOT_TOKEN/);

    const noChat = await sendTelegram("x", CONFIG, fakeFetch(400, { ok: false, description: "Bad Request: chat not found" }));
    assert.match(!noChat.ok ? noChat.error : "", /TELEGRAM_CHAT_ID/);
  });

  it("falha de rede nunca lança e não vaza o token", async () => {
    const failing = (async () => {
      throw new Error(`connect ECONNREFUSED https://api.telegram.org/bot${TOKEN}/sendMessage`);
    }) as typeof fetch;

    const sent = await sendTelegram("x", CONFIG, failing);
    assert.equal(sent.ok, false);
    assert.doesNotMatch(!sent.ok ? sent.error : "", new RegExp(TOKEN.slice(0, 10)));
    assert.match(!sent.ok ? sent.error : "", /<token>/);
  });
});

describe("texto dos avisos", () => {
  it("duração legível", () => {
    assert.equal(formatDuration(45_000), "45 s");
    assert.equal(formatDuration(252_000), "4 min 12 s");
    assert.equal(formatDuration(3_780_000), "1 h 03 min");
  });

  it("noticeText corta textos longos", () => {
    assert.equal(noticeText("a".repeat(50), 10).length, 10);
  });

  it("tarefa concluída: projeto, duração, arquivos e custo", () => {
    const text = taskEndNotice({
      project: "meu-projeto",
      result: result({
        changedFiles: ["src/a.ts", "src/b.ts"],
        commandChanges: [{ path: "src/b.ts", kind: "modified", command: "npm run fmt", undoable: true }] as AgentRunResult["commandChanges"]
      }),
      durationMs: 252_000,
      costUsd: 0.18
    });

    assert.match(String(text), /^✅ ai-hub · meu-projeto/);
    assert.match(String(text), /concluída em 4 min 12 s/);
    assert.match(String(text), /2 arquivos alterados/);
    assert.match(String(text), /US\$ 0[.,]18/);
  });

  it("não leva a resposta do agente nem o pedido", () => {
    const text = taskEndNotice({ project: "p", result: result({ answer: "segredo do paciente" }), durationMs: 90_000, costUsd: null });
    assert.doesNotMatch(String(text), /paciente/);
    assert.match(String(text), /nenhum arquivo alterado/);
  });

  it("cancelada pelo usuário: sem aviso; limite e custo: aviso de atenção", () => {
    assert.equal(taskEndNotice({ project: "p", result: result({ stopReason: "cancelled" }), durationMs: 90_000, costUsd: null }), null);
    assert.match(String(taskEndNotice({ project: "p", result: result({ stopReason: "limit_reached", steps: 15 }), durationMs: 1, costUsd: null })), /15 etapas/);
    assert.match(String(taskEndNotice({ project: "p", result: result({ stopReason: "cost_limit" }), durationMs: 1, costUsd: null })), /limite de custo/);
  });

  it("erro do agente", () => {
    assert.match(taskErrorNotice("p", "cota esgotada", 61_000), /Erro no agente depois de 1 min 01 s:\ncota esgotada/);
  });

  it("aprovação: diz o que espera, com o comando curto e sem segredos", () => {
    const command = describeApproval({
      kind: "command",
      command: `npm run deploy -- --token=ghp_${"a".repeat(36)} ${"x".repeat(300)}`,
      cwd: ".",
      timeoutMs: 1000,
      details: [],
      isolated: true
    });

    assert.match(command, /^rodar o comando: npm run deploy/);
    assert.doesNotMatch(command, /ghp_a/);
    assert.ok(command.length < 160);

    assert.equal(
      describeApproval({ kind: "mcp", server: "github", tool: "get_issue", args: { body: "conteúdo" } }),
      "usar a ferramenta get_issue do servidor MCP github"
    );

    const notice = approvalNotice("p", { kind: "commit", plan: { message: "m", files: ["a", "b", "c"], status: [], stat: "", hooks: [] } } as never, 75_000);
    assert.match(notice, /^⏳ ai-hub · p\nEsperando sua aprovação há 1 min 15 s:\ncommit de 3 arquivos$/);
  });
});
