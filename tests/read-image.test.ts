import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentContext } from "../src/agents/agent-context.js";
import { runAgentLoop } from "../src/agents/agent-loop.js";
import { compactHistory, historySize, IMAGE_CHARS } from "../src/agents/context-compaction.js";
import { createDefaultTools } from "../src/agents/tool-registry.js";
import { toolResultDetail } from "../src/cli/activity.js";
import { getPolicy, mergePolicies, parsePolicy, setPolicy } from "../src/config/policy.js";
import { toAnthropicMessage } from "../src/providers/anthropic.js";
import { toChatMessages } from "../src/providers/chat-completions-tools.js";
import { toGeminiContents } from "../src/providers/gemini.js";
import { toOpenAIInput } from "../src/providers/openai.js";
import type {
  AgentMessage,
  AgentRequest,
  AgentTurn,
  AIProvider,
  ToolCallingProvider,
  ToolImage
} from "../src/providers/types.js";
import { detectImageType } from "../src/tools/read-image.js";
import { readProjectFile, readProjectImage } from "../src/tools/read-file.js";
import { assertWritableFile } from "../src/workspace/file-permissions.js";
import { ProjectContext } from "../src/workspace/project-context.js";

// Cabeçalhos mínimos de cada formato (o conteúdo depois deles não é decodificado).
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);

const image: ToolImage = { mimeType: "image/png", data: "QUJD" };

const imageResult: AgentMessage = {
  role: "tool",
  results: [{ callId: "c1", name: "read_file", content: "[Imagem tela.png (PNG, 1 KB) anexada a este resultado.]", isError: false, images: [image] }]
};

class FakeProvider implements AIProvider, ToolCallingProvider {
  name = "Fake";
  model = "fake-1";
  readonly requests: AgentRequest[] = [];

  constructor(private readonly turns: AgentTurn[], readonly readsImages: boolean) {}

  async chat(): Promise<string> {
    return "";
  }

  async chatWithTools(request: AgentRequest): Promise<AgentTurn> {
    this.requests.push(structuredClone(request));
    const turn = this.turns.shift();
    assert.ok(turn, "provider chamado mais vezes que o esperado");
    return turn;
  }
}

function readTurns(path: string): AgentTurn[] {
  return [
    { text: "", toolCalls: [{ id: "c1", name: "read_file", args: { path } }], usage: null },
    { text: "Vi a imagem.", toolCalls: [], usage: null }
  ];
}

let root: string;
let workspace: ProjectContext;
const originalPolicy = getPolicy();

before(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-img-"));
  writeFileSync(join(root, "tela.png"), PNG);
  writeFileSync(join(root, "foto.jpg"), JPEG);
  writeFileSync(join(root, "logo.webp"), WEBP);
  writeFileSync(join(root, "falsa.png"), "isto é texto, não uma imagem");
  writeFileSync(join(root, "grande.png"), Buffer.concat([PNG, Buffer.alloc(2_000)]));
  workspace = new ProjectContext(root);
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

afterEach(() => {
  setPolicy(originalPolicy);
  delete process.env.MAX_IMAGE_BYTES;
});

describe("leitura de imagens", () => {
  it("reconhece o formato pelos bytes iniciais", () => {
    assert.equal(detectImageType(PNG), "image/png");
    assert.equal(detectImageType(JPEG), "image/jpeg");
    assert.equal(detectImageType(WEBP), "image/webp");
    assert.equal(detectImageType(Buffer.from("GIF89a")), null);
    assert.equal(detectImageType(Buffer.alloc(0)), null);
  });

  it("lê PNG, JPEG e WebP em base64, com o formato conferido", () => {
    const png = readProjectImage(workspace, "tela.png");
    assert.equal(png.image.mimeType, "image/png");
    assert.equal(png.image.data, PNG.toString("base64"));
    assert.equal(png.label, "PNG, 1 KB");
    assert.equal(readProjectImage(workspace, "foto.jpg").image.mimeType, "image/jpeg");
    assert.equal(readProjectImage(workspace, "logo.webp").image.mimeType, "image/webp");
  });

  it("recusa um arquivo renomeado para .png", () => {
    assert.throws(() => readProjectImage(workspace, "falsa.png"), /não é uma imagem PNG, JPEG ou WebP válida/);
  });

  it("recusa imagem acima de MAX_IMAGE_BYTES", () => {
    process.env.MAX_IMAGE_BYTES = "1000";
    assert.throws(() => readProjectImage(workspace, "grande.png"), /Imagem muito grande.*MAX_IMAGE_BYTES/);
  });

  it("a política com images: false bloqueia a leitura", () => {
    setPolicy(parsePolicy(JSON.stringify({ images: false }), "politica.json"));
    assert.throws(() => readProjectImage(workspace, "tela.png"), /desligada pela política da empresa \(images: false\)/);
  });

  it("imagens não podem ser editadas nem criadas", () => {
    assert.throws(() => assertWritableFile(join(root, "tela.png")), /Tipo de arquivo não permitido/);
  });

  it("/read mostra só a descrição, sem o binário", async () => {
    assert.equal(await readProjectFile(workspace, "tela.png"), "[Imagem PNG, 1 KB]");
  });
});

describe("imagens no agente", () => {
  it("modelo com visão recebe a imagem anexada ao resultado do read_file", async () => {
    const provider = new FakeProvider(readTurns("tela.png"), true);
    const context = new AgentContext(workspace, 5);
    context.add({ role: "user", content: "o que tem na tela?" });

    const result = await runAgentLoop({ provider, system: "sys", context, registry: createDefaultTools(workspace) });

    assert.equal(result.stopReason, "done");
    const toolMessage = provider.requests[1].messages.at(-1);
    assert.ok(toolMessage?.role === "tool");
    assert.equal(toolMessage.results[0].isError, false);
    assert.match(toolMessage.results[0].content, /\[Imagem tela\.png \(PNG, 1 KB\) anexada/);
    assert.deepEqual(toolMessage.results[0].images, [{ mimeType: "image/png", data: PNG.toString("base64") }]);
  });

  it("modelo sem visão recebe um erro que orienta trocar de modelo", async () => {
    const provider = new FakeProvider(readTurns("tela.png"), false);
    const context = new AgentContext(workspace, 5);
    context.add({ role: "user", content: "o que tem na tela?" });

    await runAgentLoop({ provider, system: "sys", context, registry: createDefaultTools(workspace) });

    const toolMessage = provider.requests[1].messages.at(-1);
    assert.ok(toolMessage?.role === "tool");
    assert.equal(toolMessage.results[0].isError, true);
    assert.match(toolMessage.results[0].content, /Este modelo não lê imagens.*\/use/);
    assert.equal(toolMessage.results[0].images, undefined);
  });

  it("arquivos de texto continuam sem imagens", async () => {
    writeFileSync(join(root, "nota.txt"), "linha\n");
    const provider = new FakeProvider(readTurns("nota.txt"), true);
    const context = new AgentContext(workspace, 5);
    context.add({ role: "user", content: "leia" });

    await runAgentLoop({ provider, system: "sys", context, registry: createDefaultTools(workspace) });

    const toolMessage = provider.requests[1].messages.at(-1);
    assert.ok(toolMessage?.role === "tool" && !("images" in toolMessage.results[0]));
  });

  it("a atividade resume a leitura como imagem", () => {
    assert.equal(toolResultDetail("read_file", "[Imagem tela.png (PNG, 240 KB) anexada a este resultado.]", 10), "imagem PNG, 240 KB");
  });
});

describe("imagens no formato de cada provedor", () => {
  it("Anthropic: bloco de imagem dentro do tool_result", () => {
    const message = toAnthropicMessage(imageResult);
    const block = (message.content as Anthropic.ToolResultBlockParam[])[0];
    assert.deepEqual(block.content, [
      { type: "text", text: "[Imagem tela.png (PNG, 1 KB) anexada a este resultado.]" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } }
    ]);
  });

  it("OpenAI: input_image dentro do function_call_output", () => {
    const [output] = toOpenAIInput(imageResult) as { output: unknown }[];
    assert.deepEqual(output.output, [
      { type: "input_text", text: "[Imagem tela.png (PNG, 1 KB) anexada a este resultado.]" },
      { type: "input_image", image_url: "data:image/png;base64,QUJD", detail: "auto" }
    ]);
  });

  it("Gemini: inlineData nas partes da functionResponse", () => {
    const [content] = toGeminiContents([imageResult]);
    assert.deepEqual(content.parts?.[0].functionResponse?.parts, [{ inlineData: { mimeType: "image/png", data: "QUJD" } }]);
  });

  it("Grok: imagem numa mensagem do usuário logo depois do resultado, com o lembrete", () => {
    const messages = toChatMessages({ system: "s", tools: [], messages: [{ ...imageResult, reminder: "lembrete" }] }, true);
    assert.equal(messages[1].role, "tool");
    assert.deepEqual(messages[2], {
      role: "user",
      content: [
        { type: "text", text: "Imagens anexadas aos resultados acima, na mesma ordem." },
        { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
        { type: "text", text: "lembrete" }
      ]
    });
  });

  it("DeepSeek: imagem que ficou no histórico vira só um aviso de texto", () => {
    const messages = toChatMessages({ system: "s", tools: [], messages: [imageResult] });
    assert.equal(messages.length, 2);
    assert.match(String(messages[1].content), /Imagem omitida: este modelo não lê imagens/);
  });
});

describe("imagens na compactação e na política", () => {
  it("a imagem pesa no orçamento e sai primeiro do histórico", () => {
    const history: AgentMessage[] = [
      { role: "user", content: "pedido" },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", args: { path: "tela.png" } }] },
      imageResult,
      { role: "assistant", content: "", toolCalls: [{ id: "c2", name: "read_file", args: { path: "a.ts" } }] },
      { role: "tool", results: [{ callId: "c2", name: "read_file", content: "x".repeat(3_000), isError: false }] },
      { role: "assistant", content: "", toolCalls: [{ id: "c3", name: "list_files", args: {} }] },
      { role: "tool", results: [{ callId: "c3", name: "list_files", content: "y".repeat(500), isError: false }] },
      { role: "assistant", content: "", toolCalls: [{ id: "c4", name: "list_files", args: {} }] },
      { role: "tool", results: [{ callId: "c4", name: "list_files", content: "z".repeat(500), isError: false }] }
    ];

    assert.ok(historySize(history) > IMAGE_CHARS);

    const result = compactHistory(history, 8_000, 2);
    assert.ok(result.compacted >= 1);

    const compactedImage = history[2];
    assert.ok(compactedImage.role === "tool");
    assert.equal(compactedImage.results[0].images, undefined);
    assert.match(compactedImage.results[0].content, /Resultado antigo de read_file \(path: tela\.png\) omitido.*1 imagem/);
  });

  it("images: valida o tipo, e qualquer política com false desliga", () => {
    assert.equal(parsePolicy("{}", "a.json").images, true);
    assert.throws(() => parsePolicy(JSON.stringify({ images: "não" }), "a.json"), /"images" deve ser true ou false/);
    const merged = mergePolicies([
      parsePolicy(JSON.stringify({ images: true }), "a.json"),
      parsePolicy(JSON.stringify({ images: false }), "b.json")
    ]);
    assert.equal(merged.images, false);
  });
});
