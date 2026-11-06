import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, afterEach, before, describe, it } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";
import { historySize, IMAGE_CHARS } from "../src/agents/context-compaction.js";
import { getPolicy, parsePolicy, setPolicy } from "../src/config/policy.js";
import { toAnthropicMessage } from "../src/providers/anthropic.js";
import { toChatCompletionsMessages, toChatMessages } from "../src/providers/chat-completions-tools.js";
import { toGeminiContents } from "../src/providers/gemini.js";
import { toOpenAIInput } from "../src/providers/openai.js";
import type { AgentMessage, AIProvider, ChatMessage, ToolImage } from "../src/providers/types.js";

process.env.AI_HUB_DB_PATH = ":memory:";

const { extractPromptImages, MAX_PROMPT_IMAGES } = await import("../src/core/prompt-images.js");
const { ChatManager } = await import("../src/core/chat.js");
const { getMessages } = await import("../src/database/sessions.js");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);

const image: ToolImage = { mimeType: "image/png", data: "QUJD" };

let dir: string;
const originalPolicy = getPolicy();

before(() => {
  dir = mkdtempSync(join(tmpdir(), "ai-hub-prompt-images-"));
  mkdirSync(join(dir, "Capturas de tela"));
  writeFileSync(join(dir, "tela.png"), PNG);
  writeFileSync(join(dir, "foto.JPG"), JPEG);
  writeFileSync(join(dir, "Capturas de tela", "erro 1.png"), PNG);
  writeFileSync(join(dir, "falso.png"), "não sou uma imagem");
});

after(() => rmSync(dir, { recursive: true, force: true }));

afterEach(() => {
  setPolicy(originalPolicy);
  delete process.env.MAX_IMAGE_BYTES;
});

describe("extractPromptImages", () => {
  it("anexa um caminho absoluto e troca o caminho por um marcador", () => {
    const result = extractPromptImages(`o que tem em ${join(dir, "tela.png")}?`, dir);

    assert.equal(result.text, "o que tem em [imagem 1: tela.png]?");
    assert.equal(result.images.length, 1);
    assert.equal(result.images[0].image.mimeType, "image/png");
    assert.equal(result.images[0].image.data, PNG.toString("base64"));
    assert.match(result.images[0].label, /^PNG, /);
  });

  it("aceita caminho entre aspas, com espaços escapados, file:// e @relativo", () => {
    const spaced = join(dir, "Capturas de tela", "erro 1.png");

    assert.equal(extractPromptImages(`'${spaced}' explique`, dir).text, "[imagem 1: erro 1.png] explique");
    assert.equal(extractPromptImages(`"${spaced}"`, dir).images.length, 1);
    assert.equal(extractPromptImages(spaced.replace(/ /g, "\\ "), dir).images.length, 1);
    assert.equal(extractPromptImages(pathToFileURL(spaced).href, dir).images.length, 1);
    assert.equal(extractPromptImages("veja @tela.png e ./foto.JPG", dir).text, "veja [imagem 1: tela.png] e [imagem 2: foto.JPG]");
  });

  it("mantém como texto um nome solto, um caminho inexistente e outros arquivos", () => {
    const prompts = [
      "arrume o tela.png do cabeçalho",
      "a rota /static/logo.png dá 404",
      `leia ${join(dir, "Capturas de tela")}`,
      "sem imagem nenhuma"
    ];

    for (const prompt of prompts) {
      assert.deepEqual(extractPromptImages(prompt, dir), { text: prompt, images: [] });
    }
  });

  it("recusa um arquivo que não é imagem, mesmo com extensão .png", () => {
    assert.throws(() => extractPromptImages("./falso.png", dir), /falso\.png: O arquivo não é uma imagem/);
  });

  it("recusa imagem acima de MAX_IMAGE_BYTES", () => {
    process.env.MAX_IMAGE_BYTES = "5";
    assert.throws(() => extractPromptImages("./tela.png", dir), /tela\.png: Imagem muito grande/);
  });

  it("respeita images: false na política", () => {
    setPolicy(parsePolicy(JSON.stringify({ images: false }), "politica.json"));
    assert.throws(() => extractPromptImages("./tela.png", dir), /desligada pela política/);
    // Sem imagem no texto, nada muda.
    assert.equal(extractPromptImages("oi", dir).text, "oi");
  });

  it(`limita a ${MAX_PROMPT_IMAGES} imagens por mensagem`, () => {
    const many = Array.from({ length: MAX_PROMPT_IMAGES + 1 }, () => "./tela.png").join(" ");
    assert.throws(() => extractPromptImages(many, dir), /no máximo/);
  });

  it("separa a pontuação final do caminho", () => {
    assert.equal(extractPromptImages("compare ./tela.png, ./foto.JPG.", dir).text, "compare [imagem 1: tela.png], [imagem 2: foto.JPG].");
  });
});

describe("imagens do usuário em cada provedor", () => {
  const user: AgentMessage = { role: "user", content: "o que é isso?", images: [image] };

  it("Anthropic: bloco de imagem antes do texto", () => {
    const content = toAnthropicMessage(user).content as Anthropic.ContentBlockParam[];

    assert.deepEqual(content.map(block => block.type), ["image", "text"]);
    assert.deepEqual((content[0] as Anthropic.ImageBlockParam).source, { type: "base64", media_type: "image/png", data: "QUJD" });
  });

  it("OpenAI: input_image com data URL e depois input_text", () => {
    const [item] = toOpenAIInput(user) as OpenAI.Responses.EasyInputMessage[];
    const content = item.content as OpenAI.Responses.ResponseInputContent[];

    assert.deepEqual(content.map(part => part.type), ["input_image", "input_text"]);
    assert.equal((content[0] as OpenAI.Responses.ResponseInputImage).image_url, "data:image/png;base64,QUJD");
  });

  it("Gemini: inlineData e depois o texto", () => {
    const [content] = toGeminiContents([user]);

    assert.deepEqual(content.parts, [{ inlineData: { mimeType: "image/png", data: "QUJD" } }, { text: "o que é isso?" }]);
  });

  it("Chat Completions: image_url quando o modelo lê imagens, aviso quando não lê", () => {
    const request = { system: "s", messages: [user], tools: [] };
    const withImages = toChatMessages(request, true)[1];
    const withoutImages = toChatMessages(request, false)[1];

    assert.ok(Array.isArray(withImages.content));
    assert.deepEqual(withImages.content.map(part => part.type), ["image_url", "text"]);
    assert.equal(withoutImages.content, "o que é isso?\n[Imagem omitida: este modelo não lê imagens.]");
  });

  it("modo chat (Chat Completions): mesma conversão, assistente só texto", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "veja", images: [image] },
      { role: "assistant", content: "é um gato" }
    ];
    const converted = toChatCompletionsMessages(messages, true);

    assert.ok(Array.isArray(converted[0].content));
    assert.deepEqual(converted[1], { role: "assistant", content: "é um gato" });
  });

  it("sem imagens, a mensagem segue só com texto", () => {
    assert.equal(toAnthropicMessage({ role: "user", content: "oi" }).content, "oi");
    assert.deepEqual(toOpenAIInput({ role: "user", content: "oi" }), [{ role: "user", content: "oi" }]);
  });

  it("a imagem do usuário conta no tamanho do histórico do agente", () => {
    assert.equal(historySize([user]), "o que é isso?".length + IMAGE_CHARS);
  });
});

describe("ChatManager com imagens", () => {
  it("envia a imagem, mantém na memória para a próxima pergunta e grava só o texto", async () => {
    const received: ChatMessage[][] = [];
    const provider: AIProvider = {
      name: "Fake",
      model: "fake-1",
      readsImages: true,
      chat: async messages => {
        received.push(structuredClone(messages));
        return "um gráfico";
      }
    };
    const chat = new ChatManager(provider, "openai");

    await chat.send("o que é [imagem 1: tela.png]?", undefined, undefined, undefined, undefined, [image]);
    await chat.send("e as cores?");

    assert.deepEqual(received[0].at(-1), { role: "user", content: "o que é [imagem 1: tela.png]?", images: [image] });
    // A segunda pergunta ainda leva a imagem da primeira.
    assert.deepEqual(received[1][0].images, [image]);

    const saved = getMessages(chat.getSessionId()!);
    assert.equal(saved[0].content, "o que é [imagem 1: tela.png]?");
    assert.equal("images" in saved[0], false);
  });
});
