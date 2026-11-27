import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { AgentRequest, AgentTurn, AIProvider, TokenHandler, ToolCallingProvider } from "../src/providers/types.js";

process.env.AI_HUB_DB_PATH = ":memory:";
const home = mkdtempSync(join(tmpdir(), "ai-hub-serve-home-"));
process.env.AI_HUB_HOME = home;
delete process.env.AI_HUB_POLICY;

const { ChatManager } = await import("../src/core/chat.js");
const { openLocalSession } = await import("../src/core/session-setup.js");
const { createSpendGuard } = await import("../src/core/spend-guard.js");
const { WebAgentSession } = await import("../src/server/web-session.js");
const { createHubServer } = await import("../src/server/http-server.js");
const { LoginLimiter, SessionStore, loadServeToken, tokenMatches, tokenPath } = await import("../src/server/auth.js");
const { parseServeArgs } = await import("../src/server/serve.js");

const TOKEN = "token-de-teste-com-mais-de-24-caracteres";

// Provedor falso: devolve as rodadas na ordem e manda o texto pelo streaming, como os reais.
class FakeProvider implements AIProvider, ToolCallingProvider {
  name = "Fake";
  model = "fake-1";
  readonly readsImages = true;
  readonly requests: AgentRequest[] = [];

  constructor(private readonly turns: AgentTurn[], private readonly gate?: Promise<void>) {}

  async chat(): Promise<string> {
    return "";
  }

  async chatWithTools(request: AgentRequest, onToken?: TokenHandler): Promise<AgentTurn> {
    await this.gate;
    this.requests.push(structuredClone(request));

    // Como os provedores reais: o pedido interrompido falha.
    if (request.signal?.aborted) {
      throw new Error("pedido interrompido");
    }

    const turn = this.turns.shift();
    assert.ok(turn, "provedor chamado mais vezes que o esperado");

    if (turn.text) {
      onToken?.(turn.text);
    }

    return turn;
  }
}

let root: string;
let server: ReturnType<typeof createHubServer>;
let base: string;
let session: InstanceType<typeof WebAgentSession>;
let provider: FakeProvider;

function start(turns: AgentTurn[], gate?: Promise<void>): Promise<void> {
  const local = openLocalSession({ fatal: message => assert.fail(message), info: () => {}, warn: () => {}, auditFailure: () => {} }, root);
  assert.ok(local);
  const spend = createSpendGuard(local.policy, local.audit, () => {});
  provider = new FakeProvider(turns, gate);
  const chat = new ChatManager(provider, "deepseek");
  session = new WebAgentSession(local, spend, null, null, chat);
  server = createHubServer({ session, token: TOKEN });

  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
}

function stop(): Promise<void> {
  server.closeAllConnections();
  return new Promise(resolve => server.close(() => resolve()));
}

function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-AI-Hub": "1", ...headers },
    body: JSON.stringify(body)
  });
}

async function login(): Promise<string> {
  const response = await post("/api/login", { token: TOKEN });
  assert.equal(response.status, 200);
  return (response.headers.get("set-cookie") ?? "").split(";")[0];
}

// Lê o SSE até achar um evento que satisfaça o predicado; devolve todos os lidos.
async function readEvents(cookie: string, until: (event: Record<string, unknown>) => boolean): Promise<Record<string, unknown>[]> {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, { headers: { Cookie: cookie }, signal: controller.signal });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const seen: Record<string, unknown>[] = [];
  let buffer = "";
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    for (;;) {
      const { value, done } = await reader.read();
      assert.ok(!done, "o fluxo terminou antes do evento esperado");
      buffer += decoder.decode(value, { stream: true });
      let index: number;

      while ((index = buffer.indexOf("\n\n")) >= 0) {
        const chunk = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);

        if (chunk.startsWith("data: ")) {
          const event = JSON.parse(chunk.slice(6)) as Record<string, unknown>;
          seen.push(event);

          if (until(event)) {
            return seen;
          }
        }
      }
    }
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

before(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-serve-"));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  writeFileSync(join(root, "a.ts"), "export const cor = 'vermelho';\n");
});

describe("login do ai-hub serve", () => {
  before(() => start([]));
  after(() => stop());

  it("a página sai com política de conteúdo estrita; a API exige login", async () => {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy") ?? "", /script-src 'self'/);
    assert.equal(page.headers.get("x-frame-options"), "DENY");
    assert.match(await page.text(), /<script src="\/app.js"/);

    assert.equal((await fetch(`${base}/api/state`)).status, 401);
    assert.equal((await fetch(`${base}/../package.json`)).status, 404);
    assert.equal((await fetch(`${base}/api/events`)).status, 401);
  });

  it("token errado é recusado; POST sem X-AI-Hub ou de outra origem também", async () => {
    assert.equal((await post("/api/login", { token: "errado" })).status, 401);

    const noHeader = await fetch(`${base}/api/login`, { method: "POST", body: JSON.stringify({ token: TOKEN }) });
    assert.equal(noHeader.status, 403);

    const foreign = await post("/api/login", { token: TOKEN }, { Origin: "https://site-malicioso.example" });
    assert.equal(foreign.status, 403);
  });

  it("login certo dá cookie HttpOnly e SameSite=Strict; Secure atrás de HTTPS", async () => {
    const plain = await post("/api/login", { token: TOKEN });
    const cookie = plain.headers.get("set-cookie") ?? "";
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.doesNotMatch(cookie, /Secure/);

    const https = await post("/api/login", { token: TOKEN }, { "X-Forwarded-Proto": "https" });
    assert.match(https.headers.get("set-cookie") ?? "", /Secure/);

    const state = await fetch(`${base}/api/state`, { headers: { Cookie: cookie.split(";")[0] } });
    assert.equal(state.status, 200);
    const data = await state.json() as { state: { project: string; permissions: string } };
    assert.equal(data.state.permissions, "perguntar");
  });

  it("logout invalida a sessão", async () => {
    const cookie = await login();
    assert.equal((await post("/api/logout", {}, { Cookie: cookie })).status, 200);
    assert.equal((await fetch(`${base}/api/state`, { headers: { Cookie: cookie } })).status, 401);
  });
});

describe("tarefa pela página", () => {
  it("aprovação pela página: o diff chega, aprovar grava, e quem reconecta vê a conversa", async () => {
    await start([
      { text: "Vou trocar a cor.", toolCalls: [{ id: "c1", name: "edit_file", args: { path: "a.ts", old_text: "vermelho", new_text: "azul" } }] },
      { text: "Pronto: a cor agora é azul.", toolCalls: [] }
    ]);

    try {
      const cookie = await login();
      const waiting = readEvents(cookie, event => event.type === "approval");
      assert.equal((await post("/api/message", { text: "troque a cor para azul" }, { Cookie: cookie })).status, 200);

      const events = await waiting;
      const approval = events.at(-1)!;
      assert.equal(approval.kind, "file");
      assert.match(String(approval.title), /Alterar a\.ts/);
      assert.match(String(approval.body), /\+export const cor = 'azul';/);
      assert.equal(readFileSync(join(root, "a.ts"), "utf8"), "export const cor = 'vermelho';\n");

      // Outra tarefa durante esta: recusada.
      const busy = await post("/api/message", { text: "outra" }, { Cookie: cookie });
      assert.equal(busy.status, 400);
      assert.match((await busy.json() as { error: string }).error, /andamento/);

      const finished = readEvents(cookie, event => event.type === "done");
      assert.equal((await post("/api/approval", { id: approval.id, decision: "approve" }, { Cookie: cookie })).status, 200);
      const replay = await finished;

      assert.equal(readFileSync(join(root, "a.ts"), "utf8"), "export const cor = 'azul';\n");
      assert.deepEqual(replay.at(-1)?.changedFiles, ["a.ts"]);
      assert.ok(replay.some(event => event.type === "user" && event.text === "troque a cor para azul"));
      assert.ok(replay.some(event => event.type === "approval_result" && event.decision === "approve"));
      assert.ok(replay.some(event => event.type === "text" && String(event.text).includes("azul")));

      // A mesma aprovação não pode ser respondida duas vezes.
      assert.equal((await post("/api/approval", { id: approval.id, decision: "deny" }, { Cookie: cookie })).status, 409);
    } finally {
      await stop();
    }
  });

  it("negar pela página não grava nada", async () => {
    await start([
      { text: "", toolCalls: [{ id: "c1", name: "edit_file", args: { path: "a.ts", old_text: "vermelho", new_text: "verde" } }] },
      { text: "Ok, não alterei.", toolCalls: [] }
    ]);

    try {
      const cookie = await login();
      const waiting = readEvents(cookie, event => event.type === "approval");
      await post("/api/message", { text: "troque para verde" }, { Cookie: cookie });
      const approval = (await waiting).at(-1)!;

      const finished = readEvents(cookie, event => event.type === "done");
      await post("/api/approval", { id: approval.id, decision: "deny" }, { Cookie: cookie });
      const events = await finished;

      assert.equal(readFileSync(join(root, "a.ts"), "utf8"), "export const cor = 'vermelho';\n");
      assert.deepEqual(events.at(-1)?.changedFiles, []);
    } finally {
      await stop();
    }
  });

  it("parar cancela a tarefa em andamento", async () => {
    let release = (): void => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    await start([{ text: "nunca chega", toolCalls: [] }], gate);

    try {
      const cookie = await login();
      const finished = readEvents(cookie, event => event.type === "done" || event.type === "error");
      await post("/api/message", { text: "tarefa longa" }, { Cookie: cookie });
      assert.equal((await (await post("/api/cancel", {}, { Cookie: cookie })).json() as { ok: boolean }).ok, true);
      release();
      const last = (await finished).at(-1)!;
      assert.equal(last.type === "done" ? last.stopReason : "cancelled", "cancelled");
    } finally {
      await stop();
    }
  });
});

// PNG de 1x1 pixel.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("skills, imagens e plano pela página", () => {
  it("skill e imagem vão ao agente; o plano vira um checklist único e atualizado", async () => {
    await start([
      { text: "", toolCalls: [{ id: "p1", name: "update_plan", args: { plan: "[>] Ler o print\n[ ] Revisar" } }] },
      { text: "", toolCalls: [{ id: "p2", name: "update_plan", args: { plan: "[x] Ler o print\n[x] Revisar" } }] },
      { text: "Nada de grave no print.", toolCalls: [] }
    ]);

    try {
      const cookie = await login();
      const state = await (await fetch(`${base}/api/state`, { headers: { Cookie: cookie } })).json() as { skills: { id: string }[] };
      assert.ok(state.skills.some(skill => skill.id === "revisar"));

      const finished = readEvents(cookie, event => event.type === "done");
      const sent = await post("/api/message", { text: "veja este print", skill: "revisar", images: [{ name: "tela.png", data: PNG }] }, { Cookie: cookie });
      assert.equal(sent.status, 200);
      await finished;

      // O pedido ao modelo leva o roteiro da skill e a imagem.
      const first = provider.requests[0];
      const user = first.messages.find(message => message.role === "user");
      assert.match(String(user?.content), /Tipo de tarefa: Revisar código/);
      assert.match(String(user?.content), /Pedido do usuário:\nveja este print/);
      assert.equal(user?.images?.[0]?.mimeType, "image/png");

      // Quem reconecta vê só o plano mais recente, e nenhuma linha de ferramenta para ele.
      const replay = await readEvents(cookie, event => event.type === "done");
      const plans = replay.filter(event => event.type === "plan");
      assert.equal(plans.length, 1);
      assert.deepEqual((plans[0].steps as { status: string }[]).map(step => step.status), ["done", "done"]);
      assert.ok(!replay.some(event => event.type === "tool" && event.name === "update_plan"));
      const userEvent = replay.find(event => event.type === "user")!;
      assert.equal(userEvent.skill, "Revisar código");
      assert.deepEqual(userEvent.images, ["tela.png"]);
    } finally {
      await stop();
    }
  });

  it("recusa imagem que não é PNG, JPEG ou WebP e skill desconhecida", async () => {
    await start([]);

    try {
      const cookie = await login();
      const bad = await post("/api/message", { text: "oi", images: [{ name: "x.png", data: Buffer.from("não é imagem").toString("base64") }] }, { Cookie: cookie });
      assert.equal(bad.status, 400);
      assert.match((await bad.json() as { error: string }).error, /só PNG, JPEG ou WebP/);

      const notBase64 = await post("/api/message", { text: "oi", images: [{ name: "x.png", data: "<script>" }] }, { Cookie: cookie });
      assert.equal(notBase64.status, 400);

      const skill = await post("/api/message", { text: "oi", skill: "inventada" }, { Cookie: cookie });
      assert.match((await skill.json() as { error: string }).error, /Skill desconhecida/);
      assert.equal(session.running, false);
    } finally {
      await stop();
    }
  });
});

describe("token, sessões e opções", () => {
  it("o token é criado com acesso só do usuário e reaproveitado", () => {
    delete process.env.AI_HUB_SERVE_TOKEN;
    const first = loadServeToken();
    assert.ok(first.length >= 40);
    assert.equal(loadServeToken(), first);

    if (process.platform !== "win32") {
      assert.equal(statSync(tokenPath()).mode & 0o777, 0o600);
    }

    assert.throws(() => loadServeToken({ AI_HUB_SERVE_TOKEN: "curto" }), /24 caracteres/);
    assert.equal(tokenMatches("abc", "abc"), true);
    assert.equal(tokenMatches("abc", "abd"), false);
  });

  it("login trava depois de 10 erros na janela de 15 min", () => {
    let now = 0;
    const limiter = new LoginLimiter(() => now);

    for (let i = 0; i < 10; i++) {
      assert.equal(limiter.lockedFor(), 0);
      limiter.fail();
    }

    assert.ok(limiter.lockedFor() > 0);
    now += 15 * 60 * 1000 + 1;
    assert.equal(limiter.lockedFor(), 0);
  });

  it("sessão expira em 30 dias", () => {
    let now = 0;
    const store = new SessionStore(() => now);
    const { id } = store.create();
    assert.equal(store.valid(id), true);
    assert.equal(store.valid("outra"), false);
    now += 31 * 24 * 60 * 60 * 1000;
    assert.equal(store.valid(id), false);
  });

  it("opções: padrão local e perguntar; valores inválidos explicam", () => {
    const parsed = parseServeArgs([], {});
    assert.ok(typeof parsed !== "string");
    assert.equal(parsed.host, "127.0.0.1");
    assert.equal(parsed.port, 7682);
    assert.equal(parsed.permissions, "perguntar");

    const custom = parseServeArgs(["--port", "9000", "--permissions", "edicoes", "--url", "https://hub.exemplo.com"], {});
    assert.ok(typeof custom !== "string");
    assert.equal(custom.port, 9000);
    assert.equal(custom.permissions, "edicoes");
    assert.equal(custom.url, "https://hub.exemplo.com");

    assert.match(String(parseServeArgs(["--port", "99999"], {})), /Porta inválida/);
    assert.match(String(parseServeArgs(["--permissions", "tudo"], {})), /inválido/);
    assert.match(String(parseServeArgs(["--xyz", "1"], {})), /desconhecida/);
  });
});

