import assert from "node:assert/strict";
import { createServer, type ServerResponse, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { GeminiProvider } from "../src/providers/gemini.js";
import { describeProviderError, isRetryableError } from "../src/providers/errors.js";
import { ProviderTimeoutError, startIdleTimeout } from "../src/providers/idle-timeout.js";

// Servidor local no formato de streaming do Gemini (SSE); nenhuma chamada sai para a internet.
process.env.GEMINI_API_KEY = "chave-de-teste";

type Script = (response: ServerResponse) => void;

let server: Server;
let baseUrl: string;
let script: Script = () => {};

const chunk = (text: string) =>
  `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text }] } }] })}\n\n`;

before(async () => {
  server = createServer((_request, response) => script(response));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  // As respostas que "travam" deixam conexões abertas.
  server.closeAllConnections();
  server.close();
});

const provider = (idleTimeoutMs: number) => new GeminiProvider({ baseUrl, idleTimeoutMs });

describe("tempo limite por inatividade do Gemini", () => {
  it("encerra quando a API aceita a conexão e não responde", async () => {
    script = () => {};
    const started = Date.now();

    const error = await provider(300).chat([{ role: "user", content: "oi" }]).then(() => null, error => error);

    assert.ok(error instanceof ProviderTimeoutError, String(error));
    assert.ok(Date.now() - started < 5_000);
    assert.equal(isRetryableError(error), true, "é temporário: pode ser repetido");
    assert.match(describeProviderError(error, "Gemini"), /^Gemini: falha na requisição\. .*não enviou dados por 0 s/);
  });

  it("encerra quando a resposta para no meio", async () => {
    script = response => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(chunk("começo"));
    };
    const tokens: string[] = [];

    const error = await provider(300).chat([{ role: "user", content: "oi" }], token => tokens.push(token)).then(() => null, error => error);

    assert.ok(error instanceof ProviderTimeoutError, String(error));
    assert.deepEqual(tokens, ["começo"]);
  });

  it("não corta uma resposta que continua chegando, mesmo passando do limite no total", async () => {
    script = response => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      let sent = 0;
      const timer = setInterval(() => {
        response.write(chunk(`p${sent}`));
        sent += 1;

        if (sent === 5) {
          clearInterval(timer);
          response.end();
        }
      }, 100);
    };

    const answer = await provider(400).chat([{ role: "user", content: "oi" }]);
    assert.equal(answer, "p0p1p2p3p4");
  });

  it("o cancelamento do usuário não vira erro de tempo limite", async () => {
    script = () => {};
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("cancelado")), 100);

    const error = await provider(10_000).chat([{ role: "user", content: "oi" }], undefined, undefined, controller.signal).then(() => null, error => error);

    assert.ok(error);
    assert.ok(!(error instanceof ProviderTimeoutError));
  });
});

// O Gemini sobrecarregado pode responder 200 e mandar o erro como evento do streaming.
// O SDK 1.x ignorava esse evento: a CLI esperava o tempo limite inteiro, ou recebia uma
// resposta vazia quando a conexão fechava.
describe("erro do Gemini dentro do streaming", () => {
  const overloaded = `data: ${JSON.stringify({ error: { code: 503, message: "The model is overloaded.", status: "UNAVAILABLE" } })}\n\n`;

  const expectOverloaded = (error: unknown, started: number) => {
    assert.ok(!(error instanceof ProviderTimeoutError), String(error));
    assert.ok(Date.now() - started < 5_000);
    assert.equal(isRetryableError(error), true, "503 é temporário: pode ser repetido");
    assert.match(describeProviderError(error, "Gemini"), /^Gemini: serviço sobrecarregado ou indisponível \(HTTP 503\)/);
  };

  it("mostra o 503 na hora, mesmo com a conexão aberta", async () => {
    script = response => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(overloaded);
    };
    const started = Date.now();

    const error = await provider(10_000).chat([{ role: "user", content: "oi" }]).then(() => null, error => error);

    expectOverloaded(error, started);
  });

  it("não devolve resposta vazia quando a conexão fecha depois do erro", async () => {
    script = response => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(overloaded);
    };
    const started = Date.now();

    const error = await provider(10_000).chat([{ role: "user", content: "oi" }]).then(() => null, error => error);

    expectOverloaded(error, started);
  });

  it("vale também no modo agente", async () => {
    script = response => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(overloaded);
    };
    const started = Date.now();

    const error = await provider(10_000)
      .chatWithTools({ system: "", messages: [{ role: "user", content: "oi" }], tools: [] })
      .then(() => null, error => error);

    expectOverloaded(error, started);
  });
});

describe("startIdleTimeout", () => {
  it("já cancelado não arma o relógio e repassa o motivo", () => {
    const controller = new AbortController();
    const reason = new Error("antes");
    controller.abort(reason);

    const idle = startIdleTimeout(controller.signal, 10);
    assert.equal(idle.signal.aborted, true);
    assert.equal(idle.signal.reason, reason);
    assert.equal(idle.fail(reason), reason);
    idle.done();
  });

  it("done() desarma o relógio", async () => {
    const idle = startIdleTimeout(undefined, 50);
    idle.done();
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(idle.signal.aborted, false);
  });
});
