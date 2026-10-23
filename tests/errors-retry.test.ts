import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { withStreamingRetry } from "../src/core/retry.js";
import {
  describeProviderError,
  isQuotaExhausted,
  isRetryableError,
  retryAfterMs
} from "../src/providers/errors.js";

// Formato real devolvido pelo SDK do Gemini durante os testes.
const geminiBusy = Object.assign(
  new Error('{"error":{"message":"{\\n  \\"error\\": {\\n    \\"code\\": 503,\\n    \\"message\\": \\"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.\\",\\n    \\"status\\": \\"UNAVAILABLE\\"\\n  }\\n}\\n","code":503,"status":"Service Unavailable"}}'),
  { status: 503 }
);

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

// Mesmo aninhamento do 429 real do Gemini: JSON com o erro original como texto dentro.
function geminiQuota(retryText: string, retryDelay: string) {
  const inner = JSON.stringify({
    error: {
      code: 429,
      message: `You exceeded your current quota, please check your plan and billing details. Please retry in ${retryText}.`,
      status: "RESOURCE_EXHAUSTED",
      details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }]
    }
  }, null, 2);

  return Object.assign(
    new Error(JSON.stringify({ error: { message: inner, code: 429, status: "Too Many Requests" } })),
    { status: 429 }
  );
}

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

describe("cota esgotada", () => {
  const daily = geminiQuota("6h42m39.380790587s", "24159s");
  const perMinute = geminiQuota("37.2s", "37s");

  it("lê a espera pedida pela API", () => {
    assert.equal(retryAfterMs(daily), 24_159_000);
    assert.equal(retryAfterMs(perMinute), 37_000);
    assert.equal(retryAfterMs(httpError(429, "Please retry in 1h2m3s")), 3_723_000);
    assert.equal(retryAfterMs(Object.assign(httpError(429, "rate"), { headers: new Headers({ "retry-after": "12" }) })), 12_000);
    assert.equal(retryAfterMs(httpError(429, "rate")), null);
  });

  it("não repete cota diária nem falta de créditos; repete o limite por minuto", () => {
    assert.equal(isQuotaExhausted(daily), true);
    assert.equal(isRetryableError(daily), false);
    assert.equal(isQuotaExhausted(perMinute), false, "o Gemini usa o mesmo texto no limite por minuto");
    assert.equal(isRetryableError(perMinute), true);

    const openai = httpError(429, "429 You exceeded your current quota, please check your plan and billing details.");
    assert.equal(isRetryableError(openai), false);
  });

  it("explica a cota esgotada e quando tentar de novo", () => {
    assert.match(describeProviderError(daily, "Gemini"), /^Gemini: cota esgotada \(HTTP 429\)\. A API pede para tentar de novo em 6h43\./);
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

  it("não repete cota esgotada e espera o tempo pedido no limite por minuto", async () => {
    let calls = 0;
    await assert.rejects(
      withStreamingRetry(async () => { calls += 1; throw geminiQuota("6h42m39s", "24159s"); }, undefined, { sleep: noSleep })
    );
    assert.equal(calls, 1);

    const waits: number[] = [];
    calls = 0;
    const result = await withStreamingRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw geminiQuota("37.2s", "37s");
        return "ok";
      },
      undefined,
      { sleep: async ms => { waits.push(ms); } }
    );

    assert.equal(result, "ok");
    assert.deepEqual(waits, [37_000]);
  });
});
