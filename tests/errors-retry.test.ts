import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { withStreamingRetry } from "../src/core/retry.js";
import {
  describeProviderError,
  isRetryableError
} from "../src/providers/errors.js";

// Formato real devolvido pelo SDK do Gemini durante os testes.
const geminiBusy = Object.assign(
  new Error('{"error":{"message":"{\\n  \\"error\\": {\\n    \\"code\\": 503,\\n    \\"message\\": \\"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.\\",\\n    \\"status\\": \\"UNAVAILABLE\\"\\n  }\\n}\\n","code":503,"status":"Service Unavailable"}}'),
  { status: 503 }
);

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

describe("describeProviderError", () => {
  it("desembrulha o JSON aninhado do Gemini", () => {
    assert.equal(
      describeProviderError(geminiBusy, "Gemini"),
      "Gemini: serviço sobrecarregado ou indisponível (HTTP 503). This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later."
    );
  });

  it("resume erros comuns com o código HTTP", () => {
    assert.match(describeProviderError(httpError(401, "401 Incorrect API key"), "OpenAI"), /^OpenAI: chave de API inválida \(HTTP 401\)\. Incorrect API key$/);
    assert.match(describeProviderError(httpError(404, "not found"), "Gemini"), /modelo ou recurso não encontrado/);
    assert.match(describeProviderError(new Error("fetch failed"), "Claude"), /^Claude: falha na requisição\. fetch failed$/);
  });

  it("remove chaves que apareçam na mensagem", () => {
    const text = describeProviderError(httpError(401, "bad key sk-abcdefghijklmnop and AIzaSyA1234567890abcdef"), "X");
    assert.ok(!text.includes("abcdefghijklmnop"));
    assert.ok(!text.includes("1234567890abcdef"));
  });
});

describe("isRetryableError", () => {
  it("repete sobrecarga, limite e falhas de rede; não repete erros do cliente", () => {
    assert.equal(isRetryableError(geminiBusy), true);
    assert.equal(isRetryableError(httpError(429, "rate")), true);
    assert.equal(isRetryableError(httpError(529, "overloaded")), true);
    assert.equal(isRetryableError(Object.assign(new Error("x"), { code: "ECONNRESET" })), true);
    assert.equal(isRetryableError(httpError(400, "bad")), false);
    assert.equal(isRetryableError(httpError(401, "key")), false);
    assert.equal(isRetryableError(httpError(404, "model")), false);
  });
});

describe("withStreamingRetry", () => {
  const noSleep = async () => {};

  it("tenta de novo em erro temporário e devolve o resultado", async () => {
    let calls = 0;
    const retries: number[] = [];

    const result = await withStreamingRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw httpError(503, "busy");
        return "ok";
      },
      undefined,
      { sleep: noSleep, onRetry: info => retries.push(info.attempt) }
    );

    assert.equal(result, "ok");
    assert.equal(calls, 3);
    assert.deepEqual(retries, [2, 3]);
  });

  it("desiste após o máximo de tentativas", async () => {
    let calls = 0;
    await assert.rejects(
      withStreamingRetry(async () => { calls += 1; throw httpError(503, "busy"); }, undefined, { sleep: noSleep }),
      /busy/
    );
    assert.equal(calls, 3);
  });

  it("não repete erro definitivo", async () => {
    let calls = 0;
    await assert.rejects(
      withStreamingRetry(async () => { calls += 1; throw httpError(401, "key"); }, undefined, { sleep: noSleep })
    );
    assert.equal(calls, 1);
  });

  it("não repete se tokens já foram exibidos", async () => {
    let calls = 0;
    const shown: string[] = [];

    await assert.rejects(
      withStreamingRetry(
        async onToken => {
          calls += 1;
          onToken("parcial");
          throw httpError(503, "caiu no meio");
        },
        token => shown.push(token),
        { sleep: noSleep }
      )
    );

    assert.equal(calls, 1);
    assert.deepEqual(shown, ["parcial"]);
  });
});
