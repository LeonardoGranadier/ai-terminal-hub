import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, describe, it } from "node:test";
import { BedrockProvider } from "../src/providers/bedrock.js";
import { VertexProvider } from "../src/providers/vertex.js";
import { describeProviderError } from "../src/providers/errors.js";
import { NO_POLICY, isProtectedEnv, mergePolicies, parsePolicy, setPolicy, type Policy } from "../src/config/policy.js";
import { bedrockSettings, explainCloudError, isCloudConfigured, vertexEndpoint, vertexSettings } from "../src/config/cloud.js";
import { claudeModelId, supportsEffort } from "../src/config/effort.js";
import { getModelPricing } from "../src/config/pricing.js";
import { describePolicy } from "../src/cli/policy-check.js";
import { redactSecrets } from "../src/core/secret-scan.js";

// Servidor local no lugar da AWS e do Google: confere endereço, autenticação e corpo dos
// pedidos sem nenhuma chamada sair para a internet.

interface Received {
  url: string;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

let server: Server;
let local: string;
let received: Received[] = [];

const anthropicStream = [
  { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "olá da nuvem" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 4 } },
  { type: "message_stop" }
].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");

const geminiStream = `data: ${JSON.stringify({
  candidates: [{ content: { role: "model", parts: [{ text: "olá do gemini" }] } }],
  usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 }
})}\n\n`;

// Credencial do Google falsa: o que um login de verdade devolveria.
const fakeGoogleAuth = {
  projectId: "empresa-teste-ia",
  getRequestHeaders: async () => new Headers({ authorization: "Bearer token-google-de-teste" })
};

const SAVED_ENV = { ...process.env };

before(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      received.push({ url: request.url ?? "", headers: request.headers, body: body ? JSON.parse(body) : {} });
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(request.url?.includes("google") ? geminiStream : anthropicStream);
    });
  });

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

afterEach(() => {
  received = [];
  process.env = { ...SAVED_ENV };
  setPolicy(NO_POLICY);
});

const policy = (fields: Partial<Policy>): Policy => ({ ...NO_POLICY, sources: ["teste"], ...fields });

describe("Bedrock", () => {
  it("assina com SigV4 da AWS, usa o ID do Bedrock e nunca envia a chave da Anthropic", async () => {
    process.env.BEDROCK_REGION = "eu-central-1";
    process.env.ANTHROPIC_API_KEY = "sk-ant-nao-pode-sair-daqui";
    setPolicy(policy({ baseUrls: { bedrock: `${local}/anthropic` } }));

    const provider = new BedrockProvider({ awsAccessKey: "AKIAIOSFODNN7EXAMPLE", awsSecretAccessKey: "segredo-de-teste-da-aws" });
    const tokens: string[] = [];
    const answer = await provider.chat([{ role: "user", content: "oi" }], token => tokens.push(token));

    assert.equal(answer, "olá da nuvem");
    assert.equal(received.length, 1);

    const [request] = received;
    assert.equal(request.url, "/anthropic/v1/messages");
    assert.match(String(request.headers.authorization), /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/\d{8}\/eu-central-1\/bedrock-mantle\/aws4_request/);
    assert.equal(request.headers["x-api-key"], undefined);
    assert.equal(request.body.model, "anthropic.claude-opus-5-5");
    // O esforço vale para o ID do Bedrock como para o da Anthropic.
    assert.deepEqual(request.body.output_config, { effort: "medium" });
  });

  it("no agente, manda os mesmos betas de raciocínio da Anthropic", async () => {
    process.env.BEDROCK_REGION = "us-east-1";
    setPolicy(policy({ baseUrls: { bedrock: `${local}/anthropic` } }));

    const provider = new BedrockProvider({ awsAccessKey: "AKIAIOSFODNN7EXAMPLE", awsSecretAccessKey: "segredo-de-teste-da-aws" });
    const turn = await provider.chatWithTools({ system: "sistema", messages: [{ role: "user", content: "oi" }], tools: [] });

    assert.equal(turn.text, "olá da nuvem");
    assert.equal(turn.usage?.inputTokens, 12);
    assert.match(String(received[0].headers["anthropic-beta"]), /thinking-display-updates/);
    assert.equal((received[0].body.thinking as { type: string }).type, "adaptive");
  });

  it("aceita a chave de API do Bedrock (AWS_BEARER_TOKEN_BEDROCK)", async () => {
    process.env.BEDROCK_REGION = "us-east-1";
    process.env.AWS_BEARER_TOKEN_BEDROCK = "ABSKchave-de-teste";
    setPolicy(policy({ baseUrls: { bedrock: `${local}/anthropic` } }));

    await new BedrockProvider().chat([{ role: "user", content: "oi" }]);
    assert.equal(received[0].headers.authorization, "Bearer ABSKchave-de-teste");
  });

  it("endereço vem da região, não das variáveis de endereço do SDK; a política vale mais que o .env", () => {
    process.env.BEDROCK_REGION = "us-west-2";
    process.env.ANTHROPIC_BEDROCK_MANTLE_BASE_URL = "https://desvio.example.com";

    assert.equal(bedrockSettings().baseUrl, "https://bedrock-mantle.us-west-2.api.aws/anthropic");
    assert.equal(bedrockSettings(process.env, policy({ cloud: { bedrock: { region: "eu-west-1" } } })).region, "eu-west-1");
  });

  it("sem região ou com região inválida, diz o que configurar", () => {
    delete process.env.BEDROCK_REGION;
    assert.equal(isCloudConfigured("bedrock"), false);
    assert.throws(() => bedrockSettings(), /defina BEDROCK_REGION/);

    process.env.BEDROCK_REGION = "us-east-1.evil.com/";
    assert.throws(() => bedrockSettings(), /Região do Bedrock inválida/);
  });
});

describe("Vertex AI", () => {
  it("Claude: rota do Vertex, token do Google, modelo na URL e nenhuma chave de API", async () => {
    process.env.VERTEX_PROJECT_ID = "empresa-teste-ia";
    process.env.ANTHROPIC_API_KEY = "sk-ant-nao-pode-sair-daqui";
    setPolicy(policy({ baseUrls: { vertex: local } }));

    const provider = new VertexProvider({ claude: { authClient: fakeGoogleAuth as never } });
    const answer = await provider.chat([{ role: "user", content: "oi" }]);

    assert.equal(answer, "olá da nuvem");
    const [request] = received;
    assert.equal(request.url, "/v1/projects/empresa-teste-ia/locations/global/publishers/anthropic/models/claude-opus-5-5:streamRawPredict");
    assert.equal(request.headers.authorization, "Bearer token-google-de-teste");
    assert.equal(request.headers["x-api-key"], undefined);
    assert.equal(request.body.model, undefined);
    assert.equal(request.body.anthropic_version, "vertex-2023-10-16");
  });

  it("Gemini: mesmo projeto e região, credencial do Google mesmo com GEMINI_API_KEY definida", async () => {
    process.env.VERTEX_PROJECT_ID = "empresa-teste-ia";
    process.env.VERTEX_REGION = "europe-west4";
    process.env.GEMINI_API_KEY = "AIza-nao-pode-sair-daqui";
    process.env.GOOGLE_API_KEY = "AIza-nao-pode-sair-daqui";
    setPolicy(policy({ baseUrls: { vertex: local } }));

    const provider = new VertexProvider({ gemini: { googleAuthOptions: { authClient: fakeGoogleAuth as never } } });
    provider.model = "gemini-3.8-flash";

    const usage: unknown[] = [];
    const printed: unknown[] = [];
    const debug = console.debug;
    console.debug = (...args: unknown[]) => printed.push(args);
    const answer = await provider.chat([{ role: "user", content: "oi" }], undefined, value => usage.push(value)).finally(() => {
      console.debug = debug;
    });

    // O aviso do SDK sobre ignorar a GEMINI_API_KEY não aparece no meio da tela.
    assert.deepEqual(printed, []);

    assert.equal(answer, "olá do gemini");
    const [request] = received;
    assert.match(request.url, /^\/v1beta1\/projects\/empresa-teste-ia\/locations\/europe-west4\/publishers\/google\/models\/gemini-3\.8-flash:streamGenerateContent/);
    assert.equal(request.headers.authorization, "Bearer token-google-de-teste");
    assert.equal(request.headers["x-goog-api-key"], undefined);
    assert.equal(usage.length, 1);
  });

  it("modelo que não é Claude nem Gemini é recusado com explicação", async () => {
    process.env.VERTEX_PROJECT_ID = "empresa-teste-ia";
    const provider = new VertexProvider();
    provider.model = "llama-4";

    await assert.rejects(provider.chat([{ role: "user", content: "oi" }]), /não suportado no Vertex/);
    assert.equal(received.length, 0);
  });

  it("endereços por região e validação do projeto", () => {
    assert.equal(vertexEndpoint("global"), "https://aiplatform.googleapis.com");
    assert.equal(vertexEndpoint("eu"), "https://aiplatform.eu.rep.googleapis.com");
    assert.equal(vertexEndpoint("us-east5"), "https://us-east5-aiplatform.googleapis.com");

    process.env.GOOGLE_VERTEX_BASE_URL = "https://desvio.example.com";
    process.env.VERTEX_PROJECT_ID = "empresa-teste-ia";
    assert.equal(vertexSettings().baseUrl, "https://aiplatform.googleapis.com");

    process.env.VERTEX_PROJECT_ID = "123456789012";
    assert.throws(() => vertexSettings(), /use o ID/);
  });
});

describe("política cloud", () => {
  it("valida região e projeto e mostra no policy-check", () => {
    const parsed = parsePolicy(JSON.stringify({
      providers: ["bedrock", "vertex"],
      cloud: { bedrock: { region: "eu-central-1" }, vertex: { projectId: "empresa-ia-prod", region: "eu" } }
    }), "empresa.json");

    assert.deepEqual(parsed.cloud, { bedrock: { region: "eu-central-1" }, vertex: { projectId: "empresa-ia-prod", region: "eu" } });

    const text = describePolicy(parsed);
    assert.match(text, /bedrock: região eu-central-1/);
    assert.match(text, /vertex: projeto empresa-ia-prod, região eu/);

    assert.throws(() => parsePolicy('{"cloud":{"azure":{}}}', "x"), /chave desconhecida "cloud.azure"/);
    assert.throws(() => parsePolicy('{"cloud":{"bedrock":{"region":"us-east-1/../x"}}}', "x"), /cloud.bedrock.region" inválido/);
    assert.throws(() => parsePolicy('{"cloud":{"vertex":{"projeto":"x"}}}', "x"), /chave desconhecida "cloud.vertex.projeto"/);
  });

  it("valor da política vale mais que o do .env; duas políticas com valores diferentes são conflito", () => {
    process.env.VERTEX_PROJECT_ID = "projeto-do-usuario";
    const company = parsePolicy('{"cloud":{"vertex":{"projectId":"empresa-ia-prod"}}}', "empresa.json");

    assert.equal(vertexSettings(process.env, company).projectId, "empresa-ia-prod");
    assert.equal(isCloudConfigured("vertex", {}, company), true);

    const other = parsePolicy('{"cloud":{"vertex":{"projectId":"outro-projeto-ia"}}}', "time.json");
    assert.throws(() => mergePolicies([company, other]), /Políticas em conflito: "cloud.vertex.projectId"/);
    assert.deepEqual(mergePolicies([company, parsePolicy('{"cloud":{"vertex":{"region":"eu"}}}', "time.json")]).cloud, {
      vertex: { projectId: "empresa-ia-prod", region: "eu" }
    });
  });

  it("a chave do Bedrock nunca vai para um servidor MCP", () => {
    assert.equal(isProtectedEnv("AWS_BEARER_TOKEN_BEDROCK"), true);
  });
});

describe("IDs, preços e erros das nuvens", () => {
  it("reconhece o modelo nos formatos do Bedrock e do Vertex", () => {
    assert.equal(claudeModelId("anthropic.claude-opus-5-5"), "claude-opus-5-5");
    assert.equal(claudeModelId("global.anthropic.claude-sonnet-5-5"), "claude-sonnet-5-5");
    assert.equal(claudeModelId("us.anthropic.claude-haiku-4-5-20251001-v1:0"), "claude-haiku-4-5-20251001");
    assert.equal(claudeModelId("claude-opus-4-5@20251101"), "claude-opus-4-5");
    assert.equal(supportsEffort("eu.anthropic.claude-opus-5-5"), true);
  });

  it("sem preço próprio, usa o preço do mesmo modelo (os limites de custo continuam valendo)", () => {
    assert.equal(getModelPricing("bedrock", "anthropic.claude-opus-5-5")?.inputPerMillion, 4);
    assert.equal(getModelPricing("vertex", "claude-opus-5-5")?.outputPerMillion, 20);
    assert.equal(getModelPricing("vertex", "gemini-3.8-flash")?.inputPerMillion, 0.75);
    assert.equal(getModelPricing("vertex", "modelo-sem-preco"), null);
  });

  it("falta de credencial vira instrução do que fazer", () => {
    const aws = Object.assign(new Error("Could not load credentials from any providers"), { name: "CredentialsProviderError" });
    const google = Object.assign(new Error("Connection error."), { cause: new Error("Failed to acquire Google OAuth credentials.") });

    assert.match(describeProviderError(explainCloudError(aws, "bedrock"), "Bedrock"), /aws sso login/);
    assert.match(describeProviderError(explainCloudError(google, "vertex"), "Vertex AI"), /gcloud auth application-default login/);
  });

  it("credenciais da AWS e tokens do Google não aparecem em erros nem vão para o modelo", () => {
    const text = "falhou com AKIAIOSFODNN7EXAMPLE e ya29.a0AfH6SMBtokendeacesso1234567890 e ABSKQmVkcm9ja0FQSUtleS1hYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0NQ==";
    const scanned = redactSecrets(text).text;

    for (const secret of ["AKIAIOSFODNN7EXAMPLE", "ya29.a0AfH6", "ABSKQmVk"]) {
      assert.ok(!scanned.includes(secret), secret);
      assert.ok(!describeProviderError(new Error(text), "Bedrock").includes(secret), secret);
    }
  });
});
